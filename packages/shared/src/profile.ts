import { z } from 'zod';

export const MAX_RESUME_BYTES = 5 * 1024 * 1024;
export const MAX_RESUME_VERSIONS = 5;

export const ResumeVersionSchema = z.object({
  id: z.string(),
  label: z.string(),
  filename: z.string(),
  storageKey: z.string(),
  uploadedAt: z.string(),
  /** First part of the extracted text; empty when the PDF had no readable text. */
  textPreview: z.string(),
});
export type ResumeVersion = z.infer<typeof ResumeVersionSchema>;

/** Reusable answer for application forms, keyed by a short label such as "notice_period". */
export const SavedAnswerSchema = z.string().trim().max(4000);
export type SavedAnswer = z.infer<typeof SavedAnswerSchema>;

export const SavedAnswerKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_ .-]*$/, 'Use letters, digits, spaces, dot, dash or underscore');

export const SavedAnswersSchema = z
  .record(SavedAnswerKeySchema, SavedAnswerSchema)
  .refine((v) => Object.keys(v).length <= 50, 'At most 50 saved answers');
export type SavedAnswers = z.infer<typeof SavedAnswersSchema>;

const shortList = z
  .array(z.string().trim().min(1).max(100))
  .max(20)
  // Case-insensitive: "Backend Engineer" and "backend engineer" are the same entry (first spelling wins).
  .transform((items) => {
    const seen = new Set<string>();
    return items.filter((item) => {
      const key = item.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });

export const UpdateProfileRequestSchema = z
  .object({
    targetRoles: shortList.optional(),
    locations: shortList.optional(),
    savedAnswers: SavedAnswersSchema.optional(),
  })
  .strict();
export type UpdateProfileRequest = z.infer<typeof UpdateProfileRequestSchema>;

export const ProfileResponseSchema = z.object({
  resumeVersions: z.array(ResumeVersionSchema),
  savedAnswers: SavedAnswersSchema,
  targetRoles: z.array(z.string()),
  locations: z.array(z.string()),
});
export type ProfileResponse = z.infer<typeof ProfileResponseSchema>;

export const DeleteResumeResponseSchema = z.object({ deleted: z.literal(true), versionId: z.string() });
export type DeleteResumeResponse = z.infer<typeof DeleteResumeResponseSchema>;
