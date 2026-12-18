import { NextResponse } from "next/server";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { readJson } from "@/lib/http/json";
import { loadResetContext, consumeResetToken } from "@/lib/security/reset-tokens";
import { verifyPin } from "@/lib/auth/pin";
import { recordAuthAttempt, resetAuthAttempts, formatRetryAfter } from "@/lib/auth/rate-limit";
import { isFrozen } from "@/lib/users/wallet-gate";
import { verifyAuthentication } from "@/lib/webauthn/server";
import {
  consumeChallenge,
  listCredentials,
  updateCredentialCounter,
} from "@/lib/webauthn/repository";
import { decryptSecretKey } from "@/lib/wallet/secret-envelope";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * POST /api/security/wallet-export
 *
 * Out-of-band, single-use, Passkey/PIN-gated endpoint to reveal a user's
 * Stellar wallet backup material. Blocked while the account is frozen.
 * Secret material is never logged or echoed to chat webhooks.
 */
export async function POST(request: Request) {
  const parsed = await readJson<{
    token?: string;
    pin?: string;
    assertion?: AuthenticationResponseJSON;
  }>(request);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;

  if (!body.token) {
    return NextResponse.json({ error: "Missing token" }, { status: 400 });
  }

  const ctx = await loadResetContext(body.token, "wallet_export");
  if (!ctx) {
    return NextResponse.json(
      { error: "This link is invalid, already used, or expired." },
      { status: 404 },
    );
  }

  if (isFrozen(ctx.user)) {
    return NextResponse.json(
      { error: "Wallet export is blocked while your account is frozen." },
      { status: 403 },
    );
  }

  if (!ctx.user.wallet_address || !ctx.user.stellar_secret_ciphertext) {
    return NextResponse.json(
      { error: "No wallet is provisioned on this account yet." },
      { status: 409 },
    );
  }

  const attempt = await recordAuthAttempt(ctx.user.id, "pin_verify");
  if (!attempt.allowed) {
    return NextResponse.json(
      { error: `Too many attempts. Try again in ${formatRetryAfter(attempt.retryAfterSeconds)}.` },
      { status: 429 },
    );
  }

  let proved = false;

  if (body.assertion) {
    const challenge = await consumeChallenge(ctx.user.id, "authentication");
    const credentials = challenge ? await listCredentials(ctx.user.id) : [];
    const credential = credentials.find((c) => c.credential_id === body.assertion!.id);

    if (challenge && credential) {
      try {
        const verification = await verifyAuthentication(
          body.assertion,
          challenge,
          credential,
        );
        if (verification.verified) {
          await updateCredentialCounter(
            credential.credential_id,
            verification.authenticationInfo.newCounter,
          );
          proved = true;
        }
      } catch {
        // Deliberately avoid logging assertion or secret context.
      }
    }
  } else if (body.pin && ctx.user.pin_hash) {
    proved = await verifyPin(body.pin, ctx.user.pin_hash);
  }

  if (!proved) {
    return NextResponse.json(
      { error: "Verification failed. Check your Passkey or PIN and try again." },
      { status: 401 },
    );
  }

  const consumed = await consumeResetToken(ctx.token.id);
  if (!consumed) {
    return NextResponse.json(
      { error: "This link was already used." },
      { status: 409 },
    );
  }

  await resetAuthAttempts(ctx.user.id, "pin_verify");

  const secretKey = decryptSecretKey(ctx.user.stellar_secret_ciphertext);
  const rawUser = ctx.user as unknown as { wallet_mnemonic_encrypted?: string | null };
  const mnemonic = rawUser.wallet_mnemonic_encrypted
    ? decryptSecretKey(rawUser.wallet_mnemonic_encrypted)
    : null;

  const supabase = getSupabaseAdmin();
  await supabase
    .from("tella_users")
    .update({ wallet_backed_up_at: new Date().toISOString() })
    .eq("id", ctx.user.id);

  await supabase.from("tella_wallet_key_event").insert({
    user_id: ctx.user.id,
    action: "export",
    source: mnemonic ? "mnemonic" : "secret_key",
    public_key: ctx.user.wallet_address,
  });

  return NextResponse.json(
    {
      ok: true,
      publicKey: ctx.user.wallet_address,
      secretKey,
      mnemonic,
      derivationPath: "m/44'/148'/0'",
    },
    {
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    },
  );
}
