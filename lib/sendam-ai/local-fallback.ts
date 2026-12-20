import type { DecodedIntent, SendamIntent } from "./client";
import { isStellarAddress, normalizePhone } from "@/lib/utils/phone";

/**
 * Deterministic local fallback decoder used ONLY when `SENDAM_AI_BASE_URL` is
 * unset (local development, open-source contributors, CI/smoke testing).
 *
 * Why this exists: `sendam-ai` is a separate private service. Without a
 * deterministic fallback, anyone cloning this repo to contribute or review
 * cannot exercise natural-language bot replies locally.
 *
 * Safety rule (matching lib/agent/fast-path.ts):
 * - Liberal on read/help/info intents (false positive = harmless reply).
 * - Strict on SEND: only parses explicit `<verb> <amount> [usdc] to <recipient>`
 *   when recipient is a valid Stellar StrKey, phone number, or single-word
 *   saved contact label. Ambiguous prose returns UNKNOWN so nothing moves.
 */

/**
 * Phrasings checked BEFORE the general read patterns, because their words
 * collide with broader ones further down: "cancel my last transaction" must
 * not read as HISTORY, and "how much can I send today?" must not read as
 * BALANCE.
 *
 * Every target is still an intent from the closed set in ./client.ts, so
 * nothing new reaches lib/agent/handler.ts:
 * - Hold / pending-send cancellation -> CANCEL. The handler's CANCEL path
 *   stops the soonest held (timelocked) send first, then the latest pending
 *   send, and never moves money.
 * - Spend-limit questions -> SECURITY. The rolling 24h caps and the timelock
 *   on large sends are safety controls, and the reply is read-only.
 * - Send-history variations -> HISTORY.
 *
 * CANCEL acts on a real held send, so its pattern is anchored at both ends:
 * the message has to BE a cancellation ("cancel the held send", "no, stop
 * it"), not merely contain the word somewhere in a longer sentence. It must
 * also say what to cancel (a send, a hold, "it", "that"), so "cancel my
 * wallet" or "cancel tella" are not guessed at.
 */
const PRIORITY_PATTERNS: Array<[RegExp, SendamIntent]> = [
  [
    /^(?:(?:no|ok|okay|wait)[,!.]?\s+)?(?:please\s+)?(?:cancel|stop|abort|undo|call off|don'?t send|do not send)\b(?:\s+(?:it|that|this|them|(?:my|the|that|this|all(?:\s+my)?)\s+(?:(?:held|pending|scheduled|queued|timelocked|delayed|last|latest|recent|large)\s+)*(?:\d+(?:\.\d{1,7})?\s*(?:usdc|usd|dollars?)\s+)?(?:send|sends|transfer|transfers|payment|payments|hold|holds|transaction|transactions)(?:\s+to\s+\S+)?))?\s*(?:please)?[.!]*$/i,
    "CANCEL",
  ],
  [
    /\b(?:(?:daily|spend(?:ing)?|send(?:ing)?|transfer|transaction|payment|withdrawal)\s+(?:limit|limits|cap|caps|allowance)|(?:my|the)\s+(?:limit|limits)|how much (?:more )?can i (?:send|spend|transfer)|max(?:imum)? (?:i can )?(?:send|spend|transfer))\b/i,
    "SECURITY",
  ],
  [
    /\b(?:(?:my|the)\s+(?:last|latest|recent|past|previous)\s+(?:\d+\s+)?(?:sends|transfers|payments)|(?:send|sent|transfer|payment)s?\s+(?:history|log|list)|what (?:have|did) i (?:send|sent|pay|paid|receive|received)|who (?:have|did) i (?:send|sent|pay|paid))\b/i,
    "HISTORY",
  ],
];

const READ_PATTERNS: Array<[RegExp, SendamIntent]> = [
  [/\b(balance|how much do i have|funds|wallet total)\b/i, "BALANCE"],
  [/\b(address|wallet id|public key|receive|deposit)\b/i, "ADDRESS"],
  [/\b(history|transactions|recent sends|activity|receipts)\b/i, "HISTORY"],
  [/\b(contacts|beneficiaries|saved people|saved recipients)\b/i, "LIST_CONTACTS"],
  [/\b(faucet|testnet usdc|test usdc|free usdc|top up testnet)\b/i, "FAUCET"],
  [/\b(fee|fees|cost|charge|charges|gas)\b/i, "FEES"],
  [/\b(security|safe|custody|passkey|panic|protect)\b/i, "SECURITY"],
  [/\b(how does (this|it|tella) work|how it works)\b/i, "HOW_IT_WORKS"],
  [/\b(what is tella|about tella|who are you)\b/i, "ABOUT"],
  [/\b(create wallet|new wallet|setup wallet|set up wallet)\b/i, "CREATE_WALLET"],
  [
    /\b(help|menu|commands|what can you do|what can i do|options|instructions|get started|how do i use (?:this|it|tella)|i'?m (?:lost|stuck|confused))\b/i,
    "HELP",
  ],
  [/^(yes|yep|yeah|sure|ok|okay|confirm|proceed)$/i, "AFFIRM"],
  [/^(cancel|stop|abort|nevermind|never mind|no)$/i, "CANCEL"],
  [/^(hi|hello|hey|yo|gm|good morning|good afternoon|good evening)\b/i, "GREETING"],
  [/^(thanks|thank you|thx|cheers|appreciate it)\b/i, "THANKS"],
  [/^(bye|goodbye|see ya|see you|later)\b/i, "GOODBYE"],
];

const LOCAL_SEND_PATTERN =
  /^(?:please\s+)?(?:send|pay|transfer)\s+\$?(\d+(?:\.\d{1,6})?)\s*(?:usdc|usd|dollars?)?\s+to\s+(.+?)\s*$/i;

const PARTIAL_SEND_PATTERN =
  /^(?:please\s+)?(?:send|pay|transfer)(?:\s+\$?(\d+(?:\.\d{1,6})?))?(?:\s*(?:usdc|usd|dollars?))?(?:\s+to\s+(.+?))?\s*$/i;

const SINGLE_WORD_LABEL = /^[a-z][a-z'’-]{0,31}$/i;
const TELEGRAM_HANDLE = /^@[a-z0-9_]{3,32}$/i;

function makeIntent(
  intent: SendamIntent,
  extra: Partial<DecodedIntent> = {},
): DecodedIntent {
  return {
    intent,
    amount: null,
    asset: null,
    recipient: null,
    confidence: 1,
    ...extra,
  };
}

export function localDecodeFallback(text: string): DecodedIntent {
  const trimmed = text.trim();
  if (!trimmed) return makeIntent("UNKNOWN", { confidence: 0 });

  const fullSend = LOCAL_SEND_PATTERN.exec(trimmed);
  if (fullSend) {
    const [, rawAmount, rawRecipient] = fullSend;
    const amount = Number(rawAmount);
    const recipient = rawRecipient.trim();
    if (
      Number.isFinite(amount) &&
      amount > 0 &&
      (isStellarAddress(recipient) ||
        TELEGRAM_HANDLE.test(recipient) ||
        Boolean(normalizePhone(recipient)) ||
        SINGLE_WORD_LABEL.test(recipient))
    ) {
      return makeIntent("SEND", {
        amount: rawAmount,
        asset: "USDC",
        recipient,
        confidence: 0.95,
      });
    }
  }

  for (const [pattern, intent] of [...PRIORITY_PATTERNS, ...READ_PATTERNS]) {
    if (pattern.test(trimmed)) {
      return makeIntent(intent, { confidence: 0.9 });
    }
  }

  const partial = PARTIAL_SEND_PATTERN.exec(trimmed);
  if (partial) {
    const [, rawAmount, rawRecipient] = partial;
    const recipient = rawRecipient?.trim() || null;
    const safeRecipient =
      recipient &&
      (isStellarAddress(recipient) ||
        TELEGRAM_HANDLE.test(recipient) ||
        Boolean(normalizePhone(recipient)) ||
        SINGLE_WORD_LABEL.test(recipient))
        ? recipient
        : null;
    return makeIntent("SEND", {
      amount: rawAmount ?? null,
      asset: rawAmount ? "USDC" : null,
      recipient: safeRecipient,
      confidence: 0.9,
    });
  }

  return makeIntent("UNKNOWN", { confidence: 0 });
}
