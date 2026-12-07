import { z } from 'zod';
import { ApplicationStatusSchema } from './enums';

/** UNAPPLIED means the user has no application row for the job. */
export const JobApplicationStatusSchema = z.enum(['UNAPPLIED', ...ApplicationStatusSchema.options]);
export type JobApplicationStatus = z.infer<typeof JobApplicationStatusSchema>;

const flag = (defaultValue: boolean) =>
  z.preprocess((v) => (v === '' || v === undefined ? defaultValue : v === 'true' || v === '1' || v === true ? true : v === 'false' || v === '0' || v === false ? false : v), z.boolean());
const blank = (v: unknown): unknown => (v === '' ? undefined : v);

/** Query string of GET /jobs. */
export const JobListQuerySchema = z.object({
  companyId: z.preprocess(blank, z.string().min(1).max(64).optional()),
  minFitScore: z.preprocess(blank, z.coerce.number().int().min(0).max(100).optional()),
  status: z.preprocess(blank, JobApplicationStatusSchema.optional()),
  activeOnly: flag(true),
  limit: z.preprocess(blank, z.coerce.number().int().min(1).max(200).default(50)),
  offset: z.preprocess(blank, z.coerce.number().int().min(0).default(0)),
});
export type JobListQuery = z.infer<typeof JobListQuerySchema>;

export const JobItemSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  companyName: z.string(),
  title: z.string(),
  location: z.string(),
  url: z.string(),
  isActive: z.boolean(),
  firstSeenAt: z.string(),
  lastSeenAt: z.string(),
  /** Null until the match worker has ranked the job for this user. */
  fitScore: z.number().int().min(0).max(100).nullable(),
  matchReason: z.string().nullable(),
  resumeVersionId: z.string().nullable(),
  applicationStatus: JobApplicationStatusSchema,
});
export type JobItem = z.infer<typeof JobItemSchema>;

export const JobListResponseSchema = z.object({
  items: z.array(JobItemSchema),
  total: z.number().int().min(0),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type JobListResponse = z.infer<typeof JobListResponseSchema>;

/** Strict JSON the match LLM must return. */
export const JobMatchResultSchema = z.object({
  fitScore: z.number().min(0).max(100),
  reason: z.string().min(1),
});
export type JobMatchResult = z.infer<typeof JobMatchResultSchema>;
