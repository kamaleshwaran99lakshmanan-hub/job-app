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
  source: EmailSourceSchema.default('PASTE'),
  content: z.string().min(1).max(200_000),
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
