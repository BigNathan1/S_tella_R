"use client";

import { useEffect, useRef, useState } from "react";
import {
  formatHoldCountdown,
  type AdminHeldSendRow,
  type HeldSendFilter,
  type HeldSendsSummary,
} from "@/lib/analytics/held-sends";
import type { HeldSendState } from "@/lib/supabase/types";

interface HeldSendsTableProps {
  initial: HeldSendsSummary;
  generatedAt: string;
}

const FILTER_OPTIONS: { key: HeldSendFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "released", label: "Released" },
  { key: "cancelled", label: "Cancelled" },
  { key: "issues", label: "Issues" },
];

export function HeldSendsTable({ initial, generatedAt }: HeldSendsTableProps) {
  const [summary, setSummary] = useState<HeldSendsSummary>(initial);
  const [filter, setFilter] = useState<HeldSendFilter>(initial.filter);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => {
    const parsed = Date.parse(generatedAt);
    return Number.isFinite(parsed) ? parsed : 0;
  });
  const abortRef = useRef<AbortController | null>(null);

  const hasHoldingRows = summary.recent.some((row) => row.state === "holding");

  useEffect(() => {
    if (!hasHoldingRows) return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [hasHoldingRows]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  async function selectFilter(next: HeldSendFilter) {
    setFilter(next);
    setError(null);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);

    try {
      const res = await fetch(
        `/api/admin/stats?holdState=${encodeURIComponent(next)}`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        },
      );
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const payload = (await res.json()) as {
        heldSends?: HeldSendsSummary;
        generatedAt?: string;
      };
      if (payload.heldSends) {
        setSummary(payload.heldSends);
      }
      if (payload.generatedAt) {
        const parsed = Date.parse(payload.generatedAt);
        if (Number.isFinite(parsed)) setNowMs(parsed);
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setError("Could not refresh held sends. Showing previous snapshot.");
    } finally {
      if (abortRef.current === controller) {
        setLoading(false);
      }
    }
  }

  const { counts, recent } = summary;
  const activeCount = counts.holding + counts.executing;
  const issuesCount = counts.failed + counts.unknown;

  function countForFilter(key: HeldSendFilter): number {
    switch (key) {
      case "all":
        return counts.total;
      case "active":
        return activeCount;
      case "released":
        return counts.sent;
      case "cancelled":
        return counts.cancelled;
      case "issues":
        return issuesCount;
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricPill
          label="Active holds"
          value={fmtNumber(activeCount)}
          sub={`${fmtNumber(counts.holdingVolumeUsdc)} USDC locked`}
        />
        <MetricPill label="Released" value={fmtNumber(counts.sent)} sub="Completed on-chain" />
        <MetricPill label="Cancelled" value={fmtNumber(counts.cancelled)} sub="User or freeze" />
        <MetricPill
          label="Needs attention"
          value={fmtNumber(issuesCount)}
          sub={
            counts.unknown > 0
              ? `${counts.unknown} unknown, ${counts.failed} failed`
              : `${counts.failed} failed`
          }
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Filter held sends by status"
        >
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={active}
                onClick={() => void selectFilter(opt.key)}
                className={
                  active
                    ? "rounded-full border border-ink-900 bg-ink-900 px-3 py-1 text-xs font-medium text-surface-0 transition-colors"
                    : "rounded-full border border-ink-200/70 bg-surface-50 px-3 py-1 text-xs font-medium text-ink-500 transition-colors hover:border-ink-300 hover:text-ink-900"
                }
              >
                {opt.label}{" "}
                <span className={active ? "ml-1 tabular-nums opacity-80" : "ml-1 tabular-nums text-ink-400"}>
                  {fmtNumber(countForFilter(opt.key))}
                </span>
              </button>
            );
          })}
        </div>

        <div className="text-xs text-ink-400">
          {loading ? "Refreshing…" : `Showing up to 20 most recent`}
        </div>
      </div>

      {error && (
        <p className="rounded-xl border border-amber-300/70 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200">
          {error}
        </p>
      )}

      {recent.length === 0 ? (
        <div className="rounded-xl border border-dashed border-ink-200/80 px-4 py-8 text-center text-sm text-ink-500">
          No held sends match this filter.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-ink-200/70 text-[11px] uppercase tracking-[0.12em] text-ink-400">
                <th className="py-2.5 pr-3 font-medium">Status</th>
                <th className="py-2.5 pr-3 font-medium">Amount</th>
                <th className="py-2.5 pr-3 font-medium">Sender</th>
                <th className="py-2.5 pr-3 font-medium">Recipient</th>
                <th className="py-2.5 pr-3 font-medium">On-chain Hold</th>
                <th className="py-2.5 text-right font-medium">Countdown / Release</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-200/50">
              {recent.map((row) => (
                <tr key={row.id} className="align-middle text-ink-900">
                  <td className="py-3 pr-3">
                    <StateBadge state={row.state} cancelledBy={row.cancelledBy} />
                  </td>
                  <td className="py-3 pr-3 font-medium tabular-nums">
                    {fmtNumber(row.amountUsdc)} USDC
                  </td>
                  <td className="py-3 pr-3 font-mono text-ink-500">{row.senderAddress}</td>
                  <td className="py-3 pr-3 font-mono text-ink-500">{row.recipientAddress}</td>
                  <td className="py-3 pr-3 font-mono tabular-nums text-ink-500">
                    {row.onchainHoldId ? `#${row.onchainHoldId}` : "—"}
                  </td>
                  <td className="py-3 text-right tabular-nums">
                    <CountdownCell row={row} nowMs={nowMs} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function MetricPill({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-ink-200/70 bg-surface-50 px-3.5 py-3">
      <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-ink-400">
        {label}
      </div>
      <div className="mt-1 font-display text-xl tabular-nums text-ink-900">{value}</div>
      <div className="mt-0.5 text-[11px] text-ink-500">{sub}</div>
    </div>
  );
}

function StateBadge({
  state,
  cancelledBy,
}: {
  state: HeldSendState;
  cancelledBy: string | null;
}) {
  const styles: Record<HeldSendState, { label: string; cls: string }> = {
    holding: {
      label: "Holding",
      cls: "border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-800/70 dark:bg-blue-950/50 dark:text-blue-200",
    },
    executing: {
      label: "Releasing",
      cls: "border-indigo-200 bg-indigo-50 text-indigo-800 dark:border-indigo-800/70 dark:bg-indigo-950/50 dark:text-indigo-200",
    },
    sent: {
      label: "Released",
      cls: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-200",
    },
    cancelled: {
      label: "Cancelled",
      cls: "border-ink-200 bg-surface-100 text-ink-600 dark:border-ink-700 dark:bg-surface-100 dark:text-ink-400",
    },
    failed: {
      label: "Failed",
      cls: "border-red-200 bg-red-50 text-red-800 dark:border-red-800/70 dark:bg-red-950/50 dark:text-red-200",
    },
    unknown: {
      label: "Unknown",
      cls: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700/70 dark:bg-amber-950/50 dark:text-amber-200",
    },
  };

  const entry = styles[state];
  return (
    <div className="flex flex-col items-start gap-0.5">
      <span
        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${entry.cls}`}
      >
        {entry.label}
      </span>
      {state === "cancelled" && cancelledBy && (
        <span className="text-[10px] text-ink-400">by {cancelledBy}</span>
      )}
    </div>
  );
}

function CountdownCell({ row, nowMs }: { row: AdminHeldSendRow; nowMs: number }) {
  const releaseLabel = formatTimestamp(row.releaseAt);

  if (row.state === "holding") {
    const countdown = formatHoldCountdown(row.releaseAt, nowMs);
    return (
      <div>
        <div className="font-medium text-ink-900">{countdown}</div>
        <div className="text-[11px] text-ink-400">{releaseLabel}</div>
      </div>
    );
  }

  if (row.state === "executing") {
    return (
      <div>
        <div className="font-medium text-ink-900">In flight</div>
        <div className="text-[11px] text-ink-400">{releaseLabel}</div>
      </div>
    );
  }

  if (row.state === "cancelled" && row.cancelledAt) {
    return (
      <div>
        <div className="text-ink-500">Cancelled</div>
        <div className="text-[11px] text-ink-400">{formatTimestamp(row.cancelledAt)}</div>
      </div>
    );
  }

  return (
    <div>
      <div className="text-ink-500">{row.state === "sent" ? "Released" : "Check ledger"}</div>
      <div className="text-[11px] text-ink-400">{releaseLabel}</div>
    </div>
  );
}

function fmtNumber(n: number): string {
  return n % 1 === 0
    ? n.toLocaleString("en-NG")
    : n.toLocaleString("en-NG", { maximumFractionDigits: 2 });
}

function formatTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleString("en-NG", {
    timeZone: "Africa/Lagos",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
