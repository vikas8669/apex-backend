import type { Response } from 'express';

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  let text = String(value);
  // Neutralize spreadsheet formula injection when exported to Excel/Sheets.
  if (FORMULA_PREFIX_RE.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function toCsvRow(cells: readonly unknown[]): string {
  return `${cells.map((c) => escapeCsvCell(c)).join(',')}\r\n`;
}

export function buildCsvString(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  const chunks: string[] = [toCsvRow(headers)];
  for (const row of rows) {
    chunks.push(toCsvRow(row));
  }
  return chunks.join('');
}

/**
 * Streams a CSV export in controlled chunks so large institutional reports
 * never accumulate large single buffers in memory.
 */
export async function streamCsvResponse(params: {
  readonly res: Response;
  readonly filename: string;
  readonly headers: readonly string[];
  readonly rowIterable: AsyncIterable<readonly unknown[]> | Iterable<readonly unknown[]>;
}): Promise<void> {
  const safeName = params.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  params.res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  params.res.setHeader(
    'Content-Disposition',
    `attachment; filename="${safeName}"`,
  );
  params.res.setHeader('X-Content-Type-Options', 'nosniff');

  params.res.write(toCsvRow(params.headers));
  for await (const row of params.rowIterable) {
    const canContinue = params.res.write(toCsvRow(row));
    if (!canContinue) {
      await new Promise<void>((resolve) => {
        params.res.once('drain', resolve);
      });
    }
  }
  params.res.end();
}
