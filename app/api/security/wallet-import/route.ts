import { NextResponse } from "next/server";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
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
import { encryptSecretKey } from "@/lib/wallet/secret-envelope";
import { parseWalletSecretInput } from "@/lib/wallet/sep0005";
import { horizonUrl, isMainnet, networkPassphrase } from "@/lib/wallet/network";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function ensureUsdcTrustline(secretKey: string): Promise<"exists" | "created" | "pending"> {
  try {
    const server = new Horizon.Server(horizonUrl());
    const usdcIssuer =
      process.env.STELLAR_USDC_ISSUER?.trim() ||
      (isMainnet()
        ? "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"
        : "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
    const kp = Keypair.fromSecret(secretKey);
    const account = await server.loadAccount(kp.publicKey());

    const hasUsdc = account.balances.some(
      (b) =>
        (b.asset_type === "credit_alphanum4" || b.asset_type === "credit_alphanum12") &&
        b.asset_code === "USDC" &&
        b.asset_issuer === usdcIssuer,
    );
    if (hasUsdc) return "exists";

    const usdcAsset = new Asset("USDC", usdcIssuer);
    const fee = await server.fetchBaseFee();
    const tx = new TransactionBuilder(account, {
      fee: String(Math.max(fee, 1000)),
      networkPassphrase: networkPassphrase(),
    })
      .addOperation(Operation.changeTrust({ asset: usdcAsset }))
      .setTimeout(30)
      .build();

    tx.sign(kp);
    await server.submitTransaction(tx);
    return "created";
  } catch {
    // Account may be unfunded or offline; caller can fund/sponsor trustline on first deposit.
    return "pending";
  }
}

/**
 * POST /api/security/wallet-import
 *
 * Out-of-band, single-use, Passkey/PIN-gated endpoint to import an existing
 * Stellar wallet via 12/24-word SEP-0005 mnemonic or `S...` secret key.
 * Envelope-encrypts at rest (AES-256-GCM) and ensures the Circle USDC trustline exists.
 * Secret material is never logged or echoed to chat webhooks.
 */
export async function POST(request: Request) {
  const parsed = await readJson<{
    token?: string;
    secretInput?: string;
    pin?: string;
    assertion?: AuthenticationResponseJSON;
  }>(request);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;

  if (!body.token || !body.secretInput) {
    return NextResponse.json(
      { error: "Missing token or wallet secret input." },
      { status: 400 },
    );
  }

  const ctx = await loadResetContext(body.token, "wallet_import");
  if (!ctx) {
    return NextResponse.json(
      { error: "This link is invalid, already used, or expired." },
      { status: 404 },
    );
  }

  if (isFrozen(ctx.user)) {
    return NextResponse.json(
      { error: "Wallet import is blocked while your account is frozen." },
      { status: 403 },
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
        // Deliberately avoid logging sensitive auth context.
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

  let imported;
  try {
    imported = parseWalletSecretInput(body.secretInput);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid wallet secret." },
      { status: 400 },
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

  const encryptedSecret = encryptSecretKey(imported.secretKey);
  const encryptedMnemonic = imported.normalizedMnemonic
    ? encryptSecretKey(imported.normalizedMnemonic)
    : null;

  const trustlineStatus = await ensureUsdcTrustline(imported.secretKey);

  const supabase = getSupabaseAdmin();
  const { error: updateErr } = await supabase
    .from("tella_users")
    .update({
      wallet_address: imported.publicKey,
      stellar_secret_ciphertext: encryptedSecret,
      wallet_status: "active",
      wallet_mnemonic_encrypted: encryptedMnemonic,
      wallet_imported_at: new Date().toISOString(),
    })
    .eq("id", ctx.user.id);

  if (updateErr) {
    return NextResponse.json(
      { error: "Failed to save imported wallet." },
      { status: 500 },
    );
  }

  await supabase.from("tella_wallet_key_event").insert({
    user_id: ctx.user.id,
    action: "import",
    source: imported.source,
    public_key: imported.publicKey,
  });

  return NextResponse.json(
    {
      ok: true,
      publicKey: imported.publicKey,
      source: imported.source,
      usdcTrustline: trustlineStatus,
    },
    {
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    },
  );
}
