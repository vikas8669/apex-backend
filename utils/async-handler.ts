import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AuthenticatedActor } from '../middleware/auth.middleware';
import type { RequestTraceContext } from '../services/auth.service';
import { AppError } from './app-error';

export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
}

export function requireActor(req: Request): AuthenticatedActor {
  if (!req.authUser) {
    throw AppError.unauthorized('Authentication context is missing.');
  }
  return req.authUser;
}

export function getTraceContext(req: Request): RequestTraceContext {
  return {
    requestId: req.requestId ?? null,
    ipAddress: req.ip ?? null,
  };
}
