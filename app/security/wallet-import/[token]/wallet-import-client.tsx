"use client";

import { useState } from "react";

interface WalletImportClientProps {
  token: string;
  hasPin: boolean;
  hasPasskey: boolean;
}

interface ImportResult {
  publicKey: string;
  source: "mnemonic" | "secret_key";
  usdcTrustline: "exists" | "created" | "pending";
}

export function WalletImportClient({
  token,
  hasPin,
  hasPasskey,
}: WalletImportClientProps) {
  const [secretInput, setSecretInput] = useState("");
  const [pin, setPin] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  async function handleImport(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/security/wallet-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, secretInput, pin }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to import wallet.");
        return;
      }
      setSecretInput("");
      setResult(data);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  if (result) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold">Wallet imported</h1>
        <p className="text-sm text-neutral-600">
          Your Stellar key has been envelope-encrypted with AES-256-GCM. You can
          now return to chat.
        </p>
        <div className="space-y-1">
          <label className="text-xs font-medium text-neutral-500">
            Active Public Key
          </label>
          <div className="font-mono text-xs break-all bg-neutral-100 p-2.5 rounded-lg">
            {result.publicKey}
          </div>
        </div>
        <p className="text-xs text-neutral-500">
          Circle USDC trustline status: <strong>{result.usdcTrustline}</strong>
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleImport} className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Import an existing Stellar wallet</h1>
        <p className="text-sm text-neutral-600">
          Paste a 12- or 24-word SEP-0005 recovery phrase (Freighter / Lobstr,{" "}
          <code>m/44&apos;/148&apos;/0&apos;</code>) or a Stellar{" "}
          <code>S...</code> secret key. Never paste secrets into Telegram or
          WhatsApp.
        </p>
      </div>

      <div className="space-y-1">
        <label htmlFor="secret-input" className="text-xs font-medium">
          Recovery phrase or S... secret key
        </label>
        <textarea
          id="secret-input"
          rows={3}
          autoComplete="off"
          spellCheck={false}
          value={secretInput}
          onChange={(e) => setSecretInput(e.target.value)}
          placeholder="word1 word2 ... word12  OR  S..."
          className="w-full rounded-lg border px-3 py-2 font-mono text-xs"
          required
        />
      </div>

      {hasPin ? (
        <div className="space-y-1">
          <label htmlFor="import-pin" className="text-xs font-medium">
            Confirm with your Tella PIN
          </label>
          <input
            id="import-pin"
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
            ? "Use your registered Passkey to confirm."
            : "Set a PIN or Passkey before importing a wallet."}
        </p>
      )}

      {error && <p className="text-xs text-red-600">{error}</p>}

      <button
        type="submit"
        disabled={loading || (!hasPin && !hasPasskey)}
        className="w-full rounded-lg bg-black text-white py-2.5 text-sm font-medium disabled:opacity-50"
      >
        {loading ? "Importing..." : "Encrypt & import wallet"}
      </button>
    </form>
  );
}
