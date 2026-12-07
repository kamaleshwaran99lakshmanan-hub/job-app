/**
 * Optional Application Insights. Loaded lazily so local dev never imports the SDK, and any failure
 * (bad connection string, SDK problem) is logged and ignored: telemetry must never stop the API.
 */
export async function startTelemetry(connectionString: string | undefined, log: (msg: string) => void = console.warn): Promise<boolean> {
  if (!connectionString) return false;
  try {
    const ai = await import('applicationinsights');
    ai.setup(connectionString).setAutoCollectConsole(true, false).start();
    return true;
  } catch (err) {
    log(`Application Insights disabled: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
