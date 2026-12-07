/** Hard budget for every Phase 5 external verifier, network and cache included. */
export const EXTERNAL_CHECK_TIMEOUT_MS = 3000;

export class CheckerUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckerUnavailableError';
  }
}

/**
 * Runs `work` with an AbortSignal that fires after `ms`. Rejects with CheckerUnavailableError on timeout even
 * if `work` ignores the signal. The timer is always cleared, so no handle stays open.
 */
export async function withDeadline<T>(label: string, ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new CheckerUnavailableError(`${label} timed out after ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), timeout]);
  } catch (err) {
    if (err instanceof CheckerUnavailableError) throw err;
    throw new CheckerUnavailableError(`${label} failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    clearTimeout(timer);
  }
}
