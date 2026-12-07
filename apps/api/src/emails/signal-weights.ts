/**
 * Single source of truth for signal points. The scoring engine and the checkers both read
 * this table, so weights cannot drift between where a signal is raised and where it is scored.
 */
export const SIGNAL_WEIGHTS: Readonly<Record<string, number>> = {
  FEE_DEMAND: 60,
  FORGED_AUTH_HEADER: 35,
  AUTH_FAIL: 25,
  LOOKALIKE_DOMAIN: 35,
  FREEMAIL_HR: 25,
  EARLY_SENSITIVE_ID: 30,
  DOMAIN_AGE_LT_90D: 30,
  OFF_PLATFORM_CONTACT: 15,
  NO_INTERVIEW_OFFER: 15,
  EXTREME_URGENCY: 10,
  ALIGNMENT_MISMATCH: 15,
  AUTH_UNVERIFIED: 5,
  LLM_CORROBORATED_FEE: 30,
  LLM_CORROBORATED_SENSITIVE_ID: 25,
  HEADER_AUTH_DISABLED: 0,
  /** Trust signal: negative points. Never lifts a fee demand out of HIGH (see RiskScoringService). */
  OFFICIAL_ATS_MATCH: -20,
  /** Phase 5 external verifiers. */
  MALICIOUS_LINK: 45,
  COMPANY_REGISTRY_NOT_FOUND: 15,
  /** Trust signal: the claimed company exists in an official registry. Gated like OFFICIAL_ATS_MATCH. */
  COMPANY_REGISTRY_VERIFIED: -10,
};

/** Codes produced by header authentication; these carry no points in degraded paste mode. */
export const HEADER_AUTH_CODES: ReadonlySet<string> = new Set([
  'AUTH_FAIL',
  'FORGED_AUTH_HEADER',
  'AUTH_UNVERIFIED',
  'ALIGNMENT_MISMATCH',
  'HEADER_AUTH_DISABLED',
]);
