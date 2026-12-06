import { z } from 'zod';
import { EmailSourceSchema, RiskBandSchema } from './enums';

export const SignalWeightSchema = z.number().int().min(0).max(100);
export type SignalWeight = z.infer<typeof SignalWeightSchema>;

export const RiskSignalSchema = z.object({
  code: z.string().min(1),
  label: z.string().min(1),
  weight: SignalWeightSchema,
  points: z.number().int().min(0),
  triggered: z.boolean(),
  evidence: z.string().nullable(),
});
export type RiskSignal = z.infer<typeof RiskSignalSchema>;

export const ParsedEmailFieldsSchema = z.object({
  senderEmail: z.string().nullable(),
  senderDomain: z.string().nullable(),
  replyToEmail: z.string().nullable(),
  replyToDomain: z.string().nullable(),
  subject: z.string(),
  urls: z.array(z.string()),
  urlDomains: z.array(z.string()),
  claimedCompany: z.string().nullable(),
});
export type ParsedEmailFields = z.infer<typeof ParsedEmailFieldsSchema>;

export const CheckPasteEmailRequestSchema = z.object({
  source: z.literal('PASTE').default('PASTE'),
  content: z.string().min(1).max(200_000),
  sender: z.string().max(320).optional(),
  subject: z.string().max(998).optional(),
});
export type CheckPasteEmailRequest = z.infer<typeof CheckPasteEmailRequestSchema>;

export const RiskReportResponseSchema = z.object({
  emailId: z.string(),
  score: z.number().int().min(0).max(100),
  band: RiskBandSchema,
  signals: z.array(RiskSignalSchema),
  summary: z.string(),
  parsedFields: ParsedEmailFieldsSchema,
  createdAt: z.string(),
});
export type RiskReportResponse = z.infer<typeof RiskReportResponseSchema>;

// ---- P3 preview contract (deterministic checks only, no score/band) ----

export const SignalSeveritySchema = z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);
export type SignalSeverity = z.infer<typeof SignalSeveritySchema>;

export const DeterministicSignalSchema = RiskSignalSchema.extend({
  severity: SignalSeveritySchema,
});
export type DeterministicSignal = z.infer<typeof DeterministicSignalSchema>;

export const CheckerErrorSchema = z.object({
  checker: z.string(),
  message: z.string(),
});
export type CheckerError = z.infer<typeof CheckerErrorSchema>;

export const EmailCheckPreviewResponseSchema = z.object({
  source: EmailSourceSchema,
  degradedMode: z.boolean(),
  contentHash: z.string().length(64),
  parsedFields: ParsedEmailFieldsSchema,
  signals: z.array(DeterministicSignalSchema),
  errors: z.array(CheckerErrorSchema),
});
export type EmailCheckPreviewResponse = z.infer<typeof EmailCheckPreviewResponseSchema>;
