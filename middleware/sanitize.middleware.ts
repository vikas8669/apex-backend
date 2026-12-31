import type { NextFunction, Request, Response } from 'express';

const SECRET_STRING_KEYS = new Set([
  'password',
  'newPassword',
  'currentPassword',
  'recoveryCode',
]);

/**
 * Strips MongoDB operator injection keys ($...) and dotted keys recursively.
 */
export function sanitizeValue(
  value: unknown,
  parentKey?: string,
  depth = 0,
): unknown {
  if (depth > 12 || value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    if (parentKey && SECRET_STRING_KEYS.has(parentKey)) {
      return value.replace(/\0/g, '');
    }
    return value.replace(/\0/g, '');
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, undefined, depth + 1));
  }
  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith('$') || k.includes('.')) {
        continue;
      }
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
        continue;
      }
      clean[k] = sanitizeValue(v, k, depth + 1);
    }
    return clean;
  }
  return value;
}

export function sanitizeMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeValue(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    req.query = sanitizeValue(req.query) as Request['query'];
  }
  if (req.params && typeof req.params === 'object') {
    req.params = sanitizeValue(req.params) as Request['params'];
  }
  next();
}
