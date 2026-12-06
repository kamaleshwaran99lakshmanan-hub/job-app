import { Injectable } from '@nestjs/common';
import type { DeterministicSignal, ExtractedEmailData, RiskBand } from '@job-assistant/shared';
import { HEADER_AUTH_CODES, SIGNAL_WEIGHTS } from './signal-weights';
import { makeSignal } from './signal.util';

export interface ScoringInput {
  signals: DeterministicSignal[];
  degradedMode: boolean;
  /** Verified LLM extraction, or null when the LLM was unavailable. Can only add evidence. */
  extraction: ExtractedEmailData | null;
}

export interface ScoringResult {
  score: number;
  band: RiskBand;
  signals: DeterministicSignal[];
  recommendedAction: string;
}

export function bandFor(score: number): RiskBand {
  if (score >= 60) return 'HIGH';
  if (score >= 25) return 'REVIEW';
  return 'LOW';
}

const ACTIONS: Record<RiskBand, string> = {
  HIGH: 'Do not reply, click links, open attachments or pay anything. This looks like a scam; verify the role only through the company\'s official careers site.',
  REVIEW: 'Proceed with caution. Verify the sender and the role on the company\'s official careers site before sharing documents or personal details.',
  LOW: 'No major risk signals were found. Still confirm the role on the company\'s official careers site and never pay to get a job.',
};

/** Pure, stateless scoring: the same inputs always give the same score. No I/O, no randomness. */
@Injectable()
export class RiskScoringService {
  score(input: ScoringInput): ScoringResult {
    const signals: DeterministicSignal[] = input.signals.map((s) => this.applyTable(s, input.degradedMode));
    signals.push(...this.corroboration(input, signals));

    const total = signals.reduce((sum, s) => sum + s.points, 0);
    const score = Math.max(0, Math.min(100, total));
    const band = bandFor(score);
    return { score, band, signals, recommendedAction: this.recommend(band, signals) };
  }

  private applyTable(signal: DeterministicSignal, degraded: boolean): DeterministicSignal {
    const weight = SIGNAL_WEIGHTS[signal.code] ?? signal.weight;
    if (degraded && HEADER_AUTH_CODES.has(signal.code)) {
      return {
        ...signal,
        weight,
        points: 0,
        triggered: false,
        evidence: signal.evidence ?? 'Skipped: degraded paste mode has no verifiable headers.',
      };
    }
    return { ...signal, weight, points: signal.triggered ? weight : 0 };
  }

  /** LLM-only evidence for what regexes missed. It is purely additive: nothing here can lower a score. */
  private corroboration(input: ScoringInput, scored: DeterministicSignal[]): DeterministicSignal[] {
    const flags = input.extraction?.corroboratedFlags;
    if (!flags) return [];
    const fired = (code: string): boolean => scored.some((s) => s.code === code && s.triggered);
    const out: DeterministicSignal[] = [];

    if (flags.feeOrDeposit.detected && flags.feeOrDeposit.quote && !fired('FEE_DEMAND')) {
      out.push(
        makeSignal({
          code: 'LLM_CORROBORATED_FEE',
          label: 'Fee / deposit request found by LLM (not matched by rules)',
          severity: 'MEDIUM',
          triggered: true,
          evidence: `LLM quote: "${flags.feeOrDeposit.quote.slice(0, 160)}"`,
        }),
      );
    }
    if (flags.sensitiveIdOrBank.detected && flags.sensitiveIdOrBank.quote && !fired('EARLY_SENSITIVE_ID')) {
      out.push(
        makeSignal({
          code: 'LLM_CORROBORATED_SENSITIVE_ID',
          label: 'Sensitive ID / bank request found by LLM (not matched by rules)',
          severity: 'MEDIUM',
          triggered: true,
          evidence: `LLM quote: "${flags.sensitiveIdOrBank.quote.slice(0, 160)}"`,
        }),
      );
    }
    return out;
  }

  private recommend(band: RiskBand, signals: DeterministicSignal[]): string {
    const top = signals
      .filter((s) => s.triggered && s.points > 0)
      .sort((a, b) => b.points - a.points || a.code.localeCompare(b.code))
      .slice(0, 3)
      .map((s) => s.label);
    return top.length ? `${ACTIONS[band]} Main concerns: ${top.join('; ')}.` : ACTIONS[band];
  }
}
