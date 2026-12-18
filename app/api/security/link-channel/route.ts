import { NextResponse } from "next/server";
import { readJson } from "@/lib/http/json";
import { loadResetContext, consumeResetToken } from "@/lib/security/reset-tokens";
import { verifyPin } from "@/lib/auth/pin";
import { recordAuthAttempt, resetAuthAttempts, formatRetryAfter } from "@/lib/auth/rate-limit";
import {
  ChannelOwnedByAnotherUserError,
  upsertChannel,
} from "@/lib/messaging/channels";
import { notifyUser } from "@/lib/messaging/notify";

export const dynamic = "force-dynamic";

/**
 * POST /api/security/link-channel
 *
 * Completes cross-channel linking (Telegram <-> WhatsApp) using a single-use
 * 5-minute token + existing PIN verification. Prevents hijacking a channel
 * already bound to another wallet, and notifies both channels upon success.
 */
export async function POST(request: Request) {
  const parsed = await readJson<{
    token?: string;
    targetProvider?: "meta" | "telegram";
    externalId?: string;
    pin?: string;
  }>(request);
  if (!parsed.ok) return parsed.response;

  const { token, targetProvider, externalId, pin } = parsed.body;
  if (!token || !targetProvider || !externalId?.trim() || !pin) {
    return NextResponse.json(
      { error: "Missing token, targetProvider, externalId, or pin." },
      { status: 400 },
    );
  }

  const kind = targetProvider === "telegram" ? "link_telegram" : "link_whatsapp";
  const ctx = await loadResetContext(token, kind);
  if (!ctx) {
    return NextResponse.json(
      { error: "This link is invalid, already used, or expired." },
      { status: 404 },
    );
  }

  const attempt = await recordAuthAttempt(ctx.user.id, "pin_verify");
  if (!attempt.allowed) {
    return NextResponse.json(
      {
        error: `Too many attempts. Try again in ${formatRetryAfter(attempt.retryAfterSeconds)}.`,
      },
      { status: 429 },
    );
  }

  const pinOk = ctx.user.pin_hash ? await verifyPin(pin, ctx.user.pin_hash) : false;
  if (!pinOk) {
    return NextResponse.json({ error: "Incorrect PIN." }, { status: 401 });
  }

  const consumed = await consumeResetToken(ctx.token.id);
  if (!consumed) {
    return NextResponse.json({ error: "This link was already used." }, { status: 409 });
  }

  await resetAuthAttempts(ctx.user.id, "pin_verify");

  try {
    await upsertChannel({
      userId: ctx.user.id,
      provider: targetProvider,
      externalId: externalId.trim(),
    });
  } catch (err) {
    if (err instanceof ChannelOwnedByAnotherUserError) {
      return NextResponse.json(
        { error: "That channel is already bound to another Stellar wallet." },
        { status: 409 },
      );
    }
    throw err;
  }

  const channelLabel = targetProvider === "telegram" ? "Telegram" : "WhatsApp";
  await notifyUser({
    user: ctx.user,
    body: `Your ${channelLabel} channel is now linked to your Tella Stellar wallet. Both Telegram and WhatsApp now share the same balance and security rules.`,
  });

  return NextResponse.json({ ok: true, linkedProvider: targetProvider });
}
