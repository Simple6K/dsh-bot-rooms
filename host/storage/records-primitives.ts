import { z } from 'zod'

export const id = z.string().min(1)
export const ms = z.number().int().nonnegative()

export const QuestionRecordSchema = z.object({
  prompt: z.string(),
  options: z.array(z.string()),
  multi: z.boolean().optional(),
  recommended: z.number().int().nonnegative().optional(),
  descriptions: z.array(z.string()).optional(),
  header: z.string().optional(),
})
export type QuestionRecord = z.infer<typeof QuestionRecordSchema>
