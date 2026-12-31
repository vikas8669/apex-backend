import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const SAFE_REQ_ID_RE = /^[a-zA-Z0-9._-]{8,64}$/;

export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const inbound = req.header('X-Request-Id')?.trim();
  const requestId =
    inbound && SAFE_REQ_ID_RE.test(inbound) ? inbound : crypto.randomUUID();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}
