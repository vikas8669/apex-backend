export type ApiErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR';

export interface ApiFieldError {
  readonly field: string;
  readonly message: string;
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ApiErrorCode;
  public readonly errors?: readonly ApiFieldError[];

  constructor(params: {
    readonly statusCode: number;
    readonly code: ApiErrorCode;
    readonly message: string;
    readonly errors?: readonly ApiFieldError[];
  }) {
    super(params.message);
    this.name = 'AppError';
    this.statusCode = params.statusCode;
    this.code = params.code;
    this.errors = params.errors;
  }

  static unauthorized(message = 'Authentication required.'): AppError {
    return new AppError({ statusCode: 401, code: 'UNAUTHORIZED', message });
  }

  static forbidden(
    message = 'You do not have permission to perform this action.',
  ): AppError {
    return new AppError({ statusCode: 403, code: 'FORBIDDEN', message });
  }

  static notFound(message = 'Requested resource was not found.'): AppError {
    return new AppError({ statusCode: 404, code: 'NOT_FOUND', message });
  }

  static validation(
    message: string,
    errors?: readonly ApiFieldError[],
  ): AppError {
    return new AppError({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message,
      errors,
    });
  }

  static conflict(message: string): AppError {
    return new AppError({ statusCode: 409, code: 'CONFLICT', message });
  }

  static rateLimited(
    message = 'Too many attempts. Please wait and try again later.',
  ): AppError {
    return new AppError({ statusCode: 429, code: 'RATE_LIMITED', message });
  }
}
