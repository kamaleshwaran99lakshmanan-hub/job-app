const PARAM = 'report';

export function readReportParam(): string | null {
  return new URLSearchParams(window.location.search).get(PARAM);
}

/** Puts the report ID in the address bar so a refresh reloads the persisted report. */
export function writeReportParam(id: string | null, mode: 'push' | 'replace' = 'push'): void {
  if (readReportParam() === id) return;
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(PARAM, id);
  else url.searchParams.delete(PARAM);
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (mode === 'push') window.history.pushState({}, '', next);
  else window.history.replaceState({}, '', next);
}
