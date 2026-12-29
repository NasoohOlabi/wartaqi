import { prepareEdit, type EditCodec } from '@nasooholabi/sanad-core/journal'
import { z } from 'zod'
import { gradeOperationSchema, type GradeOperation } from '../shared/gradeSync'
import {
  offlineProfileOperationSchema,
  type OfflineProfileOperation,
} from '../shared/offlineStudent'

// Keep Sanad's prepared edit metadata in memory. Wartaqi's existing queue rows
// and endpoints use expected values, original grant data and their own receipts.
type ProfileChange = Pick<OfflineProfileOperation, 'studentId' | 'expected' | 'changes'>
const profileChangeSchema = z.strictObject({
  studentId: offlineProfileOperationSchema.shape.studentId,
  expected: offlineProfileOperationSchema.shape.expected,
  changes: offlineProfileOperationSchema.shape.changes,
})
const profileCodec: EditCodec<ProfileChange> = {
  parse: (change) => profileChangeSchema.parse(change),
  describe: ({ studentId }) => ({
    targets: [['students', studentId]],
    projections: ['notebook', 'student/' + studentId],
  }),
}

export function prepareProfileEdit(change: ProfileChange) {
  const { id, time, change: fields } = prepareEdit({ change }, profileCodec)
  return offlineProfileOperationSchema.parse({
    ...fields,
    kind: 'profile-v1',
    id,
    clientTime: time,
    editTime: time,
  })
}

type GradeChange = Pick<GradeOperation, 'id' | 'grant' | 'fields'>
const gradeChangeSchema = gradeOperationSchema.omit({ kind: true, requestId: true, editTime: true })
const gradeCodec: EditCodec<GradeChange> = {
  parse: (change) => gradeChangeSchema.parse(change),
  describe: ({ id }) => ({
    targets: [['enrollments', id]],
    projections: ['course-grades'],
  }),
}

export function prepareGradeEdit(change: GradeChange): GradeOperation {
  const draft = prepareEdit({ change }, gradeCodec)
  return { ...draft.change, kind: 'grade-edit', requestId: draft.id, editTime: draft.time }
}
