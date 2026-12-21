import { expect, test } from '@playwright/test'
import { makeEvent } from '../shared/ledger'
import { neonSnapshotSchema } from '../shared/neon'
import { offlineAttendanceSyncSchema } from '../shared/offlineAttendance'
import { offlineStudentSyncSchema } from '../shared/offlineStudent'
import { mockSyntheticNotebook } from './syntheticNotebook'

test('my changes hides a superseded grant and recovers only revalidated queue rows', async ({
  page,
}) => {
  await page.route('**/socket.io/**', (route) => route.abort())
  const firstRead = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/notebook' && response.ok(),
  )
  await mockSyntheticNotebook(page, {
    names: ['Assigned student', 'Reassigned student'],
    role: 'teacher',
  })
  await page.goto('/?page=app&view=changes')
  const snapshot = neonSnapshotSchema.parse(await (await firstRead).json())
  const [assigned, reassigned] = snapshot.students
  const date = '2026-11-18'
  const marks = snapshot.enrollments.map(({ id, studentId }) => {
    const event = makeEvent(snapshot.teacher.name, {
      kind: 'attendance',
      studentId,
      enrollmentId: id,
      date,
      status: 'absent',
    })
    return {
      event,
      expectedEventId: null,
      outcome: {
        id: event.id,
        kind: 'conflict',
        current: { eventId: crypto.randomUUID(), status: 'present' },
      },
    }
  })
  const profileId = crypto.randomUUID()
  const privateLocation = 'Earlier private location'
  const profile = {
    operation: {
      kind: 'profile-v1',
      id: profileId,
      studentId: reassigned.studentId,
      clientTime: new Date().toISOString(),
      expected: { location: null },
      changes: { location: privateLocation },
    },
    outcome: {
      id: profileId,
      kind: 'conflict',
      currentWhatsapp: null,
      profile: {
        firstName: 'Reassigned',
        lastName: 'student',
        location: 'Earlier saved location',
        whatsapp: null,
        birthYear: null,
      },
      profileConflicts: ['location'],
    },
  }
  const legacyNotes = snapshot.students.map(({ studentId }) => ({
    operation: {
      kind: 'note',
      event: makeEvent(snapshot.teacher.name, {
        kind: 'note',
        studentId,
        date,
        tags: ['synthetic'],
        text: 'An earlier pending note',
      }),
    },
    outcome: null,
  }))

  await expect(page.getByText('No changes waiting to sync.')).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
    .toBe(true)
  const originalScope = await page.evaluate(
    async ({ marks, profile, legacyNotes }) => {
      const grant = JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null') as {
        userId: string
        generation: string
        account: { id: string; role: string }
      }
      const scope = { generation: grant.generation, id: grant.account.id, role: grant.account.role }
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('halaqa-offline-attendance', 2)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(['pending', 'studentPending'], 'readwrite')
          tx.objectStore('pending').put(
            marks.map((item) => ({ ...item, scope })),
            grant.userId,
          )
          tx.objectStore('studentPending').put(
            [{ ...profile, scope }, ...legacyNotes],
            grant.userId,
          )
          tx.oncomplete = () => resolve()
          tx.onabort = () => reject(tx.error)
        })
      } finally {
        db.close()
      }
      window.dispatchEvent(new Event('halaqa-offline-queue-change'))
      return scope
    },
    { marks, profile, legacyNotes },
  )
  await expect(page.getByText(privateLocation)).toBeVisible()
  await expect(page.getByText('3 pending sync')).toBeVisible()

  const captured = Promise.withResolvers<void>()
  const validation = Promise.withResolvers<void>()
  await page.route('**/api/notebook**', async (route) => {
    captured.resolve()
    await validation.promise
    await route.fulfill({
      json: {
        ...snapshot,
        students: [{ ...assigned, active: false }],
        enrollments: snapshot.enrollments.filter(
          ({ studentId }) => studentId === assigned.studentId,
        ),
      },
    })
  })
  const submitted: string[] = []
  await page.route('**/api/attendance/sync', (route) => {
    const { records } = offlineAttendanceSyncSchema.parse(route.request().postDataJSON())
    submitted.push(...records.map(({ event }) => event.id))
    return route.fulfill({
      json: {
        outcomes: records.map(({ event }) => ({ id: event.id, kind: 'forbidden', current: null })),
      },
    })
  })
  await page.route('**/api/student/sync', (route) => {
    const { operation } = offlineStudentSyncSchema.parse(route.request().postDataJSON())
    const id = operation.kind === 'note' ? operation.event.id : operation.id
    submitted.push(id)
    return route.fulfill({ json: { id, kind: 'forbidden', currentWhatsapp: null } })
  })
  try {
    const newGeneration = await page.evaluate(() => {
      const key = 'wartaq-local-grant'
      const oldValue = localStorage.getItem(key)
      const generation = crypto.randomUUID()
      const newValue = JSON.stringify({ ...JSON.parse(oldValue ?? 'null'), generation })
      localStorage.setItem(key, newValue)
      window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }))
      return generation
    })
    await captured.promise
    await expect(page.getByText(privateLocation)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Sync now' })).toHaveCount(0)
    await expect(page.getByText('Reassigned student', { exact: true })).toHaveCount(0)
    expect(submitted).toEqual([])

    validation.resolve()
    await expect
      .poll(() => submitted.toSorted())
      .toEqual([marks[0].event.id, legacyNotes[0].operation.event.id].toSorted())
    await expect(page.getByText('2 pending sync')).toBeVisible()
    await expect(page.getByText('Reassigned student', { exact: true })).toHaveCount(0)
    const stored = await page.evaluate(async () => {
      const { userId } = JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null') as {
        userId: string
      }
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('halaqa-offline-attendance', 2)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      try {
        const tx = db.transaction(['pending', 'studentPending', 'snapshots'], 'readonly')
        const read = (request: IDBRequest) =>
          new Promise<unknown>((resolve, reject) => {
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
          })
        return await Promise.all([
          read(tx.objectStore('pending').get(userId)),
          read(tx.objectStore('studentPending').get(userId)),
          read(tx.objectStore('snapshots').getAllKeys()),
        ])
      } finally {
        db.close()
      }
    })
    expect(stored[0]).toEqual([
      {
        ...marks[0],
        scope: { ...originalScope, generation: newGeneration },
        outcome: { id: marks[0].event.id, kind: 'forbidden', current: null },
      },
      { ...marks[1], scope: originalScope },
    ])
    expect(stored[1]).toEqual([
      { ...profile, scope: originalScope },
      {
        ...legacyNotes[0],
        scope: { ...originalScope, generation: newGeneration },
        outcome: {
          id: legacyNotes[0].operation.event.id,
          kind: 'forbidden',
          currentWhatsapp: null,
        },
      },
      legacyNotes[1],
    ])
    expect(stored[2]).toEqual([JSON.stringify([snapshot.teacher.id, newGeneration])])

    await page.reload()
    await expect(page.getByText('2 pending sync')).toBeVisible()
    await expect(page.getByText(privateLocation)).toHaveCount(0)
    expect(submitted).toHaveLength(2)
  } finally {
    validation.resolve()
  }
})
