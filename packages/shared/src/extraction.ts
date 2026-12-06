import { z } from 'zod';

/** A flag the LLM may only *corroborate*; it must quote the email verbatim. */
export const CorroboratedFlagSchema = z.object({
  detected: z.boolean(),
  quote: z.string().max(300).nullable(),
});
export type CorroboratedFlag = z.infer<typeof CorroboratedFlagSchema>;

/**
 * Structured extraction returned by the LLM. It deliberately has no score, band
 * or override field: the model can add evidence, never change a deterministic outcome.
 */
export const ExtractedEmailDataSchema = z.object({
  companyName: z.string().nullable(),
  roleTitle: z.string().nullable(),
  compensation: z.string().nullable(),
  extractedLinks: z.array(z.string()),
  corroboratedFlags: z.object({
    feeOrDeposit: CorroboratedFlagSchema,
    sensitiveIdOrBank: CorroboratedFlagSchema,
    offPlatformOnly: CorroboratedFlagSchema,
    noInterviewOffer: CorroboratedFlagSchema,
    extremeUrgency: CorroboratedFlagSchema,
  }),
});
export type ExtractedEmailData = z.infer<typeof ExtractedEmailDataSchema>;
