"use client";

import type { ReturnTarget } from "@/lib/messaging/return-link";
import type { CredentialSummary } from "@/lib/webauthn/repository";
import type { SecurityAuditEntry } from "@/lib/security/audit-log";
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

const EASE = [0.16, 1, 0.3, 1] as const;

type Stage =
  | { kind: "form" }
  | { kind: "working" }
  | { kind: "done"; removedPasskeys: number }
  | { kind: "error"; message: string };

/**
 * The PIN-reset surface.
 *
 * Same shape as the confirm page's PinForm — shake-in-place for anything the
 * client can check itself, a real error stage only for server rejections —
 * so a user who has confirmed a send before recognises this immediately.
 */
export function SecurityClient({
  token,
  hasPasskey,
  hasPin = false,
  credentials: initialCredentials = [],
  auditEvents = [],
  isFirstTime = false,
  returnTo,
}: {
  token: string;
  hasPasskey: boolean;
  hasPin?: boolean;
  credentials?: CredentialSummary[];
  auditEvents?: SecurityAuditEntry[];
  isFirstTime?: boolean;
  returnTo: ReturnTarget;
}) {
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [credentials, setCredentials] = useState<CredentialSummary[]>(initialCredentials);

  return (
    <motion.div
      initial={{ opacity: 0, y: 24, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.6, ease: EASE }}
      className="overflow-hidden rounded-[28px] border border-ink-200/70 bg-surface-0 shadow-card"
    >
      <div className="px-7 pt-8 pb-2">
        <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.2em] text-ink-400">
          <LockIcon className="h-3.5 w-3.5 text-accent-500" />
          {isFirstTime ? "Wallet security" : "Account recovery"}
        </div>
        <h1 className="mt-4 font-display text-3xl text-ink-900">
          {isFirstTime ? "Set your 4-digit PIN" : "Set a new PIN"}
        </h1>
      </div>

      <div className="px-7 pb-7 pt-4">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={stage.kind}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.22, ease: EASE }}
          >
            {stage.kind === "form" && (
              <>
                <ResetForm
                  token={token}
                  hasPasskey={hasPasskey}
                  isFirstTime={isFirstTime}
                  onStageChange={setStage}
                />
                {credentials.length > 0 && (
                  <PasskeyDeviceList
                    token={token}
                    hasPin={hasPin}
                    credentials={credentials}
                    onChange={setCredentials}
                  />
                )}
                {auditEvents.length > 0 && (
                  <div className="mt-6 border-t border-ink-200/70 pt-5 space-y-2.5">
                    <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-ink-400">
                      Recent Security Activity
                    </h2>
                    <ul className="space-y-1.5 text-xs">
                      {auditEvents.map((ev) => (
                        <li
                          key={ev.id}
                          className="flex items-center justify-between rounded-xl border border-ink-200/60 bg-surface-50 px-3 py-2"
                        >
                          <span className="font-medium text-ink-900">
                            {ev.event_type.replace(/_/g, " ")}
                          </span>
                          <span className="font-mono text-[11px] text-ink-400">
                            {new Date(ev.created_at).toLocaleString()}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
            {stage.kind === "working" && <WorkingView />}
            {stage.kind === "done" && (
              <DoneView
                removedPasskeys={stage.removedPasskeys}
                returnTo={returnTo}
              />
            )}
            {stage.kind === "error" && (
              <ErrorView
                message={stage.message}
                onRetry={() => setStage({ kind: "form" })}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

function ResetForm({
  token,
  hasPasskey,
  isFirstTime,
  onStageChange,
}: {
  token: string;
  hasPasskey: boolean;
  isFirstTime: boolean;
  onStageChange: (next: Stage) => void;
}) {
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [removePasskeys, setRemovePasskeys] = useState(false);
  const [shake, setShake] = useState(false);
  const [validationMessage, setValidationMessage] = useState<string | null>(null);
  // Synchronous re-entry guard — a double-tap must not consume the token
  // twice, since the second attempt would 409 and look like a failure.
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const maxLen = isFirstTime ? 4 : 8;

  function rejectInPlace(message: string) {
    setValidationMessage(message);
    setShake(true);
    window.setTimeout(() => setShake(false), 400);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busyRef.current) return;
    if (isFirstTime ? !/^\d{4}$/.test(pin) : !/^\d{4,8}$/.test(pin)) {
      rejectInPlace(isFirstTime ? "PIN must be exactly 4 digits." : "PIN must be 4–8 digits.");
      return;
    }
    if (pin !== pin2) {
      rejectInPlace("PINs don't match.");
      return;
    }
    setValidationMessage(null);
    busyRef.current = true;
    setBusy(true);
    onStageChange({ kind: "working" });

    try {
      const res = await fetch("/api/security/pin/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, pin, removePasskeys }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { removedPasskeys?: number };
      onStageChange({
        kind: "done",
        removedPasskeys: data.removedPasskeys ?? 0,
      });
    } catch (err) {
      busyRef.current = false;
      setBusy(false);
      onStageChange({
        kind: "error",
        message: err instanceof Error ? err.message : "Something went wrong.",
      });
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <p className="text-sm leading-relaxed text-ink-500">
        {isFirstTime
          ? "Choose a secret 4-digit PIN to approve every USDC transfer. Never share it in chat."
          : "Choose a 4–8 digit PIN. This replaces your old one everywhere."}
      </p>

      <motion.div
        animate={shake ? { x: [0, -8, 8, -8, 8, 0] } : { x: 0 }}
        transition={{ duration: 0.4 }}
        className="space-y-2"
      >
        <input
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          placeholder={isFirstTime ? "4-digit PIN" : "New PIN"}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, maxLen))}
          className="w-full rounded-2xl border border-ink-200 bg-surface-0 px-5 py-4 text-center text-2xl tracking-[0.5em] text-ink-900 outline-none transition-colors focus:border-accent-500"
        />
        <input
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          placeholder={isFirstTime ? "Confirm 4-digit PIN" : "Confirm PIN"}
          value={pin2}
          onChange={(e) => setPin2(e.target.value.replace(/\D/g, "").slice(0, maxLen))}
          className="w-full rounded-2xl border border-ink-200 bg-surface-0 px-5 py-4 text-center text-2xl tracking-[0.5em] text-ink-900 outline-none transition-colors focus:border-accent-500"
        />
      </motion.div>

      {validationMessage && (
        <p className="text-center text-sm text-red-600">{validationMessage}</p>
      )}

      {/* Only offered when there's actually a passkey to remove. Someone who
          lost the device holding their only passkey needs this; someone who
          didn't shouldn't be invited to throw one away. */}
      {hasPasskey && (
        <label className="flex cursor-pointer items-start gap-3 rounded-2xl bg-surface-100/70 px-4 py-3">
          <input
            type="checkbox"
            checked={removePasskeys}
            onChange={(e) => setRemovePasskeys(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-accent-500"
          />
          <span className="text-sm leading-relaxed text-ink-500">
            Also remove Face ID / fingerprint from my devices.
            <span className="mt-0.5 block text-xs text-ink-400">
              Pick this if you&apos;ve lost the phone you set it up on.
            </span>
          </span>
        </label>
      )}

      <button
        type="submit"
        disabled={busy}
        className="w-full rounded-2xl bg-accent-500 px-6 py-4 text-base font-medium text-white shadow-accent transition-all hover:bg-accent-600 active:scale-[0.98] disabled:opacity-60"
      >
        {isFirstTime ? "Save 4-digit PIN" : "Save new PIN"}
      </button>
    </form>
  );
}

function WorkingView() {
  return (
    <div className="flex flex-col items-center gap-4 py-6">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-ink-200 border-t-accent-500" />
      <p className="text-sm text-ink-500">Saving…</p>
    </div>
  );
}

function DoneView({
  removedPasskeys,
  returnTo,
}: {
  removedPasskeys: number;
  returnTo: ReturnTarget;
}) {
  // Matches the confirm page's auto-return so the flow ends where it began —
  // the chat that asked for the reset, not WhatsApp by assumption. Skipped
  // when the channel has no deep link, rather than navigating nowhere.
  const returnHref = returnTo.url;
  useEffect(() => {
    if (!returnHref) return;
    const t = window.setTimeout(() => {
      window.location.href = returnHref;
    }, 2200);
    return () => window.clearTimeout(t);
  }, [returnHref]);

  return (
    <div className="space-y-4 py-2 text-center">
      <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-accent-500 text-xl text-white">
        ✓
      </div>
      <div>
        <p className="font-display text-2xl text-ink-900">PIN updated</p>
        <p className="mt-2 text-sm leading-relaxed text-ink-500">
          {removedPasskeys > 0
            ? `Face ID / fingerprint was removed from ${removedPasskeys} device${removedPasskeys === 1 ? "" : "s"}. Use your new PIN to confirm sends.`
            : "Use your new PIN the next time you confirm a send."}
        </p>
      </div>
      {returnTo.url && (
        <a
          href={returnTo.url}
          className="inline-block text-sm font-medium text-accent-600 underline underline-offset-4"
        >
          Back to {returnTo.label}
        </a>
      )}
    </div>
  );
}

function ErrorView({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-4 py-2 text-center">
      <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-surface-100 text-xl text-ink-400">
        !
      </div>
      <p className="text-sm leading-relaxed text-ink-500">{message}</p>
      <button
        onClick={onRetry}
        className="w-full rounded-2xl border border-ink-200 px-6 py-3 text-sm font-medium text-ink-900 transition-colors hover:bg-surface-100"
      >
        Try again
      </button>
    </div>
  );
}

function LockIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5Zm-3 5a3 3 0 1 1 6 0v3H9V7Z" />
    </svg>
  );
}

function PasskeyDeviceList({
  token,
  hasPin,
  credentials,
  onChange,
}: {
  token: string;
  hasPin: boolean;
  credentials: CredentialSummary[];
  onChange: (next: CredentialSummary[]) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canRevoke = hasPin || credentials.length > 1;

  async function handleRename(credentialId: string) {
    if (!draftLabel.trim()) return;
    setBusyId(credentialId);
    setNotice(null);
    try {
      const res = await fetch("/api/security/passkeys", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, credentialId, deviceLabel: draftLabel }),
      });
      const data = await res.json();
      if (!res.ok) {
        setNotice(data.error || "Could not rename passkey.");
        return;
      }
      onChange(
        credentials.map((c) =>
          c.credential_id === credentialId
            ? { ...c, device_label: data.deviceLabel }
            : c,
        ),
      );
      setEditingId(null);
    } catch {
      setNotice("Network error while renaming passkey.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRevoke(credentialId: string) {
    if (!canRevoke) return;
    setBusyId(credentialId);
    setNotice(null);
    try {
      const res = await fetch("/api/security/passkeys", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, credentialId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setNotice(data.error || "Could not revoke passkey.");
        return;
      }
      onChange(credentials.filter((c) => c.credential_id !== credentialId));
    } catch {
      setNotice("Network error while revoking passkey.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mt-6 border-t border-ink-200/70 pt-5 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-ink-400">
          Enrolled Passkeys ({credentials.length})
        </h2>
        {!canRevoke && (
          <span className="text-[11px] text-ink-400">
            Set a PIN before revoking last device
          </span>
        )}
      </div>

      {notice && <p className="text-xs text-red-600">{notice}</p>}

      <ul className="space-y-2">
        {credentials.map((cred) => {
          const isEditing = editingId === cred.credential_id;
          const isBusy = busyId === cred.credential_id;
          return (
            <li
              key={cred.credential_id}
              className="rounded-2xl border border-ink-200/70 bg-surface-50 p-3 text-sm"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  {isEditing ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={draftLabel}
                        onChange={(e) => setDraftLabel(e.target.value)}
                        maxLength={64}
                        className="w-full rounded-lg border border-ink-200 bg-white px-2 py-1 text-xs"
                        placeholder="Device name"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRename(cred.credential_id)}
                        className="text-xs font-medium text-accent-600"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="text-xs text-ink-400"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <p className="font-medium text-ink-900 truncate">
                      {cred.device_label || "Passkey device"}
                    </p>
                  )}
                  <p className="mt-0.5 text-[11px] text-ink-400">
                    Added {new Date(cred.created_at).toLocaleDateString()}
                    {cred.last_used_at
                      ? ` · Last used ${new Date(cred.last_used_at).toLocaleDateString()}`
                      : ""}
                  </p>
                </div>

                {!isEditing && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setEditingId(cred.credential_id);
                        setDraftLabel(cred.device_label || "");
                      }}
                      className="text-xs text-ink-500 hover:text-ink-900"
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || !canRevoke}
                      onClick={() => handleRevoke(cred.credential_id)}
                      className="text-xs text-red-600 hover:text-red-700 disabled:opacity-40"
                    >
                      Revoke
                    </button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
