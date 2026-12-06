import { z } from 'zod';
import { EmailSourceSchema, RiskBandSchema } from './enums';

export const SignalWeightSchema = z.number().int().min(0).max(100);
export type SignalWeight = z.infer<typeof SignalWeightSchema>;

/** Risk signals add points; trust signals such as OFFICIAL_ATS_MATCH subtract them (negative weight). */
export const SignedSignalWeightSchema = z.number().int().min(-100).max(100);

/** Positive trust signal: an active matching role is listed on the company's official ATS board. */
export const OFFICIAL_ATS_MATCH = 'OFFICIAL_ATS_MATCH';

export const RiskSignalSchema = z.object({
  code: z.string().min(1),
  label: z.string().min(1),
  weight: SignedSignalWeightSchema,
  points: SignedSignalWeightSchema,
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
  // Optional LLM-extracted metadata; absent on reports created before it was persisted.
  roleTitle: z.string().nullable().optional(),
  compensation: z.string().nullable().optional(),
  extractedLinks: z.array(z.string()).optional(),
});
export type ParsedEmailFields = z.infer<typeof ParsedEmailFieldsSchema>;

export const CheckPasteEmailRequestSchema = z.object({
  source: z.literal('PASTE').default('PASTE'),
  content: z.string().min(1).max(200_000),
  sender: z.string().max(320).optional(),
  subject: z.string().max(998).optional(),
});
export type CheckPasteEmailRequest = z.infer<typeof CheckPasteEmailRequestSchema>;

// ---- Deterministic signals & persisted report contract ----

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

export const RiskReportResponseSchema = z.object({
  emailId: z.string(),
  reportId: z.string(),
  source: EmailSourceSchema,
  degradedMode: z.boolean(),
  deduplicated: z.boolean(),
  score: z.number().int().min(0).max(100),
  band: RiskBandSchema,
  recommendedAction: z.string(),
  summary: z.string(),
  parsedFields: ParsedEmailFieldsSchema,
  signals: z.array(DeterministicSignalSchema),
  checkerErrors: z.array(CheckerErrorSchema),
  createdAt: z.string(),
});
export type RiskReportResponse = z.infer<typeof RiskReportResponseSchema>;
