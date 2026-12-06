import { z } from 'zod';
import { AtsTypeSchema } from './enums';

const trimmed = (max: number) => z.string().trim().min(1).max(max);

/** Board slugs are interpolated into a fixed ATS host path, so only URL-safe characters are allowed. */
export const AtsBoardSlugSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, 'Board slug may only contain letters, digits, dot, dash and underscore');

export const AddCompanyRequestSchema = z.object({
  name: trimmed(200),
  /** Any form (acme.com, www.acme.com, https://acme.com/careers); the API reduces it to eTLD+1. */
  officialDomain: trimmed(253),
  careersUrl: z
    .string()
    .trim()
    .max(500)
    .url()
    .refine((u) => /^https?:\/\//i.test(u), 'careersUrl must be an http(s) URL')
    .optional(),
  atsType: AtsTypeSchema,
  atsBoardSlug: AtsBoardSlugSchema.optional(),
});
export type AddCompanyRequest = z.infer<typeof AddCompanyRequestSchema>;

export const CompanyItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  officialDomain: z.string(),
  careersUrl: z.string().nullable(),
  atsType: AtsTypeSchema,
  atsBoardSlug: z.string().nullable(),
  activeJobCount: z.number().int().min(0),
  lastScrapedAt: z.string().nullable(),
});
export type CompanyItem = z.infer<typeof CompanyItemSchema>;

export const CompanyListResponseSchema = z.object({ items: z.array(CompanyItemSchema) });
export type CompanyListResponse = z.infer<typeof CompanyListResponseSchema>;

export const UnlinkCompanyResponseSchema = z.object({ unlinked: z.literal(true), companyId: z.string() });
export type UnlinkCompanyResponse = z.infer<typeof UnlinkCompanyResponseSchema>;

/** 202 body of POST /companies/:id/scrape. */
export const ScrapeTriggerResponseSchema = z.object({
  status: z.enum(['queued', 'already_queued']),
  jobId: z.string().nullable(),
});
export type ScrapeTriggerResponse = z.infer<typeof ScrapeTriggerResponseSchema>;
