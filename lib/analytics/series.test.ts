/**
 * /admin growth-series helper tests.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import {
  fillDailySeries,
  niceAxisMax,
  parseSeriesRange,
  seriesTotals,
  type SeriesPoint,
} from "./series";

const point = (day: string, over: Partial<SeriesPoint> = {}): SeriesPoint => ({
  day,
  sentCount: 0,
  sentUsdc: 0,
  newWallets: 0,
  telegramNew: 0,
  whatsappNew: 0,
  ...over,
});

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  [
    "parses 7d / 30d and falls back to 30 for anything else",
    () =>
      parseSeriesRange("7d") === 7 &&
      parseSeriesRange("7") === 7 &&
      parseSeriesRange(" 30D ") === 30 &&
      parseSeriesRange(["7d", "30d"]) === 7 &&
      parseSeriesRange("365d") === 30 &&
      parseSeriesRange("") === 30 &&
      parseSeriesRange(undefined) === 30 &&
      parseSeriesRange(null) === 30,
  ],
  [
    "fills a 7-day window ending on endDay, oldest first",
    () => {
      const out = fillDailySeries([], 7, "2026-12-19");
      return (
        out.length === 7 &&
        out[0].day === "2026-12-13" &&
        out[6].day === "2026-12-19" &&
        out.every((p) => p.sentCount === 0 && p.newWallets === 0)
      );
    },
  ],
  [
    "keeps reported days and zero-fills the gaps between them",
    () => {
      const out = fillDailySeries(
        [
          point("2026-12-15", { sentCount: 3, sentUsdc: 12.5, telegramNew: 2 }),
          point("2026-12-19", { newWallets: 4, whatsappNew: 1 }),
        ],
        7,
        "2026-12-19",
      );
      return (
        out.length === 7 &&
        out[2].day === "2026-12-15" &&
        out[2].sentCount === 3 &&
        out[2].sentUsdc === 12.5 &&
        out[2].telegramNew === 2 &&
        out[3].sentCount === 0 &&
        out[6].newWallets === 4 &&
        out[6].whatsappNew === 1
      );
    },
  ],
  [
    "drops rows outside the window and crosses month boundaries",
    () => {
      const out = fillDailySeries(
        [point("2026-10-01", { sentCount: 99 }), point("2026-11-30", { sentCount: 1 })],
        30,
        "2026-12-19",
      );
      return (
        out.length === 30 &&
        out[0].day === "2026-11-20" &&
        out.find((p) => p.day === "2026-11-30")?.sentCount === 1 &&
        !out.some((p) => p.sentCount === 99)
      );
    },
  ],
  [
    "axis max is never zero, so an empty window still draws",
    () => niceAxisMax([]) === 1 && niceAxisMax([0, 0, 0]) === 1 && niceAxisMax([NaN]) === 1,
  ],
  [
    "axis max rounds up to a readable number",
    () =>
      niceAxisMax([3]) === 5 &&
      niceAxisMax([7, 2]) === 10 &&
      niceAxisMax([10]) === 10 &&
      niceAxisMax([0.4]) === 0.5 &&
      niceAxisMax([180]) === 200 &&
      niceAxisMax([1234.56]) === 2000 &&
      niceAxisMax([2100]) === 2500,
  ],
  [
    "totals sum each series and round USDC to cents",
    () => {
      const t = seriesTotals([
        point("2026-12-18", { sentCount: 1, sentUsdc: 0.1, telegramNew: 1 }),
        point("2026-12-19", { sentCount: 2, sentUsdc: 0.2, whatsappNew: 3, newWallets: 2 }),
      ]);
      return (
        t.sentCount === 3 &&
        t.sentUsdc === 0.3 &&
        t.telegramNew === 1 &&
        t.whatsappNew === 3 &&
        t.newWallets === 2
      );
    },
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  let ok = false;
  try {
    ok = fn();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`analytics series: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
