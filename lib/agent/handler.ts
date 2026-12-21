import type {
  tellaUser,
  BeneficiaryPendingPayload,
  PendingAction,
  PendingSend,
  FreezeSource,
} from "@/lib/supabase/types";
import {
  completeOnboarding,
  findUserByWhatsApp,
  findUserByTelegramUsername,
} from "@/lib/users/repository";
import {
  getActivePending,
  deletePending,
  createPending,
  createPendingFlow,
  createPendingSaveBeneficiary,
} from "@/lib/pending_actions/repository";
import {
  createPendingSend,
  listActivePendingSends,
  deletePendingSend,
} from "@/lib/pending_sends/repository";
import {
  findBeneficiaryByLabel,
  createBeneficiary,
  listBeneficiaries,
} from "@/lib/beneficiaries/repository";
import { listRecentTransactions } from "@/lib/transactions/repository";
import { getWalletBalances } from "@/lib/wallet/stellar";
import { isMainnet, stellarNetwork } from "@/lib/wallet/network";
import { listChannels } from "@/lib/messaging/channels";
import { userHasCredential } from "@/lib/webauthn/repository";
import { getUsdToNgnRate, usdToNgn } from "@/lib/fx/naira";
import { checkSendLimits, formatLimitFailure } from "@/lib/sends/limits";
import { isResetRequest } from "@/lib/agent/detect-reset-request";
import { isFreezeRequest } from "@/lib/agent/detect-freeze-request";
import { isUnfreezeRequest } from "@/lib/agent/detect-unfreeze-request";
import {
  gateSpend,
  gateWalletReady,
  isFrozen,
  walletGateRemediation,
} from "@/lib/users/wallet-gate";
import { freezeAccount } from "@/lib/users/freeze";
import { cancelHeldSend, listHoldingForUser } from "@/lib/held_sends/repository";
import { factorCount, factorsPredating } from "@/lib/auth/factors";
import {
  createResetToken,
  buildResetUrl,
  RESET_TTL_MINUTES,
} from "@/lib/security/reset-tokens";
import { recordAuthAttempt, formatRetryAfter } from "@/lib/auth/rate-limit";
import { classifyRecipient, type ParsedSendIntent } from "@/lib/agent/parse-send";
import { mapDecodedSend } from "@/lib/agent/map-decoded-send";
import { decode, decodeFollowUp, SendamUnavailableError } from "@/lib/sendam-ai/client";
import { fastPathDecode, stripCommandPrefix } from "@/lib/agent/fast-path";
import {
  buildUserMuxedDeposit,
  getDepositRouterContractId,
} from "@/lib/wallet/muxed-deposit";
import { formatHoldCountdown } from "@/lib/held_sends/repository";
import {
  parseDelegateArgs,
  parseRevokeDelegateArgs,
} from "@/lib/wallet/delegate-command";
import { listTransactionsLast30Days } from "@/lib/transactions/repository";
import {
  formatActivityCsv,
  formatActivityJson,
} from "@/lib/transactions/export-statement";
import { sendTelegramDocument } from "@/lib/telegram/client";
import { formatUserLimitsSummary } from "@/lib/sends/limits";
import { checkConfidence, sanitizeModelReply } from "@/lib/agent/confidence";
import { nextQuestionFor } from "@/lib/sendam-ai/flows";
import { REPLIES, pickReply, formatAccountStatus } from "@/lib/agent/replies";
import { PROVIDERS } from "@/lib/messaging/providers";
import type { MessageProvider } from "@/lib/messaging/processed-messages";
import {
  QUICK_CHOICES,
  MENU_CHOICES,
  FREEZE_CHOICES,
  TELEGRAM_SEND_METHOD_CHOICES,
  WHATSAPP_SEND_METHOD_CHOICES,
  type Choice,
} from "@/lib/agent/menus";
import {
  isAffirmation,
  isDeclination,
  isNegation,
  isConfirmPayload,
} from "@/lib/agent/confirm-action";
import {
  BENEFICIARY_DECLINED_REPLY,
  beneficiaryNamePrompt,
  beneficiaryProposalPrompt,
  beneficiaryReAskPrompt,
  isBeneficiaryPayload,
  isValidBeneficiaryLabel,
  readConfirmReply,
} from "@/lib/agent/beneficiary-flow";
import {
  hasCommandKeyword,
  isStatusRequest,
} from "@/lib/agent/detect-command-keyword";
import {
  ABANDONED_REPLY,
  amountPrompt,
  amountRetryPrompt,
  beneficiaryChoices,
  isSendFlowPayload,
  parseSendAmount,
  parseSendReply,
  recipientPrompt,
  recipientPromptWithAmount,
} from "@/lib/agent/send-flow";
import { buildConfirmUrl } from "@/lib/confirm/url";

interface IncomingMessage {
  user: tellaUser;
  text: string;
  isNew: boolean;
  /**
   * Which channel this arrived on.
   *
   * Nothing here branches on it — that is the whole point of
   * lib/messaging/providers.ts. It is carried, not consulted: recorded on a
   * freeze so the audit trail says where the kill switch was pulled, and on
   * a pending send so the confirm page can return the user to the chat they
   * started in rather than to WhatsApp by default.
   */
  origin?: MessageProvider;
}

export interface HandlerResult {
  reply: string;
  /**
   * Tap-to-choose options.
   *
   * Deliberately NOT a widget name. This used to be
   * `interactive: "buttons" | "list"`, which named two Meta message types
   * and meant every other channel either implemented Meta's vocabulary or
   * got nothing. Each provider now draws these however it can — quick
   * replies, a list picker, an inline keyboard, or a line of plain text —
   * and lib/messaging/render.ts owns the fallback.
   *
   * The contract that makes it work: a tap must arrive back as inbound text
   * equal to the choice's `title`, so nothing downstream can tell a tap from
   * typing. See lib/agent/menus.ts.
   */
  choices?: Choice[];
  /**
   * A single call-to-action link. Rendered as a tappable button where the
   * channel has one, and appended to the message where it does not.
   */
  link?: { label: string; url: string };
  /**
   * A second plain-text message sent immediately after `reply`, for
   * content that should stand alone in its own bubble — a wallet address,
   * so a long-press → Copy grabs exactly that and nothing else mixed in
   * from surrounding sentence text.
   */
  followUp?: string;
  sideEffect?: { kind: "provision_wallet"; userId: string };
}

function isValidName(input: string): boolean {
  const trimmed = input.trim();
  if (trimmed.length < 2 || trimmed.length > 40) return false;
  return /^[\p{L}][\p{L}\s'-]*[\p{L}]$/u.test(trimmed);
}

function extractName(input: string): string {
  return input
    .trim()
    .replace(/^(my name is|i am|i'm|im|its|it's|call me)\s+/i, "")
    .replace(/[.!]+$/, "")
    .trim();
}

export async function handleIncomingMessage(
  message: IncomingMessage,
): Promise<HandlerResult> {
  const { user, text, isNew } = message;
  // Falls back to the channel recorded on the user row, which is the right
  // default for a caller that does not say: it is where they were last seen.
  const origin: MessageProvider = message.origin ?? user.whatsapp_channel;

  if (isNew) {
    return {
      reply: [
        "👋 Welcome to tella!",
        "",
        "Send and receive USDC right here in chat — no exchange, no app, no seed phrase to lose. I'll set your wallet up in about 30 seconds.",
        "",
        "What should I call you?",
        "",
        "(Just reply with your name)",
      ].join("\n"),
    };
  }

  if (user.onboarding_step === "awaiting_name") {
    return handleNameEntry({ user, text });
  }

  // The local detectors below are matched against the text with one leading
  // slash removed, so /freeze is the kill switch and not an unrecognised
  // string. Registering these in Telegram's command menu puts them one tap
  // away, and a menu entry that silently does nothing is worse than no menu
  // entry — isFreezeRequest anchors on "^\s*freeze$", which "/freeze" does
  // not match. Only the detectors see this; the decoder still gets the user's
  // own words.
  const command = stripCommandPrefix(text.trim());

  // A backend-initiated multi-turn flow (e.g. beneficiary-save) is a short,
  // mandatory back-and-forth — every message must be captured until it
  // resolves. Pending *sends* are deliberately NOT intercepted here: a user
  // can have several at once, and typing a new "send X to Y" while one is
  // outstanding must start a fresh one rather than being swallowed by an
  // old prompt (see handleOnboardedUser, which checks for a structured send
  // before anything pending-send-related).
  const pending = await getActivePending(user.id);

  // A proposed destructive action outranks everything, including a fresh
  // freeze request: someone who typed "freeze", read the prompt and typed
  // "freeze" again means yes, not start over. Resolved with no decoder call
  // at all — see lib/agent/confirm-action.ts for why that is not an
  // optimisation but a requirement.
  if (pending?.kind === "confirm") {
    const resolution = await resolvePendingConfirmation({ user, pending, text });
    if (resolution) return resolution;
    // Fell through: the message was not an answer. The row is gone and the
    // message gets handled normally below, rather than being scolded for
    // arriving at the wrong moment.
  }

  // Checked before the pending-flow interception below, not after. A user
  // halfway through "save this recipient?" whose phone has just been stolen
  // must not have "freeze" swallowed as an answer to a beneficiary prompt.
  // This is also matched before any decoder runs, for the reason
  // detect-freeze-request.ts gives: the kill switch cannot depend on a
  // network call to a service that may be the thing that is down.
  if (isFreezeRequest(command)) return startFreezeConfirmation(user, origin);

  if (isUnfreezeRequest(command)) return handleUnfreezeRequest(user, origin);

  if (isTelegramLinkRequest(command)) return handleTelegramLinkRequest(user, origin);

  if (isGoogleLinkRequest(command)) return handleGoogleLinkRequest(user, origin);

  // Read-only, so it answers without disturbing a flow in progress. Above the
  // flows so "/status" is never taken as a recipient or a beneficiary name.
  if (isStatusRequest(text)) return { reply: await getStatusReply(user) };

  // Sits below the kill switch and above the decoder-backed flows. Below,
  // because someone mid-send whose phone has just been taken must reach
  // "freeze" without first having to finish or abandon a payment. Above,
  // because this flow captures plain answers — a bare "5" is an amount here
  // and nothing anywhere else.
  if (pending?.kind === "send") {
    return handleSendFlowResponse({ user, pending, text, origin });
  }

  // Above the generic flow handler and, like it, below the kill switch. Its
  // own branch because it shares nothing with `flow` any more: no token, no
  // decoder call, and a payload that holds the recipient in the clear. See
  // migrations/0023.
  if (pending?.kind === "save_beneficiary") {
    return handleBeneficiaryPendingResponse({ user, pending, text, origin });
  }

  if (pending?.kind === "flow") {
    return handleFlowPendingResponse({ user, pending, text });
  }

  return handleOnboardedUser({ user, text, origin });
}

async function handleNameEntry({
  user,
  text,
}: {
  user: tellaUser;
  text: string;
}): Promise<HandlerResult> {
  const candidate = extractName(text);

  if (!isValidName(candidate)) {
    return {
      reply: [
        "Hmm, that doesn't look like a name 🤔",
        "",
        "Could you reply with just your first name? Something like *Evan* or *Adaeze*.",
      ].join("\n"),
    };
  }

  const updated = await completeOnboarding({
    userId: user.id,
    name: candidate,
  });

  const firstNameValue = updated.profile_name?.split(" ")[0] ?? candidate;

  return {
    reply: [
      `Nice to meet you, ${firstNameValue}! 🎉`,
      "",
      "I'm setting up your tella wallet now — give me a few seconds. I'll send your address as soon as it's ready.",
    ].join("\n"),
    sideEffect: { kind: "provision_wallet", userId: user.id },
  };
}

/**
 * How many consecutive decode failures a flow gets before it releases the
 * conversation. Two: the first is plausibly a blip worth retrying, and a
 * third would mean the user has typed three messages into a conversation
 * that cannot advance.
 */
const MAX_FLOW_FAILURES = 2;

/**
 * Interprets one reply within a pending multi-turn flow via sendam-ai's
 * stateless token mechanism. `pending.payload` only ever holds an opaque
 * `{ flow, token }` — this function forwards the token, never parses it.
 */
async function handleFlowPendingResponse({
  user,
  pending,
  text,
}: {
  user: tellaUser;
  pending: PendingAction;
  text: string;
}): Promise<HandlerResult> {
  const name = firstName(user);

  if (
    isConfirmPayload(pending.payload) ||
    isSendFlowPayload(pending.payload) ||
    isBeneficiaryPayload(pending.payload)
  ) {
    // Unreachable via the dispatcher, which routes on `kind`. Guarded anyway
    // so a row whose kind and payload disagree cannot be read as a flow.
    console.error("[flow] non-flow payload on a flow row", { id: pending.id });
    await deletePending(pending.id);
    return { reply: pickReply(REPLIES.unknown, { name }), choices: QUICK_CHOICES };
  }

  const { flow, token } = pending.payload;
  const failures = pending.payload.failures ?? 0;

  let result: Awaited<ReturnType<typeof decodeFollowUp>>;
  try {
    result = await decodeFollowUp(text, token);
  } catch (err) {
    console.error("[agent] decodeFollowUp failed", {
      userId: user.id,
      flow,
      failures,
      err,
    });

    // The row is still kept on the first failure, for the original reason:
    // the user's retry should hit the same token rather than have the flow
    // fabricate progress on our outage.
    //
    // But keeping it forever was its own bug. A token that has genuinely
    // expired on sendam-ai's side throws every time, and while it does this
    // handler captures EVERY message the user sends — for up to the full
    // 15-minute TTL — and answers all of them with this same line, whatever
    // they actually typed. Someone trying to check their balance, or start a
    // send, or ask for help, just gets told to say it again. So after a
    // second consecutive failure the flow gives the conversation back.
    if (failures + 1 >= MAX_FLOW_FAILURES) {
      await deletePending(pending.id);
      return {
        reply: [
          `Sorry ${name}, I lost the thread of that one.`,
          "",
          "Let's start over — what would you like to do?",
        ].join("\n"),
        choices: QUICK_CHOICES,
      };
    }

    await createPendingFlow({
      userId: user.id,
      flow,
      token,
      failures: failures + 1,
    });
    return { reply: "Sorry, having a little trouble right now — could you say that again?" };
  }

  if (result.status === "IN_PROGRESS") {
    await createPendingFlow({ userId: user.id, flow: result.flow, token: result.token });
    return { reply: nextQuestionFor(result.flow, result.slots) ?? "Sorry, could you say that again?" };
  }

  await deletePending(pending.id);
  return { reply: pickReply(REPLIES.unknown, { name }), choices: QUICK_CHOICES };
}

/**
 * One answer to "want to save this recipient?".
 *
 * Runs on lib/agent/beneficiary-flow.ts and nothing else — no token, no
 * decoder, no fetch. See BeneficiaryPendingPayload and migrations/0023 for
 * why: this used to be a sendam-ai flow, and a courtesy question that depends
 * on a language model to hear the word "yes" is a question that disappears
 * whenever that service has a bad thirty seconds.
 *
 * The row is kept until the flow actually resolves. Every re-ask below
 * rewrites it rather than deleting and re-minting, because the recipient's
 * address lives in it and losing that mid-conversation is how a name ends up
 * attached to nothing.
 */
async function handleBeneficiaryPendingResponse({
  user,
  pending,
  text,
  origin,
}: {
  user: tellaUser;
  pending: PendingAction;
  text: string;
  origin: MessageProvider;
}): Promise<HandlerResult> {
  const name = firstName(user);

  if (!isBeneficiaryPayload(pending.payload)) {
    // Unreachable via the dispatcher, which routes on `kind`. Guarded anyway
    // so a row whose kind and payload disagree cannot be read as an offer.
    console.error("[beneficiary] non-beneficiary payload on a beneficiary row", {
      id: pending.id,
    });
    await deletePending(pending.id);
    return { reply: pickReply(REPLIES.unknown, { name }), choices: QUICK_CHOICES };
  }

  const payload = pending.payload;

  // The offer is a courtesy question, not an interrogation. If the next
  // message is plainly a new request — "balance", "send 5 to chidi" — it is
  // not an answer. Drop the offer, say so, and do the thing they asked for.
  if (hasCommandKeyword(text)) {
    await deletePending(pending.id);
    const next = await handleOnboardedUser({ user, text, origin });
    return {
      ...next,
      reply: `Dropping the beneficiary save for now.\n\n${next.reply}`,
    };
  }

  // Checked at BOTH steps, and the name step is the one that needs saying.
  // "no" is a perfectly valid beneficiary label — two letters, no punctuation
  // — so without this, someone answering "what would you like to save them
  // as?" with "no" gets a saved beneficiary called No. The token flow got
  // this for free because sendam-ai resolved `confirmed: false` even from a
  // reply to the name question; reading locally means saying it out loud.
  if (isDeclination(text.trim()) || isNegation(text.trim())) {
    await deletePending(pending.id);
    return { reply: BENEFICIARY_DECLINED_REPLY };
  }

  if (payload.step === "name") {
    return saveBeneficiaryUnder({ user, pending, payload, label: text });
  }

  const reading = readConfirmReply(text, payload);

  switch (reading.kind) {
    case "declined":
      await deletePending(pending.id);
      return { reply: BENEFICIARY_DECLINED_REPLY };

    case "accepted":
      // A name was proposed and this yes accepts it, so there is nothing left
      // to ask.
      if (reading.label) {
        return saveBeneficiaryUnder({ user, pending, payload, label: reading.label });
      }
      await advanceBeneficiaryStep({ user, payload, step: "name" });
      return { reply: beneficiaryNamePrompt() };

    case "proposed":
      // Not yes and not no, but it could be the name they thought we were
      // asking for. Offer that reading back rather than repeating ourselves.
      await advanceBeneficiaryStep({
        user,
        payload,
        step: "confirm",
        proposedLabel: reading.label,
      });
      return { reply: beneficiaryProposalPrompt(reading.label) };

    case "unreadable":
      return {
        reply: payload.proposedLabel
          ? beneficiaryProposalPrompt(payload.proposedLabel)
          : beneficiaryReAskPrompt(),
      };
  }
}

/** The recipient half of the payload, carried across every re-ask. */
function beneficiaryContext(payload: BeneficiaryPendingPayload) {
  return {
    recipientAddress: payload.recipientAddress,
    recipientUserId: payload.recipientUserId,
    recipientWhatsappNumber: payload.recipientWhatsappNumber,
    suggestedLabel: payload.suggestedLabel,
  };
}

/**
 * Move the offer to its next question. Upserts on user_id, so this rewrites
 * the row in place.
 *
 * A failure here is deliberately swallowed rather than thrown. Throwing would
 * reach the webhook route, which on the Meta channel has no fallback message
 * of its own, so the user would get silence. Swallowing leaves the row on its
 * previous step, and the previous step is always `confirm` — where an
 * unrecognised reply is read as a proposed name and offered back. So the
 * worst case is one extra round trip, and the flow still completes.
 */
async function advanceBeneficiaryStep({
  user,
  payload,
  step,
  proposedLabel,
}: {
  user: tellaUser;
  payload: BeneficiaryPendingPayload;
  step: BeneficiaryPendingPayload["step"];
  proposedLabel?: string;
}): Promise<void> {
  try {
    await createPendingSaveBeneficiary({
      userId: user.id,
      payload: {
        ...beneficiaryContext(payload),
        step,
        ...(proposedLabel ? { proposedLabel } : {}),
      },
    });
  } catch (err) {
    console.error("[beneficiary] could not advance the offer", {
      userId: user.id,
      step,
      err,
    });
  }
}

async function saveBeneficiaryUnder({
  user,
  pending,
  payload,
  label,
}: {
  user: tellaUser;
  pending: PendingAction;
  payload: BeneficiaryPendingPayload;
  label: string;
}): Promise<HandlerResult> {
  const trimmed = label.trim();

  if (!isValidBeneficiaryLabel(trimmed)) {
    return askForAnotherName({
      user,
      payload,
      replyPrefix: "That doesn't look like a name I can save. Try something like *Chidi* or *Mum*.",
    });
  }

  const existing = await findBeneficiaryByLabel(user.id, trimmed);
  if (existing) {
    return askForAnotherName({
      user,
      payload,
      replyPrefix: `You already have a beneficiary called *${existing.label}*. Try a different name.`,
    });
  }

  const result = await createBeneficiary({
    userId: user.id,
    label: trimmed,
    recipientUserId: payload.recipientUserId,
    recipientAddress: payload.recipientAddress,
    recipientWhatsappNumber: payload.recipientWhatsappNumber,
  });

  if (!result.ok) {
    // Lost the race against the unique index on (user_id, lower(label)) —
    // belt-and-suspenders alongside the lookup above.
    return askForAnotherName({
      user,
      payload,
      replyPrefix: `You already have a beneficiary called *${trimmed}*. Try a different name.`,
    });
  }

  // Only now. Deleting before the insert is what would strand the address if
  // any of the checks above sent us back for another name.
  await deletePending(pending.id);

  return {
    reply: [
      `✓ Saved as *${trimmed}*.`,
      "",
      `Next time just say "send 5 usdc to ${trimmed}".`,
    ].join("\n"),
  };
}

/**
 * The name was refused. Put the offer back on the name question — clearing
 * any proposal, since the proposal is the thing that was just refused.
 */
async function askForAnotherName({
  user,
  payload,
  replyPrefix,
}: {
  user: tellaUser;
  payload: BeneficiaryPendingPayload;
  replyPrefix: string;
}): Promise<HandlerResult> {
  await advanceBeneficiaryStep({ user, payload, step: "name" });
  return { reply: replyPrefix };
}
/**
 * tella never calls a faucet API on Stellar the way it did on Arc — Circle's
 * Stellar Testnet faucet has no equivalent automated drip endpoint tella's
 * account can reach (see migrations/README.md's Arc → Stellar section). So
 * this always points the user at the web faucet directly; there is no
 * asset-selection step left to ask about.
 */
async function handleFaucetIntent({ user }: { user: tellaUser }): Promise<HandlerResult> {
  const name = firstName(user);

  if (isMainnet()) {
    return { reply: pickReply(REPLIES.faucetUnavailable, { name }), choices: QUICK_CHOICES };
  }

  const gate = gateSpend(user);
  if (!gate.ok || !user.wallet_address) {
    if (gate.ok === false && gate.reason === "frozen") return frozenReply(name);
    return { reply: pickReply(REPLIES.walletNotReady, { name }) };
  }

  return {
    reply: pickReply(REPLIES.faucetWebFallback, { name }),
    // Its own bubble so a long-press → Copy grabs exactly the address.
    followUp: user.wallet_address,
  };
}

/** A confirm-send prompt + the link that opens the confirm page. */
function confirmResult(pending: PendingSend): HandlerResult {
  return {
    reply: buildConfirmBody(pending),
    link: { label: "Confirm send", url: buildConfirmUrl(pending.id) },
  };
}

function buildConfirmBody(pending: PendingSend): string {
  const p = pending.payload;
  const recipientLabel = p.recipientName ?? p.recipientAddress;
  return [
    `Confirm send: *${p.amount} USDC* to ${recipientLabel}`,
    "",
    "Tap *Confirm send* below to authorize with Face ID, your fingerprint, or your PIN.",
    "",
    "Reply *no* to cancel.",
  ].join("\n");
}

function firstName(user: tellaUser): string {
  return user.profile_name?.split(" ")[0] ?? "there";
}

async function handleOnboardedUser({
  user,
  text,
  origin,
}: {
  user: tellaUser;
  text: string;
  origin: MessageProvider;
}): Promise<HandlerResult> {
  const name = firstName(user);
  const trimmed = text.trim();

  if (!trimmed)
    return { reply: pickReply(REPLIES.empty, { name }), choices: QUICK_CHOICES };

  // Debug health-check stays deterministic.
  if (trimmed.toLowerCase() === "ping") return { reply: "pong ✓" };

  // The other half of the promise buildConfirmBody makes.
  //
  // "Reply *no* to cancel" was printed under every confirm link and nothing
  // listened for it: a pending send is a tella_pending_send row, and the only
  // declination check in this file reads tella_pending_action, which a send
  // never creates. So "no" reached the decoder, came back UNKNOWN, and the
  // user got the generic help menu — while the link they were trying to kill
  // stayed live. Matched before the decoder for the same reason freeze and
  // reset are: cancelling must not depend on a service that may be down.
  //
  // Gated on there actually being something to cancel, so a conversational
  // "no" with nothing pending is still handled normally below.
  if (isNegation(trimmed)) {
    const pendingSends = await listActivePendingSends(user.id);
    if (pendingSends.length > 0) return cancelMostRecentPendingSend(user);
  }

  // Matched before decode() on purpose — see detect-reset-request.ts. A
  // locked-out user must get the recovery link even when sendam-ai is down.
  const strippedForPin = stripCommandPrefix(trimmed);
  if (
    isResetRequest(trimmed) ||
    /^(?:set|setup|create|my)?\s*pin$/i.test(strippedForPin)
  ) {
    return startPinReset(user, origin);
  }

  // Self-heal failed/unprovisioned wallets immediately on the next interaction
  // instead of waiting up to 30 minutes for the retry-wallets cron.
  if (user.wallet_status === "failed" || user.wallet_status === "none") {
    return {
      reply: [
        `Setting up your Stellar Mainnet wallet now, ${name} — give me a few seconds.`,
        "",
        "I'll send your wallet address and 4-digit PIN link as soon as it's active.",
      ].join("\n"),
      sideEffect: { kind: "provision_wallet", userId: user.id },
    };
  }

  // Protocol 30 CAP-0084 `/muxed` command: returns deterministic `W...`
  // zero-reserve deposit address alongside the user's classic `G...` address.
  const normalizedMuxed = stripCommandPrefix(trimmed).toLowerCase();
  if (
    normalizedMuxed === "muxed" ||
    normalizedMuxed === "muxed address" ||
    normalizedMuxed === "muxed deposit"
  ) {
    const routerContractId =
      getDepositRouterContractId() ?? getDepositRouterContractId("TESTNET");
    if (!routerContractId) {
      return {
        reply: `Protocol 30 muxed deposits aren't configured on this network yet, ${name}.`,
      };
    }
    const identifier = user.whatsapp_number.startsWith("tg:")
      ? user.whatsapp_number
      : `tg:${user.whatsapp_number}`;
    const deposit = buildUserMuxedDeposit(identifier, routerContractId);
    const lines = [
      `*Protocol 30 Zero-Reserve Deposit Address (${name})*`,
      "",
      `Muxed address (\`W...\`):`,
      `\`${deposit.muxedAddress}\``,
      "",
      "Send USDC here from any Stellar wallet — no XLM base reserve or trustline is required before your first deposit.",
    ];
    if (user.wallet_address) {
      lines.push("", `Classic Stellar address (\`G...\`):`, `\`${user.wallet_address}\``);
    }
    return {
      reply: lines.join("\n"),
      followUp: deposit.muxedAddress,
    };
  }

  // `/holds` command: list active 24h timelocked holds with 1-tap Cancel buttons.
  const normalizedHolds = stripCommandPrefix(trimmed).toLowerCase();
  if (normalizedHolds === "holds" || normalizedHolds === "active holds") {
    const holds = await listHoldingForUser(user.id);
    if (holds.length === 0) {
      return {
        reply: `You have no active 24h held transfers right now, ${name}.`,
      };
    }

    const lines = [`*Active 24h Timelocked Holds (${holds.length})*`, ""];
    const choices = holds.slice(0, 3).map((h, idx) => {
      const recipientLabel =
        h.payload.recipientName ||
        h.payload.recipientWhatsappNumber ||
        `${h.payload.recipientAddress.slice(0, 6)}…${h.payload.recipientAddress.slice(-4)}`;
      const remaining = formatHoldCountdown(h.release_at);
      lines.push(
        `${idx + 1}. *${h.payload.amount} USDC* → ${recipientLabel} (unlocks in ${remaining})`,
      );
      return {
        id: `cancel_hold:${h.id}`,
        title: `Cancel hold ${h.id.slice(0, 8)}`,
      };
    });
    lines.push("", "Tap a button below or reply `cancel hold <id>` to cancel and keep your funds.");

    return {
      reply: lines.join("\n"),
      choices,
    };
  }

  if (normalizedHolds.startsWith("cancel hold ")) {
    const targetPrefix = normalizedHolds.slice("cancel hold ".length).trim();
    const holds = await listHoldingForUser(user.id);
    const match = holds.find(
      (h) => h.id === targetPrefix || h.id.startsWith(targetPrefix),
    );
    if (!match) {
      return {
        reply: `I couldn't find an active hold matching \`${targetPrefix}\`, ${name}.`,
      };
    }
    const cancelled = await cancelHeldSend({ id: match.id, cancelledBy: "user" });
    return {
      reply: cancelled
        ? `Cancelled your held transfer of *${match.payload.amount} USDC*. Your funds remain safely in your wallet.`
        : `That hold is already releasing or was already cancelled.`,
    };
  }

  // CAP-71 `/delegate` and `/revoke-delegate` commands: always require
  // out-of-band `/confirm/[token]` Passkey/PIN verification.
  const lowerTrimmed = trimmed.toLowerCase();
  if (lowerTrimmed === "/delegate" || lowerTrimmed.startsWith("/delegate ")) {
    const rawArgs = trimmed.slice("/delegate".length).trim();
    const parsed = parseDelegateArgs(rawArgs);
    if ("error" in parsed) {
      return {
        reply: [
          `*CAP-71 Delegated Agent Authorization*`,
          "",
          parsed.error,
          "",
          "For your safety, delegate authorizations always require out-of-band Passkey or PIN confirmation.",
        ].join("\n"),
      };
    }
    const token = await createResetToken(user.id, "pin_reset", origin);
    const baseUrl = (process.env.APP_BASE_URL || "https://s-tella-r.vercel.app").replace(/\/$/, "");
    const confirmUrl = `${baseUrl}/confirm/${token.id}`;
    return {
      reply: [
        `*Confirm CAP-71 Delegate Authorization*`,
        "",
        `Delegate: \`${parsed.delegateAddress}\``,
        `Single-tx cap: *${parsed.maxSingleUsdc} USDC*`,
        `24h daily cap: *${parsed.dailyLimitUsdc} USDC*`,
        `Expiry: *${parsed.expiryHours === 0 ? "No expiry" : `${parsed.expiryHours}h`}*`,
        "",
        `Confirm with Passkey or PIN here (never authorized from chat text alone):`,
        confirmUrl,
      ].join("\n"),
    };
  }

  if (
    lowerTrimmed === "/revoke-delegate" ||
    lowerTrimmed.startsWith("/revoke-delegate ")
  ) {
    const rawArgs = trimmed.slice("/revoke-delegate".length).trim();
    const parsed = parseRevokeDelegateArgs(rawArgs);
    if ("error" in parsed) {
      return { reply: parsed.error };
    }
    const token = await createResetToken(user.id, "pin_reset", origin);
    const baseUrl = (process.env.APP_BASE_URL || "https://s-tella-r.vercel.app").replace(/\/$/, "");
    const confirmUrl = `${baseUrl}/confirm/${token.id}`;
    return {
      reply: [
        `*Confirm Delegate Revocation*`,
        "",
        `Delegate: \`${parsed.delegateAddress}\``,
        "",
        `Confirm with Passkey or PIN to revoke immediately:`,
        confirmUrl,
      ].join("\n"),
    };
  }

  // `/receive` command: returns copyable Stellar USDC address alongside QR card URL.
  if (stripCommandPrefix(trimmed).toLowerCase() === "receive") {
    if (!user.wallet_address) {
      return { reply: pickReply(REPLIES.walletNotReady, { name }) };
    }
    const baseUrl = (process.env.APP_BASE_URL || "https://s-tella-r.vercel.app").replace(/\/$/, "");
    const qrImageUrl = `${baseUrl}/api/notifications/receive-qr?address=${encodeURIComponent(user.wallet_address)}`;
    return {
      reply: [
        `*Receive Stellar USDC (${name})*`,
        "",
        `\`${user.wallet_address}\``,
        "",
        `Scannable QR card: ${qrImageUrl}`,
      ].join("\n"),
      followUp: user.wallet_address,
    };
  }

  // `/export-summary [json]` command: strictly scoped 30-day CSV/JSON activity statement.
  const lowerExport = trimmed.toLowerCase();
  if (
    lowerExport === "/export-summary" ||
    lowerExport === "/export-summary csv" ||
    lowerExport === "/export-summary json"
  ) {
    const asJson = lowerExport.endsWith("json");
    const rows = await listTransactionsLast30Days(user.id);
    if (rows.length === 0) {
      return {
        reply: `You have no Stellar USDC activity in the last 30 days to export, ${name}.`,
      };
    }

    const content = asJson ? formatActivityJson(rows) : formatActivityCsv(rows);
    const filename = `tella-statement-30d.${asJson ? "json" : "csv"}`;
    const mimeType = asJson ? "application/json" : "text/csv";

    if (origin === "telegram" && user.whatsapp_number.startsWith("tg:")) {
      const chatId = user.whatsapp_number.slice(3);
      try {
        await sendTelegramDocument({
          to: chatId,
          filename,
          content,
          mimeType,
          caption: `Your 30-day Stellar USDC activity statement (${rows.length} entries).`,
        });
        return {
          reply: `Sent your 30-day ${asJson ? "JSON" : "CSV"} activity statement (${rows.length} entries).`,
        };
      } catch (err) {
        console.warn("[agent] sendTelegramDocument failed", { err });
      }
    }

    return {
      reply: `Your 30-day activity statement has *${rows.length}* entries. Run \`/export-summary\` from Telegram to receive the downloadable \`${filename}\` file.`,
    };
  }

  // Cross-channel linking (`link whatsapp` / `link telegram`) via single-use 5-minute token.
  const lowerLink = stripCommandPrefix(trimmed).toLowerCase();
  if (lowerLink === "link whatsapp" || lowerLink === "link telegram") {
    const isWhatsApp = lowerLink === "link whatsapp";
    const kind = isWhatsApp ? "link_whatsapp" : "link_telegram";
    const token = await createResetToken(user.id, kind, origin, 5);
    const baseUrl = (process.env.APP_BASE_URL || "https://s-tella-r.vercel.app").replace(/\/$/, "");
    const linkUrl = `${baseUrl}/security/${token.id}`;
    return {
      reply: [
        `*Link ${isWhatsApp ? "WhatsApp" : "Telegram"} to your Tella wallet*`,
        "",
        "Open this single-use link within 5 minutes and verify with your Passkey or PIN:",
        linkUrl,
      ].join("\n"),
    };
  }

  // `/limits` command: show single-send ceiling, hold threshold, and remaining 24h allowance.
  if (stripCommandPrefix(trimmed).toLowerCase() === "limits") {
    const summary = await formatUserLimitsSummary(user.id, name);
    return { reply: summary };
  }
  // Tier 0. Taps on our own buttons and the handful of unambiguous typed
  // commands never leave this server: no latency, no cost, and no dependency
  // on a service that may be the thing that is broken. Returns null whenever
  // it is not certain, which is always safe — it just means a smarter tier
  // gets the message. See lib/agent/fast-path.ts.
  let decoded = fastPathDecode(trimmed);

  if (!decoded) {
    try {
      decoded = await decode(text, { userId: user.id });
    } catch (err) {
      console.error("[agent] decode failed", { userId: user.id, err });

      // An outage and a genuinely unparseable message used to produce the
      // identical reply, which meant a user got told "I didn't understand"
      // while the truth was that we never even asked. Those are different
      // problems and the user can act on the difference: one is worth
      // rephrasing, the other is worth waiting a minute.
      if (err instanceof SendamUnavailableError) {
        return {
          reply: [
            `I'm having trouble understanding messages right now, ${name} — that's on my side, not yours.`,
            "",
            "Try again in a minute. Balance, address and history still work, and you can always reply *freeze* if something's wrong.",
          ].join("\n"),
          choices: QUICK_CHOICES,
        };
      }

      return { reply: pickReply(REPLIES.unknown, { name }), choices: QUICK_CHOICES };
    }
  }

  // Confidence is finally consulted. Until now it was decoded, typed and
  // ignored, so a SEND parsed at 0.4 minted a confirm link exactly as
  // readily as one parsed at 0.99. Tier 0 returns 1 by construction, so this
  // only ever constrains the tier that guesses.
  const verdict = checkConfidence(decoded);
  if (!verdict.ok) {
    if (verdict.reason === "confirm_send") {
      // Readable but not certain. Reading it back is far more useful than
      // "I didn't understand", and no confirm link exists until they agree.
      return {
        reply: [
          `Did you mean *send ${verdict.amount} USDC to ${verdict.recipient}*?`,
          "",
          "Send that again if so, and I'll set it up.",
        ].join("\n"),
      };
    }
    return { reply: pickReply(REPLIES.unknown, { name }), choices: QUICK_CHOICES };
  }

  // A structured send carries real parameters (amount + recipient), so it
  // always wins over the general intent switch below.
  const sendIntent: ParsedSendIntent | null = mapDecodedSend(decoded);
  if (sendIntent) return startSendFlow({ user, intent: sendIntent, origin });

  switch (decoded.intent) {
    case "BALANCE":
      return { ...(await getBalanceReply(user)), choices: QUICK_CHOICES };
    case "ADDRESS":
      return { ...addressReply(user), choices: QUICK_CHOICES };
    case "HISTORY":
      return { reply: await getHistoryReply(user), choices: QUICK_CHOICES };
    case "SEND":
      // Reached when mapDecodedSend refused, which it does unless BOTH an
      // amount and a recipient were read. That covers a tapped Send button and
      // /send (nothing to read) as well as "send 5" or "send money to chidi"
      // (half read). Whatever was understood seeds the flow.
      return startGuidedSend(user, origin, {
        amount: decoded.amount,
        recipient: decoded.recipient,
      });
    case "GREETING":
      // sendam-ai reads the tone of the user's own greeting and composes a
      // matching reply; fall back to our fixed template on older deploys
      // that don't send one yet.
      return {
        reply:
          sanitizeModelReply(decoded.reply) ?? pickReply(REPLIES.greeting, { name }),
        choices: QUICK_CHOICES,
      };
    case "HELP":
      // Fuller menu with descriptions.
      return {
        reply: pickReply(isMainnet() ? REPLIES.helpMainnet : REPLIES.help, { name }),
        choices: MENU_CHOICES,
      };
    case "ABOUT":
      return { reply: pickReply(REPLIES.about, { name }), choices: QUICK_CHOICES };
    case "HOW_IT_WORKS":
      return { reply: pickReply(REPLIES.howItWorks, { name }), choices: QUICK_CHOICES };
    case "FEES":
      return { reply: pickReply(REPLIES.fees, { name }), choices: QUICK_CHOICES };
    case "SECURITY":
      return { reply: pickReply(REPLIES.security, { name }), choices: QUICK_CHOICES };
    case "FAUCET":
      return handleFaucetIntent({ user });
    case "THANKS":
      return { reply: pickReply(REPLIES.thanks, { name }), choices: QUICK_CHOICES };
    case "GOODBYE":
      // No menu on a sign-off — let the conversation rest.
      return { reply: pickReply(REPLIES.goodbye, { name }) };
    case "AFFIRM":
      return { reply: pickReply(REPLIES.affirm, { name }), choices: QUICK_CHOICES };
    case "CANCEL":
      return cancelMostRecent(user);
    // No tella equivalent — wallets auto-provision on onboarding, and
    // there's no "list beneficiaries" feature yet.
    case "CREATE_WALLET":
    case "LIST_CONTACTS":
    case "UNKNOWN":
    default:
      // Help them recover with the quick menu.
      return { reply: pickReply(REPLIES.unknown, { name }), choices: QUICK_CHOICES };
  }
}

/**
 * Issue a recovery link.
 *
 * Possession of the account this arrived on is the authenticating factor —
 * the
 * same basis the confirm links already run on. What keeps that acceptable
 * is that the link is single-use, expires in ten minutes, and issuing one
 * is rate-limited: without the limit, anyone who could reach the bot could
 * flood the user's chat with reset links until one got tapped by mistake.
 *
 * Deliberately does NOT say whether the account currently has a PIN or a
 * passkey. That is a fact about someone's security setup and the reply goes
 * to whoever holds the phone.
 */
async function startPinReset(
  user: tellaUser,
  origin: MessageProvider,
): Promise<HandlerResult> {
  const name = firstName(user);

  const attempt = await recordAuthAttempt(user.id, "pin_reset");
  if (!attempt.allowed) {
    return {
      reply: [
        `You've asked for a few of these already, ${name}.`,
        "",
        `Try again in ${formatRetryAfter(attempt.retryAfterSeconds)} — the last link I sent may still be valid.`,
      ].join("\n"),
    };
  }

  let url: string;
  try {
    const token = await createResetToken(user.id, "pin_reset", origin);
    url = buildResetUrl(token.id);
  } catch (err) {
    console.error("[security] reset token creation failed", {
      userId: user.id,
      err,
    });
    return {
      reply: "I couldn't start that just now. Try again in a moment.",
    };
  }

  console.log("[security] reset link issued", { userId: user.id, firstTime: !user.pin_hash });

  if (!user.pin_hash) {
    return {
      reply: [
        `Set your secret 4-digit PIN, ${name} 🔐`,
        "",
        "Tap below to choose the 4-digit PIN you'll use to approve every USDC transaction. Never type your PIN in chat.",
        "",
        `This link works once and expires in ${RESET_TTL_MINUTES} minutes.`,
      ].join("\n"),
      link: { label: "Set 4-digit PIN", url },
    };
  }

  return {
    reply: [
      `No problem, ${name} — here's a link to set a new PIN 🔐`,
      "",
      url,
      "",
      `It works once and expires in ${RESET_TTL_MINUTES} minutes.`,
      "",
      "If you didn't ask for this, ignore it — nothing changes until someone opens that link and sets a new PIN.",
    ].join("\n"),
  };
}

async function cancelMostRecentPendingSend(user: tellaUser): Promise<HandlerResult> {
  const name = firstName(user);
  const pendingSends = await listActivePendingSends(user.id);

  if (pendingSends.length === 0) {
    return { reply: pickReply(REPLIES.cancelNothing, { name }), choices: QUICK_CHOICES };
  }

  const latest = pendingSends[0];
  await deletePendingSend(latest.id);

  const p = latest.payload;
  const recipientLabel = p.recipientName ?? p.recipientAddress;
  const remaining = pendingSends.length - 1;
  const remainingNote =
    remaining > 0
      ? ` You still have ${remaining} other pending send${remaining > 1 ? "s" : ""} — reply *no* or *cancel* again to drop the next one.`
      : "";

  return {
    reply: `Cancelled your pending send of ${p.amount} USDC to ${recipientLabel}.${remainingNote}`,
    choices: QUICK_CHOICES,
  };
}

// Reads deliberately ignore the freeze. A frozen user still needs their
// receiving address and their balance, and needs them most right after
// freezing, while working out what happened. See lib/users/wallet-gate.ts.
function addressReply(user: tellaUser): Pick<HandlerResult, "reply" | "followUp"> {
  const name = firstName(user);
  if (gateWalletReady(user).ok && user.wallet_address) {
    return {
      reply: pickReply(REPLIES.address, { name, address: user.wallet_address }),
      followUp: user.wallet_address,
    };
  }
  if (user.wallet_status === "pending") {
    return { reply: pickReply(REPLIES.walletPending, { name }) };
  }
  return { reply: pickReply(REPLIES.walletNotReady, { name }) };
}

/**
 * "I don't know that name" — and the saved list again, so the correction is a
 * tap rather than a second guess.
 *
 * The pending row is deliberately left in place: the user is still answering
 * "who are you sending to?", and dropping the flow here would make a typo cost
 * them the whole send.
 */
async function unknownRecipientReply(
  user: tellaUser,
  label: string,
): Promise<HandlerResult> {
  let saved: Awaited<ReturnType<typeof listBeneficiaries>> = [];
  try {
    saved = await listBeneficiaries(user.id);
  } catch (err) {
    console.error("[send-flow] beneficiary lookup failed", { userId: user.id, err });
  }

  const choices = beneficiaryChoices(saved);
  return {
    reply: [
      `I don't have anyone saved as "${label}".`,
      "",
      choices.length > 0
        ? "Tap one of these, or send a phone number or 0x address instead."
        : "Send me a phone number with the country code, or a 0x wallet address.",
    ].join("\n"),
    ...(choices.length > 0 ? { choices } : {}),
  };
}

/**
 * Drive the guided send one answer at a time.
 *
 * ONE function for every entry into the flow — the Send button, /send, "send
 * usdc", a decoder SEND with half its slots, and each reply inside the flow —
 * because the decision is the same every time and it is a decision about where
 * money goes. Two copies of "do I have enough to proceed" is how one of them
 * ends up proceeding on less.
 *
 * The rule: hold what is known, ask for exactly what is missing, and only hand
 * off to startSendFlow when both fields are in hand. startSendFlow stays the
 * single path from an intent to a confirm link; nothing here mints one.
 */
async function advanceSendFlow({
  user,
  origin,
  amount,
  recipient,
  pendingId,
}: {
  user: tellaUser;
  origin: MessageProvider;
  /** Whatever is known so far. Either may be null; both may be null. */
  amount: string | null;
  recipient: string | null;
  /** The flow row to clear once both fields are in hand. */
  pendingId?: string;
}): Promise<HandlerResult> {
  const gate = gateSpend(user);
  if (!gate.ok) {
    if (pendingId) await deletePending(pendingId);
    return { reply: walletGateRemediation(gate.reason, firstName(user)) };
  }

  // A seeded amount comes from the decoder and is only as good as the decoder.
  // Re-parsed with the same anchored pattern a typed answer gets, so an
  // unusable one is treated as absent and asked for rather than carried.
  const known = amount ? parseSendAmount(amount) : null;

  const remember = async (
    step: "recipient" | "amount",
    payload: { amount?: string; recipient?: string },
  ) => {
    await createPending({
      userId: user.id,
      kind: "send",
      payload: { action: "send", step, ...payload },
      ttlMinutes: 10,
    });
  };

  if (recipient) {
    // Checked here as well as in startSendFlow, and for the reason
    // checkSendLimits is: this one is advisory and exists so the message is
    // useful. Catching a mistyped number NOW costs one message; catching it
    // after the amount question costs two and makes the user retype both.
    const classified = classifyRecipient(recipient);

    if (classified.kind === "telegram_username") {
      const handle = `@${classified.username}`;
      const matched = await findUserByTelegramUsername(classified.username);
      if (!matched) {
        await remember("recipient", known ? { amount: known } : {});
        return {
          reply: [
            `No Tella wallet is linked to ${handle} yet 👀`,
            "",
            "Ask them to start @TellaStellarBot first, or tap *By wallet address* to paste their Stellar G... address directly.",
          ].join("\n"),
          choices:
            origin === "telegram"
              ? TELEGRAM_SEND_METHOD_CHOICES
              : WHATSAPP_SEND_METHOD_CHOICES,
        };
      }
      if (matched.id === user.id) {
        await remember("recipient", known ? { amount: known } : {});
        return {
          reply: "That's your own Telegram username — pick someone else to send to.",
          choices:
            origin === "telegram"
              ? TELEGRAM_SEND_METHOD_CHOICES
              : WHATSAPP_SEND_METHOD_CHOICES,
        };
      }
      if (!gateWalletReady(matched).ok || !matched.wallet_address) {
        await remember("recipient", known ? { amount: known } : {});
        return {
          reply: `${matched.profile_name ?? handle} hasn't finished activating their wallet yet. Try again in a moment.`,
        };
      }
    }

    if (classified.kind === "invalid_phone") {
      await remember("recipient", known ? { amount: known } : {});
      return {
        reply: [
          `"${classified.typed}" doesn't look like a complete phone number.`,
          "",
          "Include the country code, like +234 801 234 5678 — or send a Stellar wallet address starting with G, a Telegram @username, or a name you've saved.",
        ].join("\n"),
      };
    }

    if (classified.kind === "label") {
      const saved = await findBeneficiaryByLabel(user.id, classified.label);
      if (!saved) {
        await remember("recipient", known ? { amount: known } : {});
        return unknownRecipientReply(user, classified.label);
      }
    }

    if (known) {
      // Both fields. The flow is over; the row goes before startSendFlow so a
      // failure there leaves the user free to start again rather than trapped
      // answering a question that has already been answered.
      if (pendingId) await deletePending(pendingId);
      return startSendFlow({
        user,
        intent: { amount: known, token: "USDC", recipient: classified },
        origin,
      });
    }

    await remember("amount", { recipient });
    return { reply: amountPrompt(recipient) };
  }

  // No recipient yet. Offer the saved names either way — best-effort, since a
  // lookup failing is a reason to ask for a number instead of a reason to
  // refuse to start a send.
  let saved: Awaited<ReturnType<typeof listBeneficiaries>> = [];
  try {
    saved = await listBeneficiaries(user.id);
  } catch (err) {
    console.error("[send-flow] beneficiary lookup failed", { userId: user.id, err });
  }

  try {
    await remember("recipient", known ? { amount: known } : {});
  } catch (err) {
    // Without the row the next message has nothing to answer, so the question
    // would go unheard. Say what still works rather than ask it anyway.
    console.error("[send-flow] could not start", { userId: user.id, err });
    return {
      reply: pickReply(REPLIES.sendHelp, { name: firstName(user) }),
      choices: QUICK_CHOICES,
    };
  }

  const methodChoices =
    origin === "telegram"
      ? TELEGRAM_SEND_METHOD_CHOICES
      : WHATSAPP_SEND_METHOD_CHOICES;
  const savedChoices = beneficiaryChoices(saved);
  const choices = [...methodChoices, ...savedChoices];
  return {
    reply: known
      ? recipientPromptWithAmount(known, savedChoices.length > 0, origin)
      : recipientPrompt(savedChoices.length > 0, origin),
    choices,
  };
}

/**
 * The SEND intent, with whatever the decoder managed to extract.
 *
 * Reached for a tapped Send button and /send (no slots at all), and for a
 * partially-read instruction like "send 5" or "send money to chidi" — which
 * mapDecodedSend refuses, correctly, because it only produces a complete
 * intent. Seeding the flow with the half that was understood is the difference
 * between "how much to Chidi?" and starting over.
 */
async function startGuidedSend(
  user: tellaUser,
  origin: MessageProvider,
  seed: { amount: string | null; recipient: string | null } = {
    amount: null,
    recipient: null,
  },
): Promise<HandlerResult> {
  return advanceSendFlow({
    user,
    origin,
    amount: seed.amount,
    recipient: seed.recipient?.trim() || null,
  });
}

/**
 * One answer inside the guided send.
 *
 * Two escape hatches, both matched before anything else:
 *
 *   - a negation or a cancel abandons the flow. Nothing has been created yet,
 *     so this genuinely costs nothing and the reply says so.
 *   - a closed-set command means the user has stopped answering and started
 *     asking for something else, so the flow gets out of the way rather than
 *     repeating its question until the row expires.
 *
 * Everything else is read for slots. A reply is not required to answer only
 * the question that was asked: "5 to chidi" at the who step finishes the send,
 * and "5" at the who step is remembered while we ask again who.
 */
async function handleSendFlowResponse({
  user,
  pending,
  text,
  origin,
}: {
  user: tellaUser;
  pending: PendingAction;
  text: string;
  origin: MessageProvider;
}): Promise<HandlerResult> {
  const trimmed = text.trim();

  if (!isSendFlowPayload(pending.payload)) {
    console.error("[send-flow] malformed payload", { id: pending.id });
    await deletePending(pending.id);
    return {
      reply: pickReply(REPLIES.unknown, { name: firstName(user) }),
      choices: QUICK_CHOICES,
    };
  }

  if (isNegation(trimmed) || isDeclination(trimmed)) {
    await deletePending(pending.id);
    return { reply: ABANDONED_REPLY, choices: QUICK_CHOICES };
  }

  const carried = pending.payload;

  // A saved name always wins over any splitting. "Landlord 2" is a
  // beneficiary, not a landlord and two dollars — and only the address book
  // knows that, which is why parseSendReply cannot decide it alone.
  let savedWhole = null;
  try {
    savedWhole = trimmed ? await findBeneficiaryByLabel(user.id, trimmed) : null;
  } catch (err) {
    console.error("[send-flow] beneficiary lookup failed", { userId: user.id, err });
  }

  // A closed-set command means the user has stopped answering and started
  // asking for something else, so the flow gets out of the way rather than
  // repeating its question until the row expires.
  //
  // It has to be checked HERE, before the reply is read for slots. Every
  // single word parses as a recipient — that is what the question asked for —
  // so a check placed after parsing would only ever fire on an empty message,
  // and "balance" would come back as "I don't have anyone saved as balance".
  //
  // Two conditions on it. Skipped when the reply IS a saved name, so someone
  // whose landlord is saved as "Balance" gets their landlord. And skipped for
  // SEND, because a whole instruction typed mid-flow — "send 5 to chidi" — is
  // an answer rather than an escape, and advanceSendFlow below handles it.
  if (!savedWhole) {
    const fast = fastPathDecode(trimmed);

    if (fast && fast.intent !== "SEND") {
      await deletePending(pending.id);
      const next = await handleOnboardedUser({ user, text: trimmed, origin });
      return { ...next, reply: `Dropping that send for now.\n\n${next.reply}` };
    }

    // Send tapped again, or /send typed again, while already in the flow. It
    // carries no slots, so reading it for them would take the button's own
    // label as a recipient and answer "I don't have anyone saved as Send".
    // Re-ask instead, keeping whatever has already been given.
    if (fast && fast.intent === "SEND" && !fast.amount && !fast.recipient) {
      return advanceSendFlow({
        user,
        origin,
        amount: carried.amount ?? null,
        recipient: carried.recipient ?? null,
        pendingId: pending.id,
      });
    }
  }

  // Handle separated send-method buttons ("By @username", "By phone number",
  // "By wallet address") without treating the button label as a recipient.
  const lowerMethod = trimmed.toLowerCase();
  if (lowerMethod === "by @username") {
    return {
      reply: [
        "Type their Telegram *@username* (for example `@amara`).",
        "",
        "I'll verify right away if a Tella wallet is linked to that username.",
      ].join("\n"),
    };
  }
  if (lowerMethod === "by phone number") {
    return {
      reply: [
        "Type their WhatsApp phone number with country code (for example `+234 801 234 5678`).",
        "",
        "I'll verify right away if a Tella wallet is linked to that number.",
      ].join("\n"),
    };
  }
  if (lowerMethod === "by wallet address") {
    return {
      reply: [
        "Paste their Stellar wallet address (starting with *G...*).",
        "",
        "I'll recognize the wallet automatically.",
      ].join("\n"),
    };
  }

  const slots = savedWhole
    ? { amount: null, recipient: trimmed }
    : parseSendReply(trimmed);

  // Nothing usable at all — an empty or whitespace reply. Ask again for
  // whichever field is still missing.
  if (!slots.amount && !slots.recipient) {
    return {
      reply: carried.recipient
        ? amountRetryPrompt(carried.recipient)
        : recipientPrompt(false, origin),
    };
  }

  // At the amount step a bare name is a correction, not an amount — so the
  // reply's own recipient wins over the one already held.
  return advanceSendFlow({
    user,
    origin,
    amount: slots.amount ?? carried.amount ?? null,
    recipient: slots.recipient ?? carried.recipient ?? null,
    pendingId: pending.id,
  });
}

async function startSendFlow({
  user,
  intent,
  origin,
}: {
  user: tellaUser;
  intent: ParsedSendIntent | null;
  origin: MessageProvider;
}): Promise<HandlerResult> {
  if (!intent)
    return {
      reply:
        'I couldn\'t understand that send instruction. Try "send 5 usdc to +234..." or "send 5 usdc to Chidi".',
    };

  const gate = gateSpend(user);
  if (!gate.ok) {
    return { reply: walletGateRemediation(gate.reason, firstName(user)) };
  }

  let recipientAddress: string;
  let recipientName: string | null = null;
  let recipientUserId: string | null = null;
  let recipientWhatsappNumber: string | null = null;

  if (intent.recipient.kind === "invalid_phone") {
    // Reported as a malformed NUMBER, not as a missing beneficiary. The old
    // behaviour sent someone who mistyped a digit off to check their saved
    // contacts, which is the wrong place to look.
    return {
      reply: [
        `"${intent.recipient.typed}" doesn't look like a complete phone number.`,
        "",
        "Include the country code, like +234 801 234 5678. Or send to a wallet address, or a name you've saved.",
      ].join("\n"),
    };
  }

  if (intent.recipient.kind === "address") {
    if (
      user.wallet_address &&
      intent.recipient.address.toLowerCase() === user.wallet_address.toLowerCase()
    ) {
      return { reply: "That's your own address — can't send to yourself." };
    }
    recipientAddress = intent.recipient.address;
  } else if (intent.recipient.kind === "telegram_username") {
    const handle = `@${intent.recipient.username}`;
    const recipient = await findUserByTelegramUsername(intent.recipient.username);

    if (!recipient) {
      return {
        reply: [
          `${handle} isn't on tella yet 👀`,
          "",
          "Ask them to start @TellaStellarBot first, or send directly to their Stellar wallet address:",
          '• "send 5 usdc to G..."',
        ].join("\n"),
      };
    }

    if (recipient.id === user.id) {
      return { reply: "That's your own Telegram username — can't send to yourself." };
    }

    if (!gateWalletReady(recipient).ok || !recipient.wallet_address) {
      return {
        reply: `${recipient.profile_name ?? handle} hasn't finished setting up their wallet yet. Try again in a moment.`,
      };
    }

    recipientAddress = recipient.wallet_address;
    recipientName = recipient.profile_name ?? handle;
    recipientUserId = recipient.id;
  } else if (intent.recipient.kind === "phone") {
    const recipient = await findUserByWhatsApp(intent.recipient.whatsappNumber);

    if (!recipient) {
      return {
        reply: [
          "That number isn't on tella yet 👀",
          "",
          "I can only send to tella users by phone number for now. If you have their wallet address, you can send to that directly:",
          '• "send 5 usdc to G..."',
        ].join("\n"),
      };
    }

    if (recipient.id === user.id) {
      return { reply: "That's your own number — can't send to yourself." };
    }

    // gateWalletReady, not gateSpend: this is the RECIPIENT's row. Freezing
    // is about outbound only, so a frozen user can still be paid, and
    // refusing here would leak their security state to the sender.
    if (!gateWalletReady(recipient).ok || !recipient.wallet_address) {
      return {
        reply: `${recipient.profile_name ?? "That user"} hasn't finished setting up their wallet yet. Try again in a moment.`,
      };
    }

    recipientAddress = recipient.wallet_address;
    recipientName = recipient.profile_name;
    recipientUserId = recipient.id;
    recipientWhatsappNumber = intent.recipient.whatsappNumber;
  } else {
    const beneficiary = await findBeneficiaryByLabel(user.id, intent.recipient.label);

    if (!beneficiary) {
      return {
        reply: [
          `I don't have a beneficiary called "${intent.recipient.label}" saved yet.`,
          "",
          "Send to their phone number or wallet address first, and I'll offer to save them for next time.",
        ].join("\n"),
      };
    }

    recipientAddress = beneficiary.recipient_address;
    recipientName = beneficiary.label;
    recipientUserId = beneficiary.recipient_user_id;
    recipientWhatsappNumber = beneficiary.recipient_whatsapp_number;
  }

  // Checked here so an unaffordable or over-cap send is refused with a
  // useful message BEFORE a confirm link is minted — being told "insufficient
  // balance" after tapping through a biometric prompt is a worse experience
  // than being told now. executePendingSend re-checks authoritatively.
  const limits = await checkSendLimits({ user, amount: intent.amount });
  if (!limits.ok) {
    return { reply: formatLimitFailure(limits.failure), choices: QUICK_CHOICES };
  }

  const rate = await getUsdToNgnRate();
  const amountNgn = usdToNgn(parseFloat(intent.amount), rate);

  const pending = await createPendingSend({
    userId: user.id,
    payload: {
      amount: intent.amount,
      amountNgn: amountNgn.toFixed(2),
      token: intent.token,
      recipientUserId,
      recipientName,
      recipientAddress,
      recipientWhatsappNumber,
      origin,
    },
  });

  return confirmResult(pending);
}

/**
 * Lift a freeze, from the channel the user is already on.
 *
 * This was missing, and its absence locked a real user out: the freeze
 * confirmation told them to reply "unfreeze" and nothing was listening. The
 * only path that existed went through Google, which they had never linked.
 *
 * WHY THIS IS SAFE OVER WHATSAPP, given the freeze exists to survive someone
 * holding the phone.
 *
 * It does not unfreeze anything on its own. It mints a single-use link to a
 * page that demands a PIN or passkey — the same bar the send path already
 * uses. An attacker who can satisfy it can already spend, so requiring it
 * here adds no new exposure.
 *
 * The factor must PREDATE the freeze, which is the part that does the work. A
 * frozen user may still reset their PIN (deliberately, to avoid a deadlock),
 * so without that rule an attacker could reset the PIN and use the one they
 * just chose to undo the freeze. Both steps are individually allowed; only
 * the timestamps separate them. See migrations/0019_pin_set_at.sql.
 */
async function handleUnfreezeRequest(
  user: tellaUser,
  origin: MessageProvider,
): Promise<HandlerResult> {
  const name = firstName(user);

  if (!isFrozen(user)) {
    return {
      reply: `Your account isn't frozen, ${name} — nothing to lift.`,
      choices: QUICK_CHOICES,
    };
  }

  const factors = await factorsPredating(user, user.frozen_at!);

  if (!factors.any) {
    // Honest rather than encouraging. There is nothing they can prove from
    // here, and pretending otherwise wastes the time of someone who may be
    // in the middle of a bad day.
    return {
      reply: [
        `I can't safely unfreeze this account from here, ${name}.`,
        "",
        "Lifting a freeze needs a PIN or Face ID that was set up before it happened, and this account doesn't have one.",
        "",
        "Reply *help* and a human will sort it out with you.",
      ].join("\n"),
    };
  }

  const token = await createResetToken(user.id, "unfreeze", origin);

  return {
    reply: [
      `Let's get you back in, ${name}.`,
      "",
      buildUnfreezeUrl(token.id),
      "",
      factors.passkey
        ? "Tap the link and confirm with Face ID or your fingerprint."
        : "Tap the link and enter your PIN.",
      "",
      "It works once and expires in 10 minutes.",
    ].join("\n"),
  };
}

function buildUnfreezeUrl(token: string): string {
  const base = process.env.APP_BASE_URL ?? "";
  return `${base.replace(/\/$/, "")}/security/unfreeze/${token}`;
}

/**
 * The reply every spend path gives a frozen account. One wording, one place,
 * so a user who hits the wall from three directions is told the same thing
 * three times rather than three different things.
 */
function frozenReply(name: string): HandlerResult {
  return { reply: walletGateRemediation("frozen", name) };
}

/**
 * Propose a freeze, and wait for one word.
 *
 * WHY THIS IS TWO MESSAGES NOW, since the previous version froze on sight
 * and argued at length that it should.
 *
 * That argument was right about the direction of the risk: an attacker who
 * freezes an account gains nothing, and someone whose phone has just been
 * taken has seconds. What it underweighted is how loose
 * detect-freeze-request.ts has to be to catch "someone took my phone" —
 * loose enough that it also catches people merely describing a problem.
 * Every one of those costs an unfreeze, which needs a factor predating the
 * freeze, which is exactly what most accounts here do not have. So the
 * accidental freeze was not a mild inconvenience; it was a lockout.
 *
 * The price is real and is not hedged: a freeze now takes two messages, and
 * if the phone is taken between them, nothing freezes. That is why the
 * panic code (/api/panic) keeps its no-confirmation path — a pre-registered
 * secret typed on purpose IS the confirmation — and why the copy below says
 * nothing has changed yet, in those words. See migration 0021.
 */
async function startFreezeConfirmation(
  user: tellaUser,
  origin: MessageProvider,
): Promise<HandlerResult> {
  const name = firstName(user);

  if (isFrozen(user)) {
    return {
      reply: [
        `Your account is already frozen, ${name}. Nothing can leave your wallet.`,
        "",
        "Reply *unfreeze* when you want it lifted.",
      ].join("\n"),
    };
  }

  try {
    // Upserts on user_id, so this displaces an in-flight beneficiary flow.
    // That is the right priority — someone reaching for the kill switch is
    // not still thinking about what to nickname a recipient — but it does
    // mean the flow is gone rather than resumed afterwards.
    await createPending({
      userId: user.id,
      kind: "confirm",
      payload: {
        action: "freeze",
        source: PROVIDERS[origin].freezeSource,
        reason: "user requested via chat",
      },
      ttlMinutes: 10,
    });
  } catch (err) {
    // Cannot record the intent, so cannot honour an answer to it. Better to
    // say so than to prompt for a confirmation that will not resolve.
    console.error("[freeze] could not start confirmation", { userId: user.id, err });
    return {
      reply: [
        "I couldn't set that up just then, and I don't want to leave you unsure.",
        "",
        "Try again right now — reply *freeze*.",
      ].join("\n"),
    };
  }

  return {
    reply: [
      `Do you want me to freeze your account, ${name}?`,
      "",
      "Nothing will be able to leave your wallet until you lift it, and I'll cancel anything waiting to go out. You'll still be able to receive money.",
      "",
      "Reply *FREEZE* to confirm. *Nothing has changed yet.*",
    ].join("\n"),
    choices: FREEZE_CHOICES,
  };
}

/**
 * Answer a proposed action.
 *
 * Returns null when the message was not an answer at all, and the caller
 * then handles it normally. Someone who replies "balance" to a freeze prompt
 * gets their balance — being told "please answer yes or no" by a wallet
 * during what might be an emergency is the wrong instinct in both directions.
 */
async function resolvePendingConfirmation({
  user,
  pending,
  text,
}: {
  user: tellaUser;
  pending: PendingAction;
  text: string;
}): Promise<HandlerResult | null> {
  if (!isConfirmPayload(pending.payload)) {
    // Kind and payload disagree. Drop it rather than act on a shape we
    // cannot read.
    console.error("[confirm] malformed payload", { userId: user.id, id: pending.id });
    await deletePending(pending.id);
    return null;
  }

  const affirmed = isAffirmation(text);
  const declined = isDeclination(text);

  if (!affirmed && !declined) {
    await deletePending(pending.id);
    return null;
  }

  // Cleared before acting, not after. A freeze that throws must not leave a
  // row that turns the user's next message into a second freeze attempt.
  await deletePending(pending.id);

  if (declined) {
    return {
      reply: [
        "Left as it is — nothing has changed.",
        "",
        "Reply *freeze* any time if you change your mind.",
      ].join("\n"),
      choices: QUICK_CHOICES,
    };
  }

  return executeFreeze(user, pending.payload.source, pending.payload.reason);
}

/**
 * Turn outbound money off.
 *
 * Requires no factor, and that part has not changed: an attacker who freezes
 * an account has achieved nothing an attacker wants, so demanding proof here
 * would only lock out the people this exists for. See
 * migrations/0012_account_freeze.sql.
 */
async function executeFreeze(
  user: tellaUser,
  source: FreezeSource,
  reason: string,
): Promise<HandlerResult> {
  const name = firstName(user);

  let cancelled = 0;
  let cancelledHolds = 0;
  try {
    ({ cancelledSends: cancelled, cancelledHolds } = await freezeAccount({
      userId: user.id,
      source,
      reason,
    }));
  } catch (err) {
    // Say so plainly. Telling someone their money is safe when the freeze
    // did not apply is the worst outcome available here.
    console.error("[freeze] request failed", { userId: user.id, err });
    return {
      reply: [
        "I couldn't freeze your account just then, and I don't want to tell you it's safe when I'm not sure.",
        "",
        "Try again right now — reply *freeze*.",
      ].join("\n"),
    };
  }

  // The cancellation count is surfaced rather than swallowed: those were
  // real transfers the user had started, and money quietly disappearing from
  // a flow they began is not something to be terse about.
  const stopped: string[] = [];
  if (cancelled === 1) stopped.push("1 pending send");
  else if (cancelled > 1) stopped.push(`${cancelled} pending sends`);
  if (cancelledHolds === 1) stopped.push("1 queued transfer");
  else if (cancelledHolds > 1) stopped.push(`${cancelledHolds} queued transfers`);

  const cancelledNote =
    stopped.length === 0
      ? "You had nothing waiting to go out."
      : `I also stopped ${stopped.join(" and ")}.`;

  return {
    reply: [
      `🔒 Frozen. Nothing can leave your wallet, ${name}.`,
      "",
      cancelledNote,
      "",
      "You can still check your balance and receive money as normal.",
      "",
      "Reply *unfreeze* when you want it lifted.",
    ].join("\n"),
  };
}

/**
 * "cancel" means the nearest thing the user could plausibly want to stop.
 *
 * A queued 24-hour transfer comes first. It is the larger amount by
 * definition — that is why it was held — and it is the one the user cannot
 * see in the thread, so it is the one they are most likely to be reaching
 * for and the one it is worst to get wrong.
 */
async function cancelMostRecent(user: tellaUser): Promise<HandlerResult> {
  const holds = await listHoldingForUser(user.id);

  if (holds.length > 0) {
    // Soonest to fire, since that is the one with least time left to act on.
    const next = holds[0];
    const stopped = await cancelHeldSend({ id: next.id, cancelledBy: "user" });

    if (!stopped) {
      // Lost the race with the release job, which had already claimed it.
      // Saying "cancelled" here would be a lie about money.
      return {
        reply: [
          `That transfer was already on its way, so I couldn't stop it.`,
          "",
          "Reply *freeze* if something is wrong and I'll stop everything else.",
        ].join("\n"),
        choices: QUICK_CHOICES,
      };
    }

    const remaining = holds.length - 1;
    const note =
      remaining > 0
        ? ` You still have ${remaining} other queued transfer${remaining > 1 ? "s" : ""} — say "cancel" again to stop the next one.`
        : "";

    return {
      reply: `Cancelled the queued send of ${next.payload.amount} USDC to ${next.payload.recipientName ?? next.payload.recipientAddress}.${note}`,
      choices: QUICK_CHOICES,
    };
  }

  return cancelMostRecentPendingSend(user);
}

const GOOGLE_LINK_PATTERNS: RegExp[] = [
  /\b(link|connect|add|use)\b[^.!?]{0,16}\b(google|gmail|email)\b/i,
  /\b(google|gmail)\b[^.!?]{0,16}\b(link|account|backup)\b/i,
];

function isGoogleLinkRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 80) return false;
  return GOOGLE_LINK_PATTERNS.some((p) => p.test(trimmed));
}

/**
 * Mint a link that attaches a Google account to this wallet.
 *
 * Gated on an existing factor, same as the Telegram link and for the same
 * reason: this attaches a credential that can later freeze the account, and
 * five minutes of phone access should not be enough to acquire one.
 *
 * Worth being clear about what the user is getting, because "sign in with
 * Google" usually means something much larger than this does. It is a way
 * back in when the phone is gone, and an address that a SIM swap does not
 * reach. It cannot send money and it cannot unfreeze on its own.
 */
async function handleGoogleLinkRequest(
  user: tellaUser,
  origin: MessageProvider,
): Promise<HandlerResult> {
  const name = firstName(user);

  if (isFrozen(user)) {
    return { reply: "Your account is frozen, so I can't link anything new to it right now." };
  }

  if ((await factorCount(user)) === 0) {
    return {
      reply: [
        `Before I connect a Google account, ${name}, let's put a lock on this one.`,
        "",
        "Start a send and you'll be asked to set up Face ID or a PIN. Then say *link google* again.",
      ].join("\n"),
    };
  }

  const base = process.env.APP_BASE_URL;
  if (!base) {
    console.error("[google] APP_BASE_URL is not set");
    return { reply: "That isn't set up yet on my side. Try again later." };
  }

  const token = await createResetToken(user.id, "link_google", origin);

  return {
    reply: [
      "Tap this to connect your Google account:",
      "",
      `${base.replace(/\/$/, "")}/api/auth/google/start?purpose=link&token=${token.id}`,
      "",
      "It works once and expires in 10 minutes.",
      "",
      "Once connected you can freeze your wallet from any device, even without this phone — and security alerts go to that email too. It can't send money.",
    ].join("\n"),
  };
}

/**
 * "link telegram", and the handful of ways people phrase it.
 *
 * Local rather than a decoder intent for the usual reason (it should work
 * during an outage) and one specific one: sendam-ai has a closed intent set
 * that knows nothing about channels, so this would land on UNKNOWN and get a
 * shrug.
 */
const TELEGRAM_LINK_PATTERNS: RegExp[] = [
  /\b(link|connect|add|use)\b[^.!?]{0,16}\btelegram\b/i,
  /\btelegram\b[^.!?]{0,16}\b(link|account|bot)\b/i,
];

function isTelegramLinkRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 80) return false;
  return TELEGRAM_LINK_PATTERNS.some((p) => p.test(trimmed));
}

/**
 * Mint a single-use deep link that binds a Telegram chat to this account.
 *
 * Gated on an existing factor. Attaching a new way to reach a wallet is a
 * money-grade action — an attacker holding the phone for five minutes should
 * not be able to give themselves a channel that outlives their access to it.
 * A user with no factor yet is pointed at setting one up first, which is the
 * same funnel the enrollment prompt uses rather than a dead end.
 */
async function handleTelegramLinkRequest(
  user: tellaUser,
  origin: MessageProvider,
): Promise<HandlerResult> {
  const name = firstName(user);

  if (isFrozen(user)) {
    return {
      reply: "Your account is frozen, so I can't link a new channel to it right now.",
    };
  }

  if ((await factorCount(user)) === 0) {
    return {
      reply: [
        `Before I link another channel, ${name}, let's put a lock on this account.`,
        "",
        "Start a send and you'll be asked to set up Face ID or a PIN — it takes about ten seconds. Then say *link telegram* again.",
      ].join("\n"),
    };
  }

  // Normalised rather than trusted. BotFather displays the username as
  // "@cashtellaBot" and that is what gets pasted into env, but t.me links
  // take the bare name — https://t.me/@name is a dead link, and the failure
  // is a user tapping something that goes nowhere rather than an error
  // anybody sees. Also tolerates someone pasting the whole t.me URL.
  const botUsername = (process.env.TELEGRAM_BOT_USERNAME ?? "")
    .trim()
    .replace(/^https?:\/\/t\.me\//i, "")
    .replace(/^@/, "");

  if (!botUsername) {
    console.error("[telegram] TELEGRAM_BOT_USERNAME is not set");
    return { reply: "Telegram isn't set up yet on my side. Try again later." };
  }

  const token = await createResetToken(user.id, "link_telegram", origin);

  return {
    reply: [
      "Tap this to connect Telegram:",
      "",
      `https://t.me/${botUsername}?start=${token.id}`,
      "",
      "It works once and expires in 10 minutes. On Telegram you'll be able to check your balance and freeze your account — sending stays here.",
    ].join("\n"),
  };
}

async function getBalanceReply(
  user: tellaUser,
): Promise<Pick<HandlerResult, "reply" | "followUp">> {
  const name = firstName(user);

  const gate = gateWalletReady(user);
  if (!gate.ok) {
    return { reply: pickReply(REPLIES.walletNotReady, { name }) };
  }

  let balances;
  try {
    balances = await getWalletBalances(gate.address);
  } catch (err) {
    console.error("[balance] fetch failed", { userId: user.id, err });
    return { reply: pickReply(REPLIES.balanceError, { name }) };
  }

  const nonZero = balances.filter((b) => parseFloat(b.amount) > 0);
  if (nonZero.length === 0) {
    return {
      reply: pickReply(REPLIES.balanceEmpty, { name }),
      followUp: user.wallet_address ?? undefined,
    };
  }

  const lines = nonZero.map((b) => `• ${b.amount} ${b.symbol}`);
  return {
    reply: [pickReply(REPLIES.balanceIntro, { name }), "", ...lines].join("\n"),
  };
}

/**
 * Every lookup is independent and best-effort: a Horizon or database hiccup
 * marks that one line unknown instead of hiding the freeze state.
 */
async function getStatusReply(user: tellaUser): Promise<string> {
  const lookup = async <T>(label: string, read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read();
    } catch (err) {
      console.error(`[status] ${label} lookup failed`, { userId: user.id, err });
      return null;
    }
  };

  const ready = gateWalletReady(user);
  const [channels, balances, passkeyEnrolled] = await Promise.all([
    lookup("channel", () => listChannels(user.id)),
    ready.ok ? lookup("trustline", () => getWalletBalances(ready.address)) : null,
    lookup("passkey", () => userHasCredential(user.id)),
  ]);
  const telegram = channels?.find((c) => c.provider === "telegram" && c.verified_at);

  return formatAccountStatus({
    network: stellarNetwork(),
    telegramUsername: telegram?.display_name?.replace(/^@/, "") || null,
    walletStatus: user.wallet_status,
    address: user.wallet_address,
    // getWalletBalances lists USDC only when the trustline exists. A wallet
    // that is not active yet has none, by the provisioning order.
    trustline: !ready.ok ? false : balances && balances.some((b) => b.symbol === "USDC"),
    pinSet: Boolean(user.pin_hash),
    passkeyEnrolled,
    frozen: isFrozen(user),
  });
}

const DIRECTION_ICON = { sent: "↗", received: "↙" } as const;
const STATUS_ICON = { submitted: "⏳", complete: "✅" } as const;

async function getHistoryReply(user: tellaUser): Promise<string> {
  const name = firstName(user);
  const transactions = await listRecentTransactions(user.id, 10);

  if (transactions.length === 0) {
    return `You don't have any transactions yet, ${name}. Once you send or receive, they'll show up here.`;
  }

  const dateFormatter = new Intl.DateTimeFormat("en-NG", {
    timeZone: "Africa/Lagos",
    day: "2-digit",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

  const lines = transactions.map((t, i) => {
    const verb = t.direction === "sent" ? "Sent" : "Received";
    const counterparty = t.counterparty_label ?? "an external wallet";
    const preposition = t.direction === "sent" ? "to" : "from";
    const amount = `${t.amount_usdc} USDC`;
    const when = dateFormatter.format(new Date(t.created_at));
    return [
      `${i + 1}️⃣ ${DIRECTION_ICON[t.direction]} ${verb} ${amount} ${preposition} ${counterparty}`,
      `    ${when} · ${STATUS_ICON[t.status]} ${t.status === "complete" ? "Complete" : "Processing"}`,
    ].join("\n");
  });

  return [`📜 *Your last ${transactions.length} transactions*`, "", ...lines].join("\n\n");
}
