import type { NextFunction, Request, Response } from 'express';
import { ZodError, type ZodTypeAny } from 'zod';
import { AppError, type ApiFieldError } from '../utils/app-error';

export interface RequestValidationSchemas {
  readonly body?: ZodTypeAny;
  readonly query?: ZodTypeAny;
  readonly params?: ZodTypeAny;
}

function formatZodIssues(err: ZodError): readonly ApiFieldError[] {
  return err.issues.map((issue) => ({
    field: issue.path.join('.') || 'payload',
    message: issue.message,
  }));
}

export function validateRequest(schemas: RequestValidationSchemas) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      if (schemas.params) {
        req.params = schemas.params.parse(req.params) as Request['params'];
      }
      if (schemas.query) {
        req.query = schemas.query.parse(req.query) as Request['query'];
      }
      if (schemas.body) {
        req.body = schemas.body.parse(req.body);
      }
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        next(
          AppError.validation(
            error.issues[0]?.message ?? 'Invalid request input.',
            formatZodIssues(error),
          ),
        );
        return;
      }
      next(error);
    }
  };
}
