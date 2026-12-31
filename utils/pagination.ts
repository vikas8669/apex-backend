export interface ParsedPagination {
  readonly page: number;
  readonly limit: number;
  readonly skip: number;
}

export function parsePagination(
  query: Record<string, unknown>,
  defaults?: { readonly page?: number; readonly limit?: number; readonly maxLimit?: number },
): ParsedPagination {
  const maxLimit = defaults?.maxLimit ?? 100;
  const rawPage = Number(query.page ?? defaults?.page ?? 1);
  const rawLimit = Number(query.limit ?? defaults?.limit ?? 20);

  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1
    ? Math.min(maxLimit, Math.floor(rawLimit))
    : defaults?.limit ?? 20;

  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

export function escapeSearchRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
