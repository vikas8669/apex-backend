import type { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { ZodError } from 'zod';
import { env } from '../config/env';
import { sendError } from '../utils/api-response';
import { AppError } from '../utils/app-error';
import { logger } from '../utils/logger';

export function notFoundMiddleware(req: Request, res: Response): void {
  sendError(res, {
    statusCode: 404,
    code: 'NOT_FOUND',
    message: `Route ${req.method} ${req.originalUrl} not found.`,
    requestId: req.requestId,
  });
}

export function errorHandlerMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) {
    return;
  }

  if (err instanceof AppError) {
    sendError(res, {
      statusCode: err.statusCode,
      code: err.code,
      message: err.message,
      errors: err.errors,
      requestId: req.requestId,
    });
    return;
  }

  if (err instanceof ZodError) {
    sendError(res, {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: err.issues[0]?.message ?? 'Validation failed.',
      errors: err.issues.map((i) => ({
        field: i.path.join('.') || 'payload',
        message: i.message,
      })),
      requestId: req.requestId,
    });
    return;
  }

  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Uploaded file exceeds the 5 MB size limit.'
        : err.message;
    sendError(res, {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message,
      requestId: req.requestId,
    });
    return;
  }

  if (err instanceof mongoose.Error.ValidationError) {
    const errors = Object.values(err.errors).map((e) => ({
      field: e.path,
      message: e.message,
    }));
    sendError(res, {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: errors[0]?.message ?? 'Database validation error.',
      errors,
      requestId: req.requestId,
    });
    return;
  }

  if (err instanceof mongoose.Error.CastError) {
    sendError(res, {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: `Invalid identifier format for "${err.path}".`,
      requestId: req.requestId,
    });
    return;
  }

  const mongoErr = err as {
    code?: number;
    keyPattern?: Record<string, unknown>;
    keyValue?: Record<string, unknown>;
  } | undefined;
  if (mongoErr?.code === 11000) {
    const dupKeys = Object.keys(
      mongoErr.keyPattern ?? mongoErr.keyValue ?? {},
    );
    const dupValues = mongoErr.keyValue ?? {};
    let conflictMessage = 'A record with this unique key already exists.';
    if (dupKeys.includes('username')) {
      conflictMessage = dupValues.username
        ? `Username "${String(dupValues.username)}" already exists. Choose a different username.`
        : 'This username already exists. Choose a different username.';
    } else if (dupKeys.includes('email')) {
      conflictMessage = dupValues.email
        ? `Email "${String(dupValues.email)}" is already registered.`
        : 'This email address is already registered.';
    } else if (dupKeys.includes('rollNumber')) {
      conflictMessage = dupValues.rollNumber
        ? `Roll number "${String(dupValues.rollNumber)}" already exists in this class.`
        : 'This roll number already exists in the selected class.';
    } else if (dupKeys.includes('classCode') || dupKeys.includes('batchCode')) {
      conflictMessage = 'This class and batch code combination already exists.';
    } else if (dupKeys.length > 0) {
      conflictMessage = `Duplicate value for ${dupKeys.join(', ')}.`;
    }

    sendError(res, {
      statusCode: 409,
      code: 'CONFLICT',
      message: conflictMessage,
      requestId: req.requestId,
    });
    return;
  }

  if (
    err instanceof Error &&
    err.message.includes('not allowed by CORS policy')
  ) {
    sendError(res, {
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Origin not permitted.',
      requestId: req.requestId,
    });
    return;
  }

  logger.error('HTTP', 'Unhandled server error', {
    requestId: req.requestId,
    path: req.originalUrl,
    method: req.method,
    error: err instanceof Error ? err.message : String(err),
    ...(env.isProduction ? {} : { stack: err instanceof Error ? err.stack : undefined }),
  });

  sendError(res, {
    statusCode: 500,
    code: 'SERVER_ERROR',
    message: 'An unexpected internal server error occurred.',
    requestId: req.requestId,
  });
}
