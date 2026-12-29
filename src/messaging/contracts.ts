import { messagePageSize } from '@nasooholabi/sanad-core/messaging'
import { z } from 'zod'

export { maximumMessageLength } from '@nasooholabi/sanad-core/messaging'

export const messageGroupSchema = z.union([
  z.literal('announcements'),
  z.literal('unassigned'),
  z.uuid(),
])
export const messagePeerSchema = z.uuid()

const pollChoiceSchema = z.int().min(0).max(11)
export const pollDraftSchema = z.object({
  options: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .refine((value) => [...value].length <= 100),
    )
    .min(2)
    .max(12),
  multiple: z.boolean(),
})
const pollSchema = z.object({
  question: z.string().min(1),
  options: z
    .array(z.object({ label: z.string().min(1), votes: z.int().nonnegative() }))
    .min(2)
    .max(12),
  multiple: z.boolean(),
  selected: z.array(pollChoiceSchema).max(12),
  canVote: z.boolean(),
})
const attachmentSchema = z.object({
  kind: z.enum(['image', 'video', 'voice']),
  mimeType: z.string().min(1),
  filename: z.string().min(1),
  bytes: z.int().positive(),
})

const roomSchema = z.object({
  courseId: z.uuid(),
  courseName: z.string().min(1),
  courseOpen: z.boolean(),
  groupId: messageGroupSchema,
  groupName: z.string().nullable(),
  canPost: z.boolean(),
  activeStudentCount: z.int().nonnegative().nullish(),
})

const directRoomSchema = z.object({
  peerId: messagePeerSchema,
  peerName: z.string().min(1),
  canPost: z.boolean(),
})

const messageSchema = z.object({
  id: z.uuid(),
  sequence: z.int().positive(),
  body: z.string(),
  senderName: z.string().min(1),
  mine: z.boolean(),
  createdAt: z.iso.datetime(),
  poll: pollSchema.optional(),
  attachment: attachmentSchema.optional(),
})

export const roomsSchema = z.object({ rooms: z.array(roomSchema) })
export const membersSchema = z.strictObject({ members: z.array(z.string().min(1)) })
export const directRoomsSchema = z.object({ rooms: z.array(directRoomSchema) })
const directContactSchema = directRoomSchema.extend({
  canPost: z.literal(true),
  peerRole: z.enum(['teacher', 'student']),
})
export const directContactsSchema = z.object({
  rooms: z.array(directContactSchema),
})
export const directConversationSchema = z.object({ room: directRoomSchema })
export const directTargetSchema = z.object({ room: directRoomSchema.nullable() })
export const historySchema = z.object({
  messages: z.array(messageSchema).max(messagePageSize),
  hasMore: z.boolean(),
  pollUpdates: z
    .array(z.object({ id: z.uuid(), poll: pollSchema }))
    .max(messagePageSize)
    .optional(),
})
export const sentMessageSchema = z.object({ message: messageSchema })
export const pollVoteSchema = z.object({ poll: pollSchema })
export const pollVotersSchema = z.object({
  options: z
    .array(z.object({ label: z.string(), voters: z.array(z.string()) }))
    .min(2)
    .max(12),
})

export type MessageRoom = z.infer<typeof roomSchema>
export type RoomKey = Pick<MessageRoom, 'courseId' | 'groupId'>
export type DirectRoom = z.infer<typeof directRoomSchema>
export type DirectContact = z.infer<typeof directContactSchema>
export type Conversation = MessageRoom | DirectRoom
export type ConversationKey = RoomKey | Pick<DirectRoom, 'peerId'>
export type ChatMessage = z.infer<typeof messageSchema>
export type PollDraft = z.infer<typeof pollDraftSchema>
export type MessagePoll = z.infer<typeof pollSchema>
export type AttachmentKind = z.infer<typeof attachmentSchema>['kind']
