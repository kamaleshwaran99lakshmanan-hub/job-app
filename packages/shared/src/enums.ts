import { z } from 'zod';

export const EmailSourceSchema = z.enum(['GMAIL', 'EML', 'PASTE']);
export type EmailSource = z.infer<typeof EmailSourceSchema>;

export const RiskBandSchema = z.enum(['LOW', 'REVIEW', 'HIGH']);
export type RiskBand = z.infer<typeof RiskBandSchema>;

export const AtsTypeSchema = z.enum(['GREENHOUSE', 'LEVER', 'ASHBY', 'WORKDAY', 'CUSTOM', 'UNKNOWN']);
export type AtsType = z.infer<typeof AtsTypeSchema>;

export const ApplicationStatusSchema = z.enum(['OPENED', 'PREFILLED', 'SUBMITTED']);
export type ApplicationStatus = z.infer<typeof ApplicationStatusSchema>;
