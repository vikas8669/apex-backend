type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const REDACTED_KEYS = new Set([
  'authorization',
  'password',
  'passwordhash',
  'token',
  'accesstoken',
  'refreshtoken',
  'refreshtokenhash',
  'secret',
  'jwtaccesssecret',
  'jwtrefreshsecret',
  'cloudinaryapisecret',
  'api_secret',
  'recoverycode',
  'codehash',
  'salt',
  'answerkey',
  'answerkeys',
  'correctoption',
  'correctoptionid',
  'correctindex',
  'iscorrect',
]);

export function sanitizeLogMeta(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogMeta(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (REDACTED_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeLogMeta(v, depth + 1);
    }
  }
  return out;
}

function writeLog(
  level: LogLevel,
  scope: string,
  message: string,
  meta?: unknown,
): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    scope,
    message,
    ...(meta !== undefined ? { meta: sanitizeLogMeta(meta) } : {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else if (process.env.NODE_ENV !== 'test') {
    console.log(line);
  }
}

export const logger = {
  debug: (scope: string, message: string, meta?: unknown) =>
    writeLog('debug', scope, message, meta),
  info: (scope: string, message: string, meta?: unknown) =>
    writeLog('info', scope, message, meta),
  warn: (scope: string, message: string, meta?: unknown) =>
    writeLog('warn', scope, message, meta),
  error: (scope: string, message: string, meta?: unknown) =>
    writeLog('error', scope, message, meta),
} as const;
