"use client";

import { useState } from "react";

interface WalletExportClientProps {
  token: string;
  publicKey: string;
  hasPin: boolean;
  hasPasskey: boolean;
}

interface ExportResult {
  publicKey: string;
  secretKey: string;
  mnemonic: string | null;
  derivationPath: string;
}

export function WalletExportClient({
  token,
  publicKey,
  hasPin,
  hasPasskey,
}: WalletExportClientProps) {
  const [pin, setPin] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [copied, setCopied] = useState(false);

  async function handleReveal(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/security/wallet-export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, pin }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to verify.");
        return;
      }
      setResult(data);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function copyValue(value: string) {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  if (result) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold">Your Stellar Wallet Backup</h1>
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3">
          Store this offline. Never share it in Telegram, WhatsApp, or with
          anyone claiming to be support. This link is now expired.
        </p>

        <div className="space-y-1">
          <label className="text-xs font-medium text-neutral-500">
            Public Key (G...)
          </label>
          <div className="font-mono text-xs break-all bg-neutral-100 p-2.5 rounded-lg">
            {result.publicKey}
          </div>
        </div>

        {result.mnemonic && (
          <div className="space-y-1">
            <label className="text-xs font-medium text-neutral-500">
              SEP-0005 Recovery Phrase ({result.derivationPath})
            </label>
            <div className="font-mono text-xs break-words bg-neutral-100 p-2.5 rounded-lg">
              {result.mnemonic}
            </div>
            <button
              type="button"
              onClick={() => copyValue(result.mnemonic!)}
              className="text-xs underline text-neutral-700"
            >
              {copied ? "Copied" : "Copy recovery phrase"}
            </button>
          </div>
        )}

        <div className="space-y-1">
          <label className="text-xs font-medium text-neutral-500">
            Stellar Secret Key (S...)
          </label>
          <div className="font-mono text-xs break-all bg-neutral-100 p-2.5 rounded-lg">
            {result.secretKey}
          </div>
          <button
            type="button"
            onClick={() => copyValue(result.secretKey)}
            className="text-xs underline text-neutral-700"
          >
            {copied ? "Copied" : "Copy secret key"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleReveal} className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Back up your Stellar wallet</h1>
        <p className="text-sm text-neutral-600">
          Verify your identity to view your SEP-0005 recovery phrase or secret
          key once. It will never be sent to chat.
        </p>
        {publicKey && (
          <p className="font-mono text-xs text-neutral-500 break-all">
            {publicKey}
          </p>
        )}
      </div>

      {hasPin ? (
        <div className="space-y-1">
          <label htmlFor="export-pin" className="text-xs font-medium">
            Enter your Tella PIN
          </label>
          <input
            id="export-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="••••"
            className="w-full rounded-lg border px-3 py-2 text-sm"
            required
          />
        </div>
      ) : (
        <p className="text-xs text-neutral-500">
          {hasPasskey
            ? "Use your registered Passkey to continue."
            : "Set a PIN or Passkey before exporting your wallet."}
        </p>
      )}

      {error && <p className="text-xs text-red-600">{error}</p>}

      <button
        type="submit"
        disabled={loading || (!hasPin && !hasPasskey)}
        className="w-full rounded-lg bg-black text-white py-2.5 text-sm font-medium disabled:opacity-50"
      >
        {loading ? "Verifying..." : "Reveal wallet backup"}
      </button>
    </form>
  );
}
