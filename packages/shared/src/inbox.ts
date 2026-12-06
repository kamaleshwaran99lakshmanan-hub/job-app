import { z } from 'zod';
import { EmailSourceSchema, RiskBandSchema } from './enums';

/** Query string of GET /emails. Empty strings are treated as "not provided". */
const blank = (v: unknown): unknown => (v === '' ? undefined : v);

export const EmailListQuerySchema = z.object({
  band: z.preprocess(blank, RiskBandSchema.optional()),
  source: z.preprocess(blank, EmailSourceSchema.optional()),
  limit: z.preprocess(blank, z.coerce.number().int().min(1).max(100).default(20)),
  offset: z.preprocess(blank, z.coerce.number().int().min(0).default(0)),
});
export type EmailListQuery = z.infer<typeof EmailListQuerySchema>;

export const EmailListItemSchema = z.object({
  emailId: z.string(),
  reportId: z.string(),
  source: EmailSourceSchema,
  sender: z.string(),
  subject: z.string(),
  receivedAt: z.string(),
  score: z.number().int().min(0).max(100),
  band: RiskBandSchema,
  claimedCompany: z.string().nullable(),
  roleTitle: z.string().nullable(),
  compensation: z.string().nullable(),
});
export type EmailListItem = z.infer<typeof EmailListItemSchema>;

export const EmailListResponseSchema = z.object({
  items: z.array(EmailListItemSchema),
  total: z.number().int().min(0),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type EmailListResponse = z.infer<typeof EmailListResponseSchema>;

/** 202 body of POST /emails/sync. `already_queued` means a sync for this user is waiting to run. */
export const TriggerSyncResponseSchema = z.object({
  status: z.enum(['queued', 'already_queued']),
  jobId: z.string().nullable(),
});
export type TriggerSyncResponse = z.infer<typeof TriggerSyncResponseSchema>;
