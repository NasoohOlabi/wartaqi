import { runTransaction, type DatabaseOptions } from '@nasooholabi/sanad-core/indexeddb'
import { sameSyncScope, webLockCoordinator } from '@nasooholabi/sanad-core/sync'

export const offlineLocks = webLockCoordinator()

export function withOfflineLock<T>(name: string, work: () => Promise<T>) {
  if (!offlineLocks.available?.())
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  return offlineLocks.run(name, work)
}

export const attendanceLock = (userId: string) => `halaqa-offline-sync:${userId}`
export const studentLock = (userId: string) => `halaqa-offline-student-sync:${userId}`

type Writer = { id: string; role: string; generation: string }

export function sameOfflineWriter(userId: string, left: Writer | null, right: Writer | null) {
  const scope = (writer: Writer | null) => writer && { ...writer, userId, accountId: writer.id }
  return sameSyncScope(scope(left), scope(right))
}

export function offlineTransaction<T>(
  database: DatabaseOptions,
  stores: string | readonly string[],
  mode: 'readwrite' | 'readonly',
  run: (
    tx: IDBTransaction,
    done: (value: T) => void,
    onSuccess: <V>(request: IDBRequest<V>, receive: (result: V) => void) => void,
    fail: (error: unknown) => void,
  ) => void,
) {
  return runTransaction<T>(database, stores, mode, (tx, done, fail) => {
    run(
      tx,
      done,
      (request, receive) => {
        request.onsuccess = () => {
          try {
            receive(request.result)
          } catch (error) {
            fail(error)
          }
        }
      },
      fail,
    )
  })
}
