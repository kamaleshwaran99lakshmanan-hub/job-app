import type { LogLevel, LoggerService } from '@nestjs/common';

type Level = 'log' | 'error' | 'warn' | 'debug' | 'verbose' | 'fatal';
const SEVERITY: Record<Level, string> = { log: 'info', error: 'error', warn: 'warning', debug: 'debug', verbose: 'debug', fatal: 'critical' };

/** One JSON object per line on stdout/stderr: what Azure Container Apps / Log Analytics parse natively. */
export class JsonLogger implements LoggerService {
  constructor(
    private readonly write: (line: string, level: Level) => void = (line, level) => (level === 'error' || level === 'fatal' ? process.stderr : process.stdout).write(`${line}\n`),
    private readonly now: () => Date = () => new Date(),
  ) {}

  private emit(level: Level, message: unknown, optional: unknown[]): void {
    // Nest passes the context as the last string argument; errors pass the stack before it.
    const params = [...optional];
    const context = typeof params[params.length - 1] === 'string' && params.length > 0 ? (params.pop() as string) : undefined;
    const stack = level === 'error' && typeof params[0] === 'string' ? params[0] : message instanceof Error ? message.stack : undefined;
    const text = message instanceof Error ? message.message : typeof message === 'string' ? message : safeStringify(message);
    this.write(
      safeStringify({ timestamp: this.now().toISOString(), severity: SEVERITY[level], context, message: text, ...(stack ? { stack } : {}) }),
      level,
    );
  }

  log(message: unknown, ...optional: unknown[]): void { this.emit('log', message, optional); }
  error(message: unknown, ...optional: unknown[]): void { this.emit('error', message, optional); }
  warn(message: unknown, ...optional: unknown[]): void { this.emit('warn', message, optional); }
  debug(message: unknown, ...optional: unknown[]): void { this.emit('debug', message, optional); }
  verbose(message: unknown, ...optional: unknown[]): void { this.emit('verbose', message, optional); }
  fatal(message: unknown, ...optional: unknown[]): void { this.emit('fatal', message, optional); }
  setLogLevels?(_levels: LogLevel[]): void { /* all levels are emitted; filter in Log Analytics */ }
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify(String(value));
  }
}

export const wantsJsonLogs = (env: Record<string, string | undefined>): boolean =>
  env.LOG_FORMAT === 'json' || (env.LOG_FORMAT !== 'text' && env.NODE_ENV === 'production');
