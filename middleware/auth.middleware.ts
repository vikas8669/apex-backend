import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import type { UserRole } from '../constants/roles';
import { AppError } from '../utils/app-error';

export interface AuthenticatedActor {
  readonly userId: string;
  readonly role: UserRole;
  readonly instituteId: string;
  readonly fullName: string;
  readonly tokenVersion: number;
}

export interface AccessTokenPayload {
  readonly sub: string;
  readonly role: UserRole;
  readonly instituteId: string;
  readonly fullName: string;
  readonly tokenVersion: number;
  readonly type: 'access';
}

export type ActiveUserVerifier = (userId: string) => Promise<{
  readonly active: boolean;
  readonly tokenVersion: number;
} | null>;

let userVerifier: ActiveUserVerifier | null = null;

export function registerActiveUserVerifier(verifier: ActiveUserVerifier): void {
  userVerifier = verifier;
}

export async function authenticateJwt(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.header('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw AppError.unauthorized('Missing or invalid Authorization Bearer token.');
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw AppError.unauthorized('Empty access token.');
    }

    const decoded = jwt.verify(
      token,
      env.jwtAccessSecret,
    ) as Partial<AccessTokenPayload>;

    if (
      decoded.type !== 'access' ||
      !decoded.sub ||
      !decoded.role ||
      !decoded.instituteId
    ) {
      throw AppError.unauthorized('Invalid access token claims.');
    }

    if (userVerifier) {
      const liveUser = await userVerifier(decoded.sub);
      if (!liveUser || !liveUser.active) {
        throw AppError.unauthorized('Account is inactive or unavailable.');
      }
      if (liveUser.tokenVersion !== (decoded.tokenVersion ?? 0)) {
        throw AppError.unauthorized('Session token has been revoked.');
      }
    }

    req.authUser = {
      userId: decoded.sub,
      role: decoded.role,
      instituteId: decoded.instituteId,
      fullName: decoded.fullName ?? 'User',
      tokenVersion: decoded.tokenVersion ?? 0,
    };

    next();
  } catch (error) {
    if (error instanceof AppError) {
      next(error);
      return;
    }
    next(AppError.unauthorized('Access token is invalid or expired.'));
  }
}
