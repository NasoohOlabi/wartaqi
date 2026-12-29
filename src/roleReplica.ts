import { createRoleReplica } from '@nasooholabi/sanad-core/session'
import { z } from 'zod'
import { neonAdminBoardSchema, neonStudentAttendanceSchema } from '../shared/neon'
import { localGrant } from './offlineAccess'

type RoleProjectionReader<T> = ReturnType<
  typeof import('./neon').createProjectionReader<string | undefined, T>
>

export type RoleReplica<T> = {
  kind: string
  role: 'administrator' | 'student'
  path: string
  schema: z.ZodType<T>
  matches?: (data: T, id: string) => boolean
  projectionReader?: (initialize: () => RoleProjectionReader<T>) => RoleProjectionReader<T>
}

function defineRoleReplica<T>(definition: RoleReplica<T>) {
  let reader: RoleProjectionReader<T> | undefined
  return {
    ...definition,
    projectionReader: (initialize: () => RoleProjectionReader<T>) => (reader ??= initialize()),
  }
}

export const studentAttendanceReplica = defineRoleReplica({
  kind: 'student-attendance',
  role: 'student',
  path: '/api/student/attendance',
  schema: neonStudentAttendanceSchema,
  matches: (data: z.output<typeof neonStudentAttendanceSchema>, id: string) =>
    data.student.studentId === id,
})

export const adminBoardReplica = defineRoleReplica({
  kind: 'admin-board',
  role: 'administrator',
  path: '/api/admin',
  schema: neonAdminBoardSchema,
})

export function replicaScope<T>(definition: RoleReplica<T>, userId: string) {
  const grant = localGrant(userId)
  return grant?.account.role === definition.role ? grant : null
}

function storageReplica<T>(definition: RoleReplica<T>) {
  return createRoleReplica({
    database: { name: 'wartaq-role-replicas', version: 1, stores: ['replicas'] },
    store: 'replicas',
    kind: definition.kind,
    role: definition.role,
    localGrant,
    parse: (value) => definition.schema.parse(value),
    matches: definition.matches,
  })
}

export function parseRoleProjection<T>(definition: RoleReplica<T>, value: unknown, id: string): T {
  try {
    return storageReplica(definition).project(value, id)
  } catch (cause) {
    if (cause instanceof TypeError) throw new Error('The request failed. Please try again.')
    throw cause
  }
}

export async function readRoleReplica<T>(
  definition: RoleReplica<T>,
  userId: string,
  generation: string,
) {
  return storageReplica(definition).read(userId, generation)
}

export async function writeRoleReplica<T>(
  definition: RoleReplica<T>,
  userId: string,
  generation: string,
  data: T,
) {
  await storageReplica(definition).write(userId, generation, data)
}
