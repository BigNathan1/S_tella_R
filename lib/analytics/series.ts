/**
 * Pure helpers for the /admin growth charts: window parsing, daily-bucket
 * gap filling and axis scaling. No database access, so they can be tested
 * on their own; lib/analytics/queries.ts does the reading.
 */

export type SeriesRange = 7 | 30;

export const SERIES_RANGES: readonly SeriesRange[] = [7, 30];
export const DEFAULT_SERIES_RANGE: SeriesRange = 30;

export interface SeriesPoint {
  day: string;
  sentCount: number;
  sentUsdc: number;
  newWallets: number;
  telegramNew: number;
  whatsappNew: number;
}

/**
 * `?range=7d` / `?range=30d` (or a bare 7 / 30) → the window in days.
 * Anything else falls back to the default rather than requesting an
 * arbitrary window from the database.
 */
export function parseSeriesRange(raw: string | string[] | null | undefined): SeriesRange {
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim().toLowerCase();
  if (value === "7" || value === "7d") return 7;
  if (value === "30" || value === "30d") return 30;
  return DEFAULT_SERIES_RANGE;
}

function addDays(isoDay: string, delta: number): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

const ZERO = { sentCount: 0, sentUsdc: 0, newWallets: 0, telegramNew: 0, whatsappNew: 0 };

/**
 * Exactly `days` consecutive points ending at `endDay`, oldest first.
 *
 * The SQL function already returns a gap-free series; this guarantees the
 * shape on the TypeScript side too, so the chart can never be handed a
 * compressed axis (a missing day drawn as no day at all) or a duplicate.
 * Days missing from `rows` become explicit zeros; rows outside the window
 * are dropped.
 */
export function fillDailySeries(
  rows: SeriesPoint[],
  days: number,
  endDay: string,
): SeriesPoint[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const out: SeriesPoint[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const day = addDays(endDay, -i);
    out.push({ ...ZERO, ...byDay.get(day), day });
  }
  return out;
}

/**
 * A y-axis maximum that is never zero and lands on a round number, so a
 * window with no activity still draws a valid axis (0 → 1) instead of
 * dividing by zero, and gridlines read as 0 / 25 / 50 … rather than 0 / 3.7.
 */
export function niceAxisMax(values: number[]): number {
  const max = Math.max(0, ...values.filter((v) => Number.isFinite(v)));
  if (max <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 2, 2.5, 5, 10]) {
    const candidate = step * magnitude;
    if (candidate >= max) return candidate;
  }
  return 10 * magnitude;
}

export function seriesTotals(points: SeriesPoint[]) {
  return points.reduce(
    (acc, p) => ({
      sentCount: acc.sentCount + p.sentCount,
      sentUsdc: Math.round((acc.sentUsdc + p.sentUsdc) * 100) / 100,
      newWallets: acc.newWallets + p.newWallets,
      telegramNew: acc.telegramNew + p.telegramNew,
      whatsappNew: acc.whatsappNew + p.whatsappNew,
    }),
    { ...ZERO },
  );
}
