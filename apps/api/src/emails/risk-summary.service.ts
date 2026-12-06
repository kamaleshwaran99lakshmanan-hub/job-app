import { Injectable } from '@nestjs/common';
import type { DeterministicSignal, RiskBand } from '@job-assistant/shared';
import { LlmService } from '../llm/llm.service';

export interface SummaryInput {
  score: number;
  band: RiskBand;
  degradedMode: boolean;
  signals: DeterministicSignal[];
}

export const SUMMARY_SYSTEM_PROMPT = `You explain the result of an automated job-email risk check in 2 to 3 plain-English sentences.
Use ONLY the JSON facts you are given (score, band, degradedMode, triggered signals). Do not invent details, do not change or question the score or band, and do not give legal or financial advice.
If degradedMode is true, mention that header authentication could not be checked because only pasted text was available.
Output the sentences only, no lists, no headings.`;

export function buildFallbackSummary(input: SummaryInput): string {
  const triggered = input.signals.filter((s) => s.triggered && s.points > 0).sort((a, b) => b.points - a.points);
  const head = `Risk score ${input.score}/100 (${input.band}).`;
  const body = triggered.length
    ? `Triggered checks: ${triggered.slice(0, 4).map((s) => s.label).join('; ')}.`
    : 'No risk signals were triggered.';
  const degraded = input.degradedMode
    ? ' Header authentication was skipped because only pasted text was available.'
    : '';
  return `${head} ${body}${degraded}`;
}

@Injectable()
export class RiskSummaryService {
  constructor(private readonly llm: LlmService) {}

  /**
   * Evidence-only: the LLM sees the finalized verdict and static signal labels, never the email body
   * or free-text evidence, so nothing inside an email can steer the explanation.
   */
  async summarize(input: SummaryInput): Promise<{ summary: string; llmError: string | null }> {
    const facts = {
      score: input.score,
      band: input.band,
      degradedMode: input.degradedMode,
      triggeredSignals: input.signals
        .filter((s) => s.triggered && s.points > 0)
        .map((s) => ({ code: s.code, label: s.label, severity: s.severity, points: s.points })),
    };
    try {
      const text = await this.llm.generateText({ system: SUMMARY_SYSTEM_PROMPT, user: JSON.stringify(facts) });
      if (text.length > 800) throw new Error('summary too long');
      return { summary: text, llmError: null };
    } catch (err) {
      return {
        summary: buildFallbackSummary(input),
        llmError: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
