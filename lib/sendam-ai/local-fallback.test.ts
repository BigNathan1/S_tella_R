/**
 * Deterministic local fallback decoder tests.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import { localDecodeFallback } from "./local-fallback";

const VALID_STELLAR =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  [
    "parses pay <amount> usdc to <contact>",
    () => {
      const out = localDecodeFallback("pay 12.5 usdc to amara");
      return (
        out.intent === "SEND" &&
        out.amount === "12.5" &&
        out.asset === "USDC" &&
        out.recipient === "amara"
      );
    },
  ],
  [
    "parses transfer to Stellar StrKey",
    () => {
      const out = localDecodeFallback(`transfer 25 to ${VALID_STELLAR}`);
      return (
        out.intent === "SEND" &&
        out.amount === "25" &&
        out.recipient === VALID_STELLAR
      );
    },
  ],
  [
    "parses transfer to phone number",
    () => {
      const out = localDecodeFallback("send 10 usdc to +2348012345678");
      return (
        out.intent === "SEND" &&
        out.amount === "10" &&
        out.recipient === "+2348012345678"
      );
    },
  ],
  [
    "parses transfer to Telegram @username",
    () => {
      const out = localDecodeFallback("send 5 usdc to @vinci00001");
      return (
        out.intent === "SEND" &&
        out.amount === "5" &&
        out.recipient === "@vinci00001"
      );
    },
  ],
  [
    "refuses ambiguous prose recipient on full send (keeps guided flow safe)",
    () => {
      const out = localDecodeFallback("send 50 usdc to my landlord for rent");
      return out.intent === "SEND" && out.recipient === null;
    },
  ],
  [
    "recognizes faucet question",
    () => localDecodeFallback("how do I get testnet usdc?").intent === "FAUCET",
  ],
  [
    "recognizes fees question",
    () => localDecodeFallback("what are the fees?").intent === "FEES",
  ],
  [
    "recognizes contacts query",
    () => localDecodeFallback("show my saved contacts").intent === "LIST_CONTACTS",
  ],
  [
    "recognizes security question",
    () => localDecodeFallback("is my wallet safe?").intent === "SECURITY",
  ],
  [
    "maps hold / pending-send cancellation phrasings to CANCEL",
    () =>
      [
        "cancel",
        "Cancel it",
        "please cancel that",
        "cancel my held send",
        "cancel the pending transfer",
        "stop the scheduled payment",
        "cancel the hold",
        "no, cancel the send",
        "don't send it",
        "cancel my last transaction",
        "cancel the 50 usdc send to amara",
        "cancel all my pending sends please",
      ].every((t) => localDecodeFallback(t).intent === "CANCEL"),
  ],
  [
    "does not guess CANCEL when it is unclear what to cancel",
    () =>
      localDecodeFallback("cancel my wallet").intent !== "CANCEL" &&
      localDecodeFallback("cancel tella subscription").intent !== "CANCEL",
  ],
  [
    "cancellation phrasings never decode as SEND",
    () =>
      [
        "cancel the 50 usdc send to amara",
        "stop the transfer to +2348012345678",
        `cancel the payment to ${VALID_STELLAR}`,
      ].every((t) => {
        const out = localDecodeFallback(t);
        return out.intent !== "SEND" && out.amount === null && out.recipient === null;
      }),
  ],
  [
    "maps spend-limit questions to SECURITY",
    () =>
      [
        "what's my daily limit?",
        "what is my spending limit",
        "how much can I send today?",
        "how much more can i transfer",
        "send limit",
        "what are the transfer caps",
        "maximum I can send",
      ].every((t) => localDecodeFallback(t).intent === "SECURITY"),
  ],
  [
    "maps send-history variations to HISTORY",
    () =>
      [
        "show my last sends",
        "my recent transfers",
        "send history",
        "payment history",
        "what did I send yesterday",
        "who did i pay last week",
        "show me my previous 5 payments",
      ].every((t) => localDecodeFallback(t).intent === "HISTORY"),
  ],
  [
    "maps help variations to HELP",
    () =>
      [
        "what can i do here",
        "show me the options",
        "how do I use this",
        "I'm lost",
        "how do i get started",
      ].every((t) => localDecodeFallback(t).intent === "HELP"),
  ],
  [
    "keeps strict SEND parsing unchanged next to the new phrasings",
    () => {
      const ok = localDecodeFallback("send 5 usdc to amara");
      // Prose recipient: still the guided flow with no recipient guessed,
      // and the word "cancel" inside it does not trigger a cancellation.
      const prose = localDecodeFallback("send 50 usdc to my landlord to cancel the hold");
      const limitLabel = localDecodeFallback("pay 3 usdc to limit");
      return (
        ok.intent === "SEND" &&
        ok.recipient === "amara" &&
        prose.intent === "SEND" &&
        prose.recipient === null &&
        limitLabel.intent === "SEND" &&
        limitLabel.recipient === "limit"
      );
    },
  ],
  [
    "a sentence that merely mentions cancelling is not a cancellation",
    () =>
      localDecodeFallback("how do i cancel a held send?").intent !== "CANCEL" &&
      localDecodeFallback("what happens if i cancel the hold").intent !== "CANCEL",
  ],
  [
    "returns UNKNOWN for empty or unrecognized prose",
    () =>
      localDecodeFallback("").intent === "UNKNOWN" &&
      localDecodeFallback("what is the weather in lagos").intent === "UNKNOWN",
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

console.log(`local-fallback: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
