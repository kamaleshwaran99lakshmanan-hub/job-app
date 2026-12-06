import type { DeterministicSignal, SignalSeverity } from '@job-assistant/shared';
import { SIGNAL_WEIGHTS } from './signal-weights';

export interface SignalInput {
  code: string;
  label: string;
  severity: SignalSeverity;
  triggered: boolean;
  evidence?: string | null;
}

export function makeSignal(input: SignalInput): DeterministicSignal {
  const weight = SIGNAL_WEIGHTS[input.code] ?? 0;
  return {
    code: input.code,
    label: input.label,
    severity: input.severity,
    weight,
    points: input.triggered ? weight : 0,
    triggered: input.triggered,
    evidence: input.evidence ?? null,
  };
}
