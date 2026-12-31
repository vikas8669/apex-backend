import type { Response } from 'express';
import type { ApiErrorCode, ApiFieldError } from './app-error';

export interface PaginationMeta {
  readonly page: number;
  readonly limit: number;
  readonly totalItems: number;
  readonly totalPages: number;
  readonly hasNextPage: boolean;
}

export function sendSuccess<TData>(
  res: Response,
  data: TData,
  options?: {
    readonly statusCode?: number;
    readonly message?: string;
  },
): void {
  res.status(options?.statusCode ?? 200).json({
    success: true,
    data,
    ...(options?.message ? { message: options.message } : {}),
    timestamp: new Date().toISOString(),
  });
}

export function sendPaginated<TItem>(
  res: Response,
  params: {
    readonly items: readonly TItem[];
    readonly page: number;
    readonly limit: number;
    readonly totalItems: number;
    readonly message?: string;
  },
): void {
  const totalPages = Math.max(1, Math.ceil(params.totalItems / params.limit));
  const meta: PaginationMeta = {
    page: params.page,
    limit: params.limit,
    totalItems: params.totalItems,
    totalPages,
    hasNextPage: params.page < totalPages,
  };

  sendSuccess(
    res,
    {
      items: params.items,
      meta,
    },
    { message: params.message },
  );
}

export function sendError(
  res: Response,
  params: {
    readonly statusCode: number;
    readonly code: ApiErrorCode;
    readonly message: string;
    readonly requestId?: string;
    readonly errors?: readonly ApiFieldError[];
  },
): void {
  res.status(params.statusCode).json({
    success: false,
    code: params.code,
    message: params.message,
    ...(params.errors && params.errors.length > 0
      ? { errors: params.errors }
      : {}),
    ...(params.requestId ? { requestId: params.requestId } : {}),
  });
}
