import { z } from 'zod';

export const AuthMeResponseSchema = z.object({
  id: z.string(),
  email: z.string(),
  gmailConnected: z.boolean(),
  consentAcceptedAt: z.string().nullable(),
  consentVersion: z.string().nullable(),
});
export type AuthMeResponse = z.infer<typeof AuthMeResponseSchema>;

export const AcceptConsentRequestSchema = z.object({
  consentVersion: z.string().trim().min(1).max(64),
});
export type AcceptConsentRequest = z.infer<typeof AcceptConsentRequestSchema>;

export const DeleteEmailResponseSchema = z.object({
  deleted: z.literal(true),
  emailId: z.string(),
});
export type DeleteEmailResponse = z.infer<typeof DeleteEmailResponseSchema>;
