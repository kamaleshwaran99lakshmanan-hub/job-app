import { describe, expect, it } from 'vitest';
import type { DeterministicSignal, ExtractedEmailData } from '@job-assistant/shared';
import { RiskScoringService, bandFor } from '../src/emails/risk-scoring.service';
import { makeSignal } from '../src/emails/signal.util';
import { EMPTY_EXTRACTION } from './helpers';

const scoring = new RiskScoringService();

function sig(code: string, triggered = true): DeterministicSignal {
  return makeSignal({ code, label: code, severity: 'HIGH', triggered, evidence: null });
}
const score = (codes: string[], extra: Partial<Parameters<RiskScoringService['score']>[0]> = {}) =>
  scoring.score({ signals: codes.map((c) => sig(c)), degradedMode: false, extraction: null, ...extra });

describe('RiskScoringService', () => {
  it.each([
    ['FEE_DEMAND', 60], ['FORGED_AUTH_HEADER', 35], ['AUTH_FAIL', 25], ['LOOKALIKE_DOMAIN', 35],
    ['FREEMAIL_HR', 25], ['EARLY_SENSITIVE_ID', 30], ['DOMAIN_AGE_LT_90D', 30],
    ['OFF_PLATFORM_CONTACT', 15], ['NO_INTERVIEW_OFFER', 15], ['EXTREME_URGENCY', 10],
  ])('%s is worth %i points', (code, points) => {
    expect(score([code as string]).score).toBe(points);
  });

  it('maps band boundaries 24/25/59/60', () => {
    expect([0, 24].map(bandFor)).toEqual(['LOW', 'LOW']);
    expect([25, 59].map(bandFor)).toEqual(['REVIEW', 'REVIEW']);
    expect([60, 100].map(bandFor)).toEqual(['HIGH', 'HIGH']);
  });

  it('a fee demand alone guarantees HIGH', () => {
    expect(score(['FEE_DEMAND'])).toMatchObject({ score: 60, band: 'HIGH' });
  });

  it('a new domain alone is REVIEW, never HIGH', () => {
    expect(score(['DOMAIN_AGE_LT_90D'])).toMatchObject({ score: 30, band: 'REVIEW' });
  });

  it('clamps to 100 and ignores untriggered signals', () => {
    const r = scoring.score({
      signals: [...['FEE_DEMAND', 'FORGED_AUTH_HEADER', 'LOOKALIKE_DOMAIN'].map((c) => sig(c)), sig('AUTH_FAIL', false)],
      degradedMode: false,
      extraction: null,
    });
    expect(r).toMatchObject({ score: 100, band: 'HIGH' });
  });

  it('is deterministic and does not mutate its input', () => {
    const signals = [sig('FREEMAIL_HR'), sig('EXTREME_URGENCY')];
    const snapshot = JSON.stringify(signals);
    const a = scoring.score({ signals, degradedMode: false, extraction: null });
    const b = scoring.score({ signals, degradedMode: false, extraction: null });
    expect(a).toEqual(b);
    expect(JSON.stringify(signals)).toBe(snapshot);
  });

  it('degraded paste mode gives header signals zero points with evidence', () => {
    const r = scoring.score({
      signals: [sig('AUTH_FAIL'), sig('ALIGNMENT_MISMATCH'), sig('FEE_DEMAND')],
      degradedMode: true,
      extraction: null,
    });
    expect(r.score).toBe(60);
    const auth = r.signals.find((s) => s.code === 'AUTH_FAIL');
    expect(auth).toMatchObject({ points: 0, triggered: false });
    expect(auth?.evidence).toMatch(/degraded paste mode/i);
  });

  describe('LLM corroboration', () => {
    const extraction = (patch: Partial<ExtractedEmailData['corroboratedFlags']>): ExtractedEmailData => ({
      ...EMPTY_EXTRACTION,
      corroboratedFlags: { ...EMPTY_EXTRACTION.corroboratedFlags, ...patch },
    });

    it('adds LLM_CORROBORATED_FEE (+30) / LLM_CORROBORATED_SENSITIVE_ID (+25) only when rules missed', () => {
      const fee = score([], { extraction: extraction({ feeOrDeposit: { detected: true, quote: 'send a token amount' } }) });
      expect(fee).toMatchObject({ score: 30, band: 'REVIEW' });
      expect(fee.signals.map((s) => s.code)).toEqual(['LLM_CORROBORATED_FEE']);

      const id = score([], { extraction: extraction({ sensitiveIdOrBank: { detected: true, quote: 'your card photo' } }) });
      expect(id).toMatchObject({ score: 25, band: 'REVIEW' });

      const both = score(['FEE_DEMAND', 'EARLY_SENSITIVE_ID'], {
        extraction: extraction({
          feeOrDeposit: { detected: true, quote: 'pay a fee' },
          sensitiveIdOrBank: { detected: true, quote: 'send aadhaar' },
        }),
      });
      expect(both.signals.some((s) => s.code.startsWith('LLM_'))).toBe(false);
      expect(both.score).toBe(90);
    });

    it('ignores a flag without a quote', () => {
      expect(score([], { extraction: extraction({ feeOrDeposit: { detected: true, quote: null } }) }).score).toBe(0);
    });

    it('can never suppress or reduce a triggered deterministic signal', () => {
      const withoutLlm = score(['FEE_DEMAND', 'EARLY_SENSITIVE_ID']);
      const withDenyingLlm = score(['FEE_DEMAND', 'EARLY_SENSITIVE_ID'], { extraction: extraction({}) });
      expect(withDenyingLlm.score).toBe(withoutLlm.score);
      expect(withDenyingLlm.band).toBe('HIGH');
      expect(withDenyingLlm.signals.filter((s) => s.triggered).map((s) => s.code)).toEqual(['FEE_DEMAND', 'EARLY_SENSITIVE_ID']);
    });
  });

  it('derives the recommended action from band and top signals only', () => {
    const r = score(['FEE_DEMAND', 'FREEMAIL_HR', 'EXTREME_URGENCY', 'OFF_PLATFORM_CONTACT']);
    expect(r.recommendedAction).toMatch(/^Do not reply/);
    expect(r.recommendedAction).toContain('Main concerns: FEE_DEMAND; FREEMAIL_HR; OFF_PLATFORM_CONTACT.');
    expect(score([]).recommendedAction).toMatch(/No major risk signals/);
  });
});
