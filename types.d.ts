import 'express';
import type { AuthenticatedActor } from './middleware/auth.middleware';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      authUser?: AuthenticatedActor;
    }
  }
}

export {};
