import { z } from 'zod'

export const messageGroupSchema = z.union([
  z.literal('announcements'),
  z.literal('unassigned'),
  z.uuid(),
])

export const maximumMessageLength = 2000

const roomSchema = z.object({
  courseId: z.uuid(),
  courseName: z.string().min(1),
  groupId: messageGroupSchema,
  groupName: z.string().nullable(),
  canPost: z.boolean(),
})

const messageSchema = z.object({
  id: z.uuid(),
  sequence: z.int().positive(),
  body: z.string().min(1),
  senderName: z.string().min(1),
  mine: z.boolean(),
  createdAt: z.iso.datetime(),
})

export const roomsSchema = z.object({ rooms: z.array(roomSchema) })
export const historySchema = z.object({
  messages: z.array(messageSchema).max(50),
  hasMore: z.boolean(),
})
export const sentMessageSchema = z.object({ message: messageSchema })

export type MessageRoom = z.infer<typeof roomSchema>
export type RoomKey = Pick<MessageRoom, 'courseId' | 'groupId'>
export type ChatMessage = z.infer<typeof messageSchema>
