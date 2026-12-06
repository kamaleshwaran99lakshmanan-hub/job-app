import type { DeterministicSignal, SignalSeverity } from '@job-assistant/shared';

export interface SignalInput {
  code: string;
  label: string;
  severity: SignalSeverity;
  weight: number;
  triggered: boolean;
  evidence?: string | null;
}

export function makeSignal(input: SignalInput): DeterministicSignal {
  return {
    code: input.code,
    label: input.label,
    severity: input.severity,
    weight: input.weight,
    points: input.triggered ? input.weight : 0,
    triggered: input.triggered,
    evidence: input.evidence ?? null,
  };
}
