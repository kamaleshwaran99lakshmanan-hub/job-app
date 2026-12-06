import { z } from 'zod';
import { ApplicationStatusSchema, AtsTypeSchema } from './enums';
import { SavedAnswersSchema } from './profile';

export const EXTENSION_TOKEN_SCOPE = 'extension';
export const EXTENSION_TOKEN_TTL = '7d';
/** Resume download links live this long. */
export const SIGNED_URL_TTL_SECONDS = 60;

export const ExtensionTokenResponseSchema = z.object({
  token: z.string(),
  scope: z.literal(EXTENSION_TOKEN_SCOPE),
  expiresAt: z.string(),
});
export type ExtensionTokenResponse = z.infer<typeof ExtensionTokenResponseSchema>;

export const ExtensionJobSchema = z.object({
  id: z.string(),
  title: z.string(),
  location: z.string(),
  url: z.string(),
  companyId: z.string(),
  companyName: z.string(),
  atsType: AtsTypeSchema,
});
export type ExtensionJob = z.infer<typeof ExtensionJobSchema>;

export const ExtensionResumeSchema = z.object({
  versionId: z.string(),
  filename: z.string(),
  /** Absolute, HMAC-signed, valid for 60 seconds. */
  signedUrl: z.string(),
  expiresAt: z.string(),
});
export type ExtensionResume = z.infer<typeof ExtensionResumeSchema>;

export const ExtensionPrefillResponseSchema = z.object({
  /** Null when the URL is a valid ATS job page we have not scraped (direct navigation still works). */
  job: ExtensionJobSchema.nullable(),
  profile: z.object({
    email: z.string(),
    savedAnswers: SavedAnswersSchema,
    resume: ExtensionResumeSchema.nullable(),
  }),
});
export type ExtensionPrefillResponse = z.infer<typeof ExtensionPrefillResponseSchema>;

export const DraftAnswerRequestSchema = z
  .object({
    jobId: z.string().trim().min(1).max(64).optional(),
    jobTitle: z.string().trim().max(300).optional(),
    jobDescriptionSnippet: z.string().trim().max(3000).optional(),
    questionText: z.string().trim().min(3).max(1000),
  })
  .strict();
export type DraftAnswerRequest = z.infer<typeof DraftAnswerRequestSchema>;

export const DraftAnswerResponseSchema = z.object({
  answer: z.string(),
  /** LLM = freshly drafted; SAVED_ANSWER = reused from the profile; PLACEHOLDER = nothing to go on. */
  source: z.enum(['LLM', 'SAVED_ANSWER', 'PLACEHOLDER']),
});
export type DraftAnswerResponse = z.infer<typeof DraftAnswerResponseSchema>;

export const ExtensionEventRequestSchema = z
  .object({
    event: z.enum(['OPENED', 'PREFILLED']),
    jobId: z.string().trim().min(1).max(64).optional(),
    url: z.string().trim().url().max(2000).refine((u) => /^https?:\/\//i.test(u), 'url must be http(s)'),
    atsType: AtsTypeSchema.optional(),
    resumeVersion: z.string().trim().max(100).optional(),
    /** Names of the form fields the extension filled (never their values). */
    filledFields: z.array(z.string().trim().min(1).max(64)).max(60).optional(),
  })
  .strict();
export type ExtensionEventRequest = z.infer<typeof ExtensionEventRequestSchema>;

export const ExtensionEventResponseSchema = z.object({
  recorded: z.literal(true),
  applicationId: z.string().nullable(),
  status: ApplicationStatusSchema.nullable(),
});
export type ExtensionEventResponse = z.infer<typeof ExtensionEventResponseSchema>;

// ---------- Applications ----------

export const ApplicationItemSchema = z.object({
  id: z.string(),
  status: ApplicationStatusSchema,
  resumeVersion: z.string(),
  answers: z.record(z.string(), z.string()),
  submittedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  job: z.object({ id: z.string(), title: z.string(), location: z.string(), url: z.string(), isActive: z.boolean() }),
  company: z.object({ id: z.string(), name: z.string() }),
});
export type ApplicationItem = z.infer<typeof ApplicationItemSchema>;

export const ApplicationListQuerySchema = z.object({
  limit: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(200).default(100)),
  offset: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(0).default(0)),
});

export const ApplicationListResponseSchema = z.object({
  items: z.array(ApplicationItemSchema),
  total: z.number().int().min(0),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type ApplicationListResponse = z.infer<typeof ApplicationListResponseSchema>;

export const ConfirmApplicationRequestSchema = z
  .object({
    resumeVersion: z.string().trim().max(100).optional(),
    answers: z.record(z.string().trim().min(1).max(64), z.string().max(4000)).refine((v) => Object.keys(v).length <= 50, 'At most 50 answers').optional(),
  })
  .strict();
export type ConfirmApplicationRequest = z.infer<typeof ConfirmApplicationRequestSchema>;
