/**
 * Minimal leveled, timestamped logger.
 *
 * Kept dependency-free on purpose: the challenge stack is limited to axios +
 * cheerio, and a tiny console logger is enough to monitor crawl progress.
 */

export enum LogLevel {
  DEBUG = 10,
  INFO = 20,
  WARN = 30,
  ERROR = 40,
}

const LEVEL_LABEL: Record<LogLevel, string> = {
  [LogLevel.DEBUG]: "DEBUG",
  [LogLevel.INFO]: "INFO",
  [LogLevel.WARN]: "WARN",
  [LogLevel.ERROR]: "ERROR",
};

/** Resolve the active threshold from LOG_LEVEL env, defaulting to INFO. */
function resolveThreshold(): LogLevel {
  const raw = (process.env.LOG_LEVEL ?? "").toUpperCase();
  switch (raw) {
    case "DEBUG":
      return LogLevel.DEBUG;
    case "WARN":
      return LogLevel.WARN;
    case "ERROR":
      return LogLevel.ERROR;
    default:
      return LogLevel.INFO;
  }
}

let threshold: LogLevel = resolveThreshold();

/** Override the active log level at runtime. */
export function setLogLevel(level: LogLevel): void {
  threshold = level;
}

function emit(level: LogLevel, message: string, meta?: unknown): void {
  if (level < threshold) return;
  const timestamp = new Date().toISOString();
  const line = `${timestamp} [${LEVEL_LABEL[level]}] ${message}`;
  const write = level >= LogLevel.WARN ? console.error : console.log;
  if (meta !== undefined) {
    write(line, meta);
  } else {
    write(line);
  }
}

export const logger = {
  debug: (message: string, meta?: unknown): void =>
    emit(LogLevel.DEBUG, message, meta),
  info: (message: string, meta?: unknown): void =>
    emit(LogLevel.INFO, message, meta),
  warn: (message: string, meta?: unknown): void =>
    emit(LogLevel.WARN, message, meta),
  error: (message: string, meta?: unknown): void =>
    emit(LogLevel.ERROR, message, meta),
};
