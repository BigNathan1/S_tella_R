/**
 * CSV and JSON activity statement formatters for `/export-summary`.
 * Guards against CSV formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`).
 */

export interface ActivityRow {
  created_at: string;
  direction: string;
  amount_usdc: string;
  counterparty?: string | null;
  tx_hash?: string | null;
  status?: string | null;
}

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function sanitizeCsvCell(raw: string | null | undefined): string {
  const str = String(raw ?? "");
  const neutralized = FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function formatActivityCsv(rows: ActivityRow[]): string {
  const header = "date,direction,amount_usdc,counterparty,tx_hash,status";
  const body = rows.map((r) =>
    [
      sanitizeCsvCell(r.created_at),
      sanitizeCsvCell(r.direction),
      sanitizeCsvCell(r.amount_usdc),
      sanitizeCsvCell(r.counterparty ?? ""),
      sanitizeCsvCell(r.tx_hash ?? ""),
      sanitizeCsvCell(r.status ?? ""),
    ].join(","),
  );
  return [header, ...body].join("\n");
}

export function formatActivityJson(rows: ActivityRow[]): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      windowDays: 30,
      count: rows.length,
      transactions: rows,
    },
    null,
    2,
  );
}
