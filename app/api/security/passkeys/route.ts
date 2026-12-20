import { NextResponse } from "next/server";
import { readJson } from "@/lib/http/json";
import { loadResetContext } from "@/lib/security/reset-tokens";
import {
  listCredentialSummaries,
  renameCredential,
  revokeCredential,
} from "@/lib/webauthn/repository";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request) {
  const parsed = await readJson<{
    token?: string;
    credentialId?: string;
    deviceLabel?: string;
  }>(request);
  if (!parsed.ok) return parsed.response;

  const { token, credentialId, deviceLabel } = parsed.body;
  if (!token || !credentialId || !deviceLabel?.trim()) {
    return NextResponse.json(
      { error: "Missing token, credentialId, or deviceLabel." },
      { status: 400 },
    );
  }

  const ctx = await loadResetContext(token);
  if (!ctx) {
    return NextResponse.json(
      { error: "This link is invalid, already used, or expired." },
      { status: 404 },
    );
  }

  const updated = await renameCredential(ctx.user.id, credentialId, deviceLabel);
  if (!updated) {
    return NextResponse.json({ error: "Passkey not found." }, { status: 404 });
  }

  return NextResponse.json({ ok: true, deviceLabel: deviceLabel.trim().slice(0, 64) });
}

export async function DELETE(request: Request) {
  const parsed = await readJson<{
    token?: string;
    credentialId?: string;
  }>(request);
  if (!parsed.ok) return parsed.response;

  const { token, credentialId } = parsed.body;
  if (!token || !credentialId) {
    return NextResponse.json(
      { error: "Missing token or credentialId." },
      { status: 400 },
    );
  }

  const ctx = await loadResetContext(token);
  if (!ctx) {
    return NextResponse.json(
      { error: "This link is invalid, already used, or expired." },
      { status: 404 },
    );
  }

  const existing = await listCredentialSummaries(ctx.user.id);
  const hasPin = Boolean(ctx.user.pin_hash);
  if (existing.length <= 1 && !hasPin) {
    return NextResponse.json(
      {
        error:
          "Cannot revoke your last passkey unless a 4-digit PIN is active.",
      },
      { status: 409 },
    );
  }

  const removed = await revokeCredential(ctx.user.id, credentialId);
  if (!removed) {
    return NextResponse.json({ error: "Passkey not found." }, { status: 404 });
  }

  return NextResponse.json({ ok: true });
}
