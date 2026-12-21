/**
 * Admin held-sends analytics helper tests. Runner-free — run with `pnpm test`.
 * Exits non-zero on any failure.
 */

import {
  aggregateHeldSendCounts,
  formatHoldCountdown,
  maskWalletAddress,
  parseHeldSendFilter,
  statesForHeldSendFilter,
  toAdminHeldSendRow,
} from "./held-sends";

type Check = [string, () => boolean];

const SAMPLE_STELLAR_SENDER =
  "GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ";
const SAMPLE_STELLAR_RECIPIENT =
  "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const SAMPLE_EVM = "0x1234567890abcdef1234567890abcdef12345678";

const CHECKS: Check[] = [
  // --- maskWalletAddress ---
  [
    "truncates valid Stellar G address",
    () => maskWalletAddress(SAMPLE_STELLAR_SENDER) === "GC3FNZ…TLAQ",
  ],
  [
    "truncates valid Stellar C contract address",
    () =>
      maskWalletAddress("CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5") ===
      "CBZAPW…MFX5",
  ],
  [
    "truncates legacy 0x EVM address",
    () => maskWalletAddress(SAMPLE_EVM) === "0x1234…5678",
  ],
  [
    "trims whitespace around valid address",
    () => maskWalletAddress(`  ${SAMPLE_STELLAR_SENDER}\n`) === "GC3FNZ…TLAQ",
  ],
  ["returns Unknown for null/undefined/empty", () =>
    maskWalletAddress(null) === "Unknown" &&
    maskWalletAddress(undefined) === "Unknown" &&
    maskWalletAddress("   ") === "Unknown",
  ],
  [
    "never leaks phone numbers or WhatsApp handles",
    () =>
      maskWalletAddress("+2348012345678") === "Masked" &&
      maskWalletAddress("whatsapp:+2348012345678") === "Masked",
  ],
  [
    "never leaks emails or display names",
    () =>
      maskWalletAddress("alice@example.com") === "Masked" &&
      maskWalletAddress("Chidi Okafor") === "Masked",
  ],
  [
    "rejects short malformed G string",
    () => maskWalletAddress("G12345") === "Masked",
  ],

  // --- parseHeldSendFilter & statesForHeldSendFilter ---
  [
    "parses known filters case-insensitively",
    () =>
      parseHeldSendFilter("active") === "active" &&
      parseHeldSendFilter(" RELEASED ") === "released" &&
      parseHeldSendFilter("Cancelled") === "cancelled" &&
      parseHeldSendFilter("issues") === "issues" &&
      parseHeldSendFilter("all") === "all",
  ],
  [
    "falls back to all on null, empty, or unknown filter",
    () =>
      parseHeldSendFilter(null) === "all" &&
      parseHeldSendFilter(undefined) === "all" &&
      parseHeldSendFilter("") === "all" &&
      parseHeldSendFilter("drop table") === "all",
  ],
  [
    "maps filters to expected database state lists",
    () =>
      statesForHeldSendFilter("all") === null &&
      JSON.stringify(statesForHeldSendFilter("active")) ===
        JSON.stringify(["holding", "executing"]) &&
      JSON.stringify(statesForHeldSendFilter("released")) ===
        JSON.stringify(["sent"]) &&
      JSON.stringify(statesForHeldSendFilter("cancelled")) ===
        JSON.stringify(["cancelled"]) &&
      JSON.stringify(statesForHeldSendFilter("issues")) ===
        JSON.stringify(["failed", "unknown"]),
  ],

  // --- formatHoldCountdown ---
  [
    "formats hours and zero-padded minutes when >= 1 hour left",
    () => {
      const now = Date.parse("2026-06-01T12:00:00Z");
      const release = "2026-06-02T11:05:30Z";
      return formatHoldCountdown(release, now) === "23h 05m";
    },
  ],
  [
    "formats minutes and zero-padded seconds when < 1 hour left",
    () => {
      const now = Date.parse("2026-06-01T12:00:00Z");
      const release = "2026-06-01T12:14:09Z";
      return formatHoldCountdown(release, now) === "14m 09s";
    },
  ],
  [
    "formats seconds when < 1 minute left",
    () => {
      const now = Date.parse("2026-06-01T12:00:00Z");
      const release = "2026-06-01T12:00:42Z";
      return formatHoldCountdown(release, now) === "42s";
    },
  ],
  [
    "returns Due now at or past release time",
    () => {
      const now = Date.parse("2026-06-01T12:00:00Z");
      return (
        formatHoldCountdown("2026-06-01T12:00:00Z", now) === "Due now" &&
        formatHoldCountdown("2026-06-01T11:59:59Z", now) === "Due now"
      );
    },
  ],
  [
    "returns em-dash on invalid release timestamp",
    () => formatHoldCountdown("not-a-date", Date.now()) === "—",
  ],

  // --- aggregateHeldSendCounts ---
  [
    "returns zeroed counts on empty input",
    () => {
      const c = aggregateHeldSendCounts([], []);
      return (
        c.total === 0 &&
        c.holding === 0 &&
        c.executing === 0 &&
        c.sent === 0 &&
        c.cancelled === 0 &&
        c.failed === 0 &&
        c.unknown === 0 &&
        c.holdingVolumeUsdc === 0
      );
    },
  ],
  [
    "aggregates every state bucket and sums active volume only",
    () => {
      const c = aggregateHeldSendCounts(
        [
          { state: "holding" },
          { state: "holding" },
          { state: "executing" },
          { state: "sent" },
          { state: "cancelled" },
          { state: "failed" },
          { state: "unknown" },
          { state: "bogus_ignored" },
        ],
        [
          { state: "holding", payload: { amount: "125.5" } },
          { state: "holding", payload: { amount: "24.555" } },
          { state: "executing", payload: { amount: 50 } },
          { state: "sent", payload: { amount: "9999" } },
          { state: "holding", payload: { amount: "-10" } },
          { state: "holding", payload: { amount: "NaN" } },
        ],
      );
      return (
        c.total === 7 &&
        c.holding === 2 &&
        c.executing === 1 &&
        c.sent === 1 &&
        c.cancelled === 1 &&
        c.failed === 1 &&
        c.unknown === 1 &&
        c.holdingVolumeUsdc === 200.06
      );
    },
  ],

  // --- toAdminHeldSendRow ---
  [
    "maps row cleanly, masks addresses, and preserves bigint onchain hold id",
    () => {
      const row = toAdminHeldSendRow({
        id: "hold-1",
        payload: {
          amount: "250.25",
          recipientAddress: SAMPLE_STELLAR_RECIPIENT,
        },
        authorized_at: "2026-06-01T10:00:00Z",
        release_at: "2026-06-02T10:00:00Z",
        state: "holding",
        cancelled_at: null,
        cancelled_by: null,
        onchain_hold_id: "9007199254740993",
        created_at: "2026-06-01T10:00:00Z",
        sender: { wallet_address: SAMPLE_STELLAR_SENDER },
      });
      return (
        row.id === "hold-1" &&
        row.senderAddress === "GC3FNZ…TLAQ" &&
        row.recipientAddress === "GCEZWK…74JZ" &&
        row.amountUsdc === 250.25 &&
        row.state === "holding" &&
        row.onchainHoldId === "9007199254740993" &&
        row.cancelledBy === null
      );
    },
  ],
  [
    "preserves onchain_hold_id 0 as string '0' and handles array sender shape",
    () => {
      const row = toAdminHeldSendRow({
        id: "hold-2",
        payload: { amount: "100", recipientAddress: SAMPLE_STELLAR_RECIPIENT },
        authorized_at: "2026-06-01T10:00:00Z",
        release_at: "2026-06-02T10:00:00Z",
        state: "cancelled",
        cancelled_at: "2026-06-01T11:00:00Z",
        cancelled_by: "freeze",
        onchain_hold_id: 0,
        created_at: "2026-06-01T10:00:00Z",
        sender: [{ wallet_address: SAMPLE_STELLAR_SENDER }],
      });
      return (
        row.senderAddress === "GC3FNZ…TLAQ" &&
        row.onchainHoldId === "0" &&
        row.cancelledBy === "freeze"
      );
    },
  ],
  [
    "strips unexpected PII in cancelled_by and handles corrupt state/amount",
    () => {
      const row = toAdminHeldSendRow({
        id: "hold-3",
        payload: { amount: "-50", recipientAddress: "+2348012345678" },
        authorized_at: "2026-06-01T10:00:00Z",
        release_at: "2026-06-02T10:00:00Z",
        state: "unexpected_state",
        cancelled_at: null,
        cancelled_by: "alice@example.com",
        onchain_hold_id: null,
        created_at: "2026-06-01T10:00:00Z",
        sender: null,
      });
      return (
        row.senderAddress === "Unknown" &&
        row.recipientAddress === "Masked" &&
        row.amountUsdc === 0 &&
        row.state === "unknown" &&
        row.cancelledBy === null &&
        row.onchainHoldId === null
      );
    },
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, check] of CHECKS) {
  let ok = false;
  try {
    ok = check();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`admin-held-sends: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
