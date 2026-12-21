"use client";

import { useState, useSyncExternalStore } from "react";
import {
  connectLobstrWallet,
  connectMetaMaskStellar,
  connectVarialWallet,
  createPasskeyCredential,
  detectAvailableWallets,
  type ConnectedWallet,
  type StellarWalletId,
  type WalletOption,
} from "@/lib/wallet/wallets-kit";
import { DelegatePolicyPanel } from "@/app/demo/delegate-policy-panel";

const EMPTY_WALLETS: WalletOption[] = [];
let cachedClientWallets: WalletOption[] | null = null;
function getClientWallets(): WalletOption[] {
  if (!cachedClientWallets) {
    cachedClientWallets = detectAvailableWallets();
  }
  return cachedClientWallets;
}
function subscribeNoop(): () => void {
  return () => {};
}

interface SandboxResult {
  ok: boolean;
  network: string;
  protocolVersion: number;
  captiveCoreVersion: string;
  latestLedger: number;
  passkeyCredentialId: string | null;
  muxedDeposit: {
    userIdentifier: string;
    muxedId: string;
    routerContractId: string;
    muxedAddress: string;
    standard: string;
    routerLiveOnChain: boolean;
    routerLiveUntilLedger: number | null;
    routerExplorerUrl: string;
  };
  policyContract: {
    contractId: string;
    explorerUrl: string;
  };
  demoAccount: {
    publicKey: string;
    fundedViaFriendbot: boolean;
    friendbotTxHash: string | null;
    explorerAccountUrl: string;
    explorerTxUrl: string | null;
  } | null;
  error?: string;
}

interface DemoClientProps {
  mainnetPolicyContractId: string;
  testnetPolicyContractId: string;
  testnetRouterContractId: string | null;
  mainnetWasmHash: string | null;
}

export function DemoClient({
  mainnetPolicyContractId,
  testnetPolicyContractId,
  testnetRouterContractId,
  mainnetWasmHash,
}: DemoClientProps) {
  const wallets = useSyncExternalStore(
    subscribeNoop,
    getClientWallets,
    () => EMPTY_WALLETS,
  );
  const [connected, setConnected] = useState<ConnectedWallet | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [connectingId, setConnectingId] = useState<StellarWalletId | null>(null);

  const [handle, setHandle] = useState("@judge_demo");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<SandboxResult | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  async function copyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Clipboard unavailable in insecure contexts.
    }
  }

  async function runSandbox(opts: {
    provisionDemoAccount: boolean;
    walletAddress?: string;
    passkeyCredentialId?: string;
  }) {
    setLoading(true);
    setWalletError(null);
    try {
      const res = await fetch("/api/demo/testnet-sandbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle: handle.trim() || "@judge_demo",
          walletAddress: opts.walletAddress,
          passkeyCredentialId: opts.passkeyCredentialId,
          provisionDemoAccount: opts.provisionDemoAccount,
        }),
      });
      const json = (await res.json()) as SandboxResult;
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Sandbox request failed");
      }
      setResult(json);
      return json;
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : "Sandbox failed");
      return null;
    } finally {
      setLoading(false);
    }
  }

  async function handleConnect(id: StellarWalletId) {
    setConnectingId(id);
    setWalletError(null);
    try {
      if (id === "passkey-demo") {
        const cred = await createPasskeyCredential(handle);
        const sandbox = await runSandbox({
          provisionDemoAccount: true,
          passkeyCredentialId: cred.credentialId,
        });
        if (sandbox?.demoAccount?.publicKey) {
          setConnected({
            id: "passkey-demo",
            name:
              cred.attestationMode === "webauthn-p256"
                ? "Seedless Passkey (WebAuthn P-256)"
                : "Seedless Passkey (Demo P-256)",
            publicKey: sandbox.demoAccount.publicKey,
            network: "TESTNET",
            passkeyCredentialId: cred.credentialId,
          });
        }
        return;
      }

      let wallet: ConnectedWallet;
      if (id === "varial") {
        wallet = await connectVarialWallet("TESTNET");
      } else if (id === "metamask-stellar") {
        wallet = await connectMetaMaskStellar("TESTNET");
      } else {
        wallet = await connectLobstrWallet("TESTNET");
      }
      setConnected(wallet);
      await runSandbox({
        provisionDemoAccount: false,
        walletAddress: wallet.publicKey,
      });
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : "Connection failed");
    } finally {
      setConnectingId(null);
    }
  }

  return (
    <div className="mx-auto max-w-[1200px] px-4 pb-24 pt-10 sm:px-8">
      {/* Header & SEP-55 Verified Source Banner */}
      <div className="rounded-3xl border border-ink-900/10 bg-white/85 p-6 shadow-sm backdrop-blur-md sm:p-10">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-600/20 bg-emerald-50 px-3.5 py-1 text-xs font-semibold text-emerald-800">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            SEP-55 Verified Source · Protocol 30 (&ldquo;Bell&rdquo;)
          </span>
          <span className="inline-flex items-center rounded-full border border-ink-900/10 bg-ink-900/5 px-3 py-1 text-xs font-medium text-ink-700">
            soroban-sdk 30.0.0 · wasm32v1-none ≤ 128 KB
          </span>
          <a
            href="https://github.com/tella-cash/S_tella_R/actions/workflows/ci.yml"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center rounded-full border border-blue-600/20 bg-blue-50 px-3 py-1 text-xs font-medium text-blue-800 hover:bg-blue-100"
          >
            SLSA Provenance CI ↗
          </a>
        </div>

        <h1 className="mt-5 font-display text-3xl font-semibold tracking-tight text-ink-900 sm:text-5xl">
          Protocol 30 Interactive Sandbox
        </h1>
        <p className="mt-3 max-w-3xl text-base leading-relaxed text-ink-700 sm:text-lg">
          Test Tella&apos;s Protocol 30 smart contracts in 15 seconds with zero
          wallet setup: connect <strong>Varial (Freighter)</strong>,{" "}
          <strong>MetaMask Stellar</strong>, or mint a{" "}
          <strong>Seedless WebAuthn Passkey (CAP-0051)</strong> with live
          Testnet funding and a deterministic{" "}
          <strong>CAP-0084 (`W...`) muxed-contract deposit address</strong>.
        </p>

        {/* Live Contract Grid */}
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          <ContractPill
            label="Mainnet tella-policy (Live)"
            id={mainnetPolicyContractId}
            href={`https://stellar.expert/explorer/public/contract/${mainnetPolicyContractId}`}
            sub={mainnetWasmHash ? `WASM ${mainnetWasmHash.slice(0, 12)}…` : "CAP-71 + Freeze"}
          />
          <ContractPill
            label="Testnet tella-policy (Live)"
            id={testnetPolicyContractId}
            href={`https://stellar.expert/explorer/testnet/contract/${testnetPolicyContractId}`}
            sub="Spend caps · Timelock · Delegates"
          />
          <ContractPill
            label="Testnet tella-deposit-router (CAP-0084)"
            id={testnetRouterContractId ?? "Deploying to Testnet"}
            href={
              testnetRouterContractId
                ? `https://stellar.expert/explorer/testnet/contract/${testnetRouterContractId}`
                : undefined
            }
            sub="1 contract → 1M W... deposit addresses"
          />
        </div>
      </div>

      {/* Interactive 2-column Workspace */}
      <div className="mt-8 grid gap-6 lg:grid-cols-12">
        {/* Column 1: Stellar Wallets Kit + Seedless Passkey */}
        <section className="rounded-3xl border border-ink-900/10 bg-white p-6 shadow-sm lg:col-span-5">
          <h2 className="font-display text-xl font-semibold text-ink-900">
            1. Connect Wallet or Seedless Passkey
          </h2>
          <p className="mt-1.5 text-sm text-ink-600">
            Supports 2026 Stellar browser signers or 1-tap sponsored Testnet
            passkey onboarding.
          </p>

          <div className="mt-4">
            <label
              htmlFor="tella-handle"
              className="block text-xs font-semibold uppercase tracking-wider text-ink-500"
            >
              Telegram / WhatsApp Handle
            </label>
            <input
              id="tella-handle"
              type="text"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="@judge_demo"
              className="mt-1.5 w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3.5 py-2.5 text-sm font-medium text-ink-900 outline-none focus:border-blue-600"
            />
          </div>

          <div className="mt-4 space-y-2.5">
            {wallets.map((w) => {
              const isBusy = connectingId === w.id;
              return (
                <button
                  key={w.id}
                  type="button"
                  disabled={loading || connectingId !== null}
                  onClick={() => handleConnect(w.id)}
                  className={`flex w-full items-start justify-between gap-3 rounded-2xl border p-3.5 text-left transition ${
                    w.id === "passkey-demo"
                      ? "border-blue-600/30 bg-blue-50/70 hover:bg-blue-50"
                      : "border-ink-900/10 bg-white hover:border-ink-900/25"
                  } disabled:opacity-60`}
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-ink-900">
                        {w.name}
                      </span>
                      <span className="rounded-full bg-ink-900/5 px-2 py-0.5 text-[11px] font-medium text-ink-700">
                        {isBusy ? "Connecting…" : w.badge}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-ink-600">
                      {w.subtitle}
                    </p>
                  </div>
                  <span className="mt-1 text-xs font-semibold text-blue-700">
                    {w.id === "passkey-demo" ? "Run →" : "Connect"}
                  </span>
                </button>
              );
            })}
          </div>

          {walletError && (
            <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
              {walletError}
            </div>
          )}

          {connected && (
            <div className="mt-4 rounded-2xl border border-emerald-600/20 bg-emerald-50/70 p-3.5">
              <p className="text-xs font-semibold text-emerald-900">
                Connected: {connected.name} ({connected.network})
              </p>
              <p className="mt-1 break-all font-mono text-[11px] text-emerald-800">
                {connected.publicKey}
              </p>
              {connected.passkeyCredentialId && (
                <p className="mt-1 break-all font-mono text-[11px] text-emerald-700">
                  Passkey ID: {connected.passkeyCredentialId}
                </p>
              )}
            </div>
          )}
        </section>

        {/* Column 2: Protocol 30 CAP-0084 Muxed Address + Live RPC Proof */}
        <section className="rounded-3xl border border-ink-900/10 bg-white p-6 shadow-sm lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-semibold text-ink-900">
                2. Protocol 30 CAP-0084 Muxed Deposit Address
              </h2>
              <p className="mt-1 text-sm text-ink-600">
                One deployed router contract generates a unique zero-reserve{" "}
                <code className="rounded bg-ink-900/5 px-1.5 py-0.5 text-xs">
                  W...
                </code>{" "}
                deposit address for every Telegram or WhatsApp user.
              </p>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() =>
                runSandbox({
                  provisionDemoAccount: false,
                  walletAddress: connected?.publicKey,
                })
              }
              className="rounded-full bg-ink-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-ink-800 disabled:opacity-60"
            >
              {loading ? "Querying RPC…" : "Generate W... Address"}
            </button>
          </div>

          {result ? (
            <div className="mt-5 space-y-4">
              <div className="rounded-2xl border border-blue-600/20 bg-blue-50/50 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-blue-900">
                    CAP-0084 Muxed Contract Address (69 chars)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      copyText("muxed", result.muxedDeposit.muxedAddress)
                    }
                    className="rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-blue-800 shadow-xs ring-1 ring-blue-600/15"
                  >
                    {copiedField === "muxed" ? "Copied ✓" : "Copy W..."}
                  </button>
                </div>
                <p className="mt-2 break-all font-mono text-xs font-semibold text-ink-900 sm:text-sm">
                  {result.muxedDeposit.muxedAddress}
                </p>
                <div className="mt-3 grid gap-2 text-xs text-ink-700 sm:grid-cols-2">
                  <div>
                    <span className="text-ink-500">Handle:</span>{" "}
                    <strong>{result.muxedDeposit.userIdentifier}</strong>
                  </div>
                  <div>
                    <span className="text-ink-500">u64 muxed_id:</span>{" "}
                    <code className="font-mono">{result.muxedDeposit.muxedId}</code>
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-ink-900/10 bg-surface-50 p-4 text-xs">
                  <p className="font-semibold text-ink-900">
                    Live Stellar RPC Verification
                  </p>
                  <p className="mt-1.5 text-ink-700">
                    Protocol: <strong>v{result.protocolVersion}</strong> (
                    {result.captiveCoreVersion})
                  </p>
                  <p className="mt-1 text-ink-700">
                    Latest Ledger: <strong>#{result.latestLedger}</strong>
                  </p>
                  <p className="mt-1 text-ink-700">
                    Router On-Chain:{" "}
                    <strong>
                      {result.muxedDeposit.routerLiveOnChain
                        ? `Verified (TTL ledger ${result.muxedDeposit.routerLiveUntilLedger})`
                        : "Checked"}
                    </strong>
                  </p>
                </div>

                <div className="rounded-2xl border border-ink-900/10 bg-surface-50 p-4 text-xs">
                  <p className="font-semibold text-ink-900">
                    Sponsored Testnet Sandbox Account
                  </p>
                  {result.demoAccount ? (
                    <>
                      <p className="mt-1.5 break-all font-mono text-[11px] text-ink-700">
                        {result.demoAccount.publicKey}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <a
                          href={result.demoAccount.explorerAccountUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold text-blue-700 underline"
                        >
                          View Account ↗
                        </a>
                        {result.demoAccount.explorerTxUrl && (
                          <a
                            href={result.demoAccount.explorerTxUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-semibold text-emerald-700 underline"
                          >
                            Friendbot Tx ↗
                          </a>
                        )}
                      </div>
                    </>
                  ) : (
                    <p className="mt-1.5 text-ink-600">
                      Click <strong>Seedless Passkey (CAP-0051)</strong> on the
                      left to provision &amp; fund a live Testnet account in one
                      tap.
                    </p>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-5 rounded-2xl border border-dashed border-ink-900/15 bg-surface-50/70 p-6 text-center text-sm text-ink-600">
              Click <strong>Seedless Passkey (CAP-0051)</strong> on the left or{" "}
              <strong>Generate W... Address</strong> above to query live Stellar
              Protocol 30 Testnet RPC and derive your deterministic muxed
              deposit address.
            </div>
          )}

          {/* Terminal CLI & CAP-71 Quick Reference */}
          <div className="mt-6 rounded-2xl bg-ink-900 p-4 text-surface-50">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wider text-surface-50/70">
                Terminal CLI &amp; CAP-71 Delegated Policy Verification
              </p>
              <button
                type="button"
                onClick={() =>
                  copyText(
                    "cli",
                    `pnpm tella status\npnpm tella muxed --user ${handle.trim() || "@judge_demo"}\npnpm tella send --to ${handle.trim() || "@judge_demo"} --usdc 5 --dry-run`,
                  )
                }
                className="rounded-md bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/20"
              >
                {copiedField === "cli" ? "Copied ✓" : "Copy commands"}
              </button>
            </div>
            <pre className="mt-2.5 overflow-x-auto font-mono text-xs leading-relaxed text-emerald-300">
{`pnpm verify:all
pnpm tella status
pnpm tella muxed --user ${handle.trim() || "@judge_demo"}
pnpm tella send --to ${handle.trim() || "@judge_demo"} --usdc 5 --dry-run`}
            </pre>
          </div>
        </section>
      </div>

      <DelegatePolicyPanel
        contractId={testnetPolicyContractId}
        connectedAddress={connected?.publicKey ?? ""}
      />

      <MuxedDecoderPanel suggestedAddress={result?.muxedDeposit.muxedAddress ?? ""} />

      <PolicySimulatorCard
        suggestedAddress={result?.demoAccount?.publicKey ?? ""}
      />

      <MuxedWalkthroughCard defaultHandle={handle} />
    </div>
  );
}

const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function crc16XmodemClient(data: Uint8Array): number {
  let crc = 0x0000;
  for (let i = 0; i < data.length; i += 1) {
    crc ^= data[i] << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function base32EncodeClient(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bitsLeft = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    buffer = (buffer << 8) | bytes[i];
    bitsLeft += 8;
    while (bitsLeft >= 5) {
      bitsLeft -= 5;
      out += B32_ALPHABET[(buffer >>> bitsLeft) & 31];
    }
  }
  if (bitsLeft > 0) {
    out += B32_ALPHABET[(buffer << (5 - bitsLeft)) & 31];
  }
  return out;
}

function decodeMuxedAddressClient(
  raw: string,
): { ok: true; contractId: string; muxedId: string } | { ok: false; error: string } {
  const clean = raw.trim().toUpperCase();
  if (!clean) return { ok: false, error: "" };
  if (!clean.startsWith("W")) {
    return { ok: false, error: "CAP-0084 muxed contract addresses must start with 'W'." };
  }
  if (clean.length !== 69) {
    return {
      ok: false,
      error: `Expected 69 characters for a CAP-0084 W... address (got ${clean.length}).`,
    };
  }
  if (!/^[A-Z2-7]+$/.test(clean)) {
    return { ok: false, error: "Address contains invalid Base32 characters." };
  }

  const bytes: number[] = [];
  let buffer = 0;
  let bitsLeft = 0;
  for (let i = 0; i < clean.length; i += 1) {
    buffer = (buffer << 5) | B32_ALPHABET.indexOf(clean[i]);
    bitsLeft += 5;
    if (bitsLeft >= 8) {
      bitsLeft -= 8;
      bytes.push((buffer >>> bitsLeft) & 0xff);
    }
  }
  if (bytes.length !== 43 || bytes[0] !== (22 << 3)) {
    return { ok: false, error: "Invalid CAP-0084 muxed contract version byte or length." };
  }
  const u8 = new Uint8Array(bytes);
  const expectedCrc = crc16XmodemClient(u8.subarray(0, 41));
  const actualCrc = u8[41] | (u8[42] << 8);
  if (expectedCrc !== actualCrc) {
    return { ok: false, error: "Invalid CRC16-XMODEM checksum — check for typos." };
  }

  const contractBytes = u8.subarray(1, 33);
  const cBody = new Uint8Array(33);
  cBody[0] = 2 << 3; // 'C' contract version byte
  cBody.set(contractBytes, 1);
  const cCrc = crc16XmodemClient(cBody);
  const cFull = new Uint8Array(35);
  cFull.set(cBody, 0);
  cFull[33] = cCrc & 0xff;
  cFull[34] = (cCrc >>> 8) & 0xff;
  const contractId = base32EncodeClient(cFull);

  let muxedId = BigInt(0);
  for (let i = 33; i < 41; i += 1) {
    muxedId = (muxedId << BigInt(8)) | BigInt(u8[i]);
  }

  return { ok: true, contractId, muxedId: muxedId.toString() };
}

function MuxedDecoderPanel({ suggestedAddress }: { suggestedAddress: string }) {
  const [input, setInput] = useState("");
  const decoded = decodeMuxedAddressClient(input);

  return (
    <section className="mt-6 rounded-3xl border border-ink-900/10 bg-white/90 p-6 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-ink-900">
            Decode W... Address (CAP-0084 Inspector)
          </h2>
          <p className="mt-0.5 text-xs text-ink-600">
            Paste any 69-char Protocol 30 muxed contract address to inspect its
            underlying router contract ID (<code>C...</code>) and 64-bit{" "}
            <code>muxed_id</code>.
          </p>
        </div>
        {suggestedAddress && (
          <button
            type="button"
            onClick={() => setInput(suggestedAddress)}
            className="rounded-lg border border-blue-600/20 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100"
          >
            Inspect generated W...
          </button>
        )}
      </div>

      <input
        type="text"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder="W..."
        spellCheck={false}
        className="mt-3 w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3.5 py-2.5 font-mono text-xs text-ink-900"
      />

      {!decoded.ok && decoded.error && (
        <p className="mt-2 text-xs font-medium text-red-600">{decoded.error}</p>
      )}

      {decoded.ok && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl border border-emerald-600/20 bg-emerald-50/50 p-3.5 text-xs">
            <p className="font-semibold uppercase tracking-wider text-emerald-900">
              Router Contract ID (C...)
            </p>
            <a
              href={`https://stellar.expert/explorer/testnet/contract/${decoded.contractId}`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1.5 block break-all font-mono font-semibold text-blue-700 hover:underline"
            >
              {decoded.contractId} ↗
            </a>
          </div>
          <div className="rounded-2xl border border-ink-900/10 bg-surface-50 p-3.5 text-xs">
            <p className="font-semibold uppercase tracking-wider text-ink-600">
              64-bit muxed_id (u64)
            </p>
            <p className="mt-1.5 font-mono text-sm font-semibold text-ink-900">
              {decoded.muxedId}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

interface PolicySimResponse {
  ok: boolean;
  error?: string;
  address: string;
  amountUsdc: number;
  contractId: string;
  isFrozen: boolean;
  policy: {
    maxSingleUsdc: number;
    dailyLimitUsdc: number;
    holdThresholdUsdc: number;
    holdDurationSecs: number;
    guardian: string | null;
  };
  outcome:
    | "BLOCKED_FROZEN"
    | "BLOCKED_SINGLE_LIMIT"
    | "BLOCKED_DAILY_LIMIT"
    | "HELD_24H"
    | "EXECUTE_IMMEDIATELY";
}

function PolicySimulatorCard({ suggestedAddress }: { suggestedAddress: string }) {
  const [address, setAddress] = useState(suggestedAddress);
  const [amountUsdc, setAmountUsdc] = useState("25");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sim, setSim] = useState<PolicySimResponse | null>(null);

  async function handleSimulate(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/demo/testnet-sandbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "simulate_policy",
          address,
          amountUsdc: Number(amountUsdc),
        }),
      });
      const data = (await res.json()) as PolicySimResponse;
      if (!res.ok || !data.ok) {
        setError(data.error || "Simulation failed.");
        return;
      }
      setSim(data);
    } catch {
      setError("Network error while simulating policy.");
    } finally {
      setLoading(false);
    }
  }

  const badgeStyles: Record<PolicySimResponse["outcome"], string> = {
    EXECUTE_IMMEDIATELY: "bg-emerald-100 text-emerald-900 border-emerald-300",
    HELD_24H: "bg-amber-100 text-amber-900 border-amber-300",
    BLOCKED_FROZEN: "bg-red-100 text-red-900 border-red-300",
    BLOCKED_SINGLE_LIMIT: "bg-red-100 text-red-900 border-red-300",
    BLOCKED_DAILY_LIMIT: "bg-red-100 text-red-900 border-red-300",
  };

  return (
    <section className="mt-6 rounded-3xl border border-ink-900/10 bg-white/90 p-6 shadow-xs">
      <h2 className="text-base font-semibold text-ink-900">
        Live On-Chain tella-policy Simulator (Testnet)
      </h2>
      <p className="mt-0.5 text-xs text-ink-600">
        Run a read-only Soroban <code>simulateTransaction</code> against Testnet{" "}
        <code>tella-policy</code> to inspect any <code>G...</code> account&apos;s{" "}
        <code>SpendPolicy</code> caps, freeze state, and predicted send outcome.
      </p>

      <form onSubmit={handleSimulate} className="mt-4 grid gap-3 sm:grid-cols-3">
        <input
          type="text"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="G... Stellar address"
          spellCheck={false}
          required
          className="sm:col-span-2 rounded-xl border border-ink-900/15 bg-surface-50 px-3.5 py-2.5 font-mono text-xs text-ink-900"
        />
        <div className="flex gap-2">
          <input
            type="number"
            step="0.01"
            min="0.01"
            value={amountUsdc}
            onChange={(e) => setAmountUsdc(e.target.value)}
            placeholder="USDC"
            required
            className="w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3 py-2.5 text-xs text-ink-900"
          />
          <button
            type="submit"
            disabled={loading}
            className="shrink-0 rounded-xl bg-ink-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-ink-800 disabled:opacity-50"
          >
            {loading ? "Simulating..." : "Simulate"}
          </button>
        </div>
      </form>

      {error && <p className="mt-2 text-xs font-medium text-red-600">{error}</p>}

      {sim && (
        <div className="mt-4 space-y-3 rounded-2xl border border-ink-900/10 bg-surface-50 p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-ink-700">Predicted Outcome</span>
            <span
              className={`rounded-full border px-2.5 py-0.5 font-semibold ${badgeStyles[sim.outcome]}`}
            >
              {sim.outcome}
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-4">
            <div>
              <span className="text-ink-500">is_frozen:</span>{" "}
              <strong>{sim.isFrozen ? "true" : "false"}</strong>
            </div>
            <div>
              <span className="text-ink-500">max_single:</span>{" "}
              <strong>
                {sim.policy.maxSingleUsdc > 0
                  ? `${sim.policy.maxSingleUsdc} USDC`
                  : "Unlimited"}
              </strong>
            </div>
            <div>
              <span className="text-ink-500">daily_limit:</span>{" "}
              <strong>
                {sim.policy.dailyLimitUsdc > 0
                  ? `${sim.policy.dailyLimitUsdc} USDC`
                  : "Unlimited"}
              </strong>
            </div>
            <div>
              <span className="text-ink-500">hold_threshold:</span>{" "}
              <strong>
                {sim.policy.holdThresholdUsdc > 0
                  ? `${sim.policy.holdThresholdUsdc} USDC`
                  : "Disabled"}
              </strong>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

interface WalkthroughResponse {
  ok: boolean;
  error?: string;
  latestLedger: number;
  handle: string;
  muxedId: string;
  muxedAddress: string;
  routerContractId: string;
  route: string | null;
  virtualBalanceStroops: string;
  explorerRouterUrl: string;
  smokeTxHash: string | null;
  explorerSmokeTxUrl: string | null;
}

function MuxedWalkthroughCard({ defaultHandle }: { defaultHandle: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [walk, setWalk] = useState<WalkthroughResponse | null>(null);

  async function runWalkthrough() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/demo/testnet-sandbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "muxed_walkthrough",
          handle: defaultHandle || "@judge_demo",
        }),
      });
      const data = (await res.json()) as WalkthroughResponse;
      if (!res.ok || !data.ok) {
        setError(data.error || "Walkthrough failed.");
        return;
      }
      setWalk(data);
    } catch {
      setError("Network error while running walkthrough.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="mt-6 rounded-3xl border border-ink-900/10 bg-white/90 p-6 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink-900">
            1-Click Testnet USDC SAC Muxed Deposit Walkthrough
          </h2>
          <p className="mt-0.5 text-xs text-ink-600">
            Inspect live on-chain <code>get_route</code> &amp;{" "}
            <code>get_virtual_balance</code> state on Testnet{" "}
            <code>TellaDepositRouter</code> for your handle&apos;s{" "}
            <code>muxed_id</code>.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={runWalkthrough}
          className="rounded-xl bg-ink-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-ink-800 disabled:opacity-50"
        >
          {loading ? "Querying Testnet RPC..." : "Run 1-Click Walkthrough"}
        </button>
      </div>

      {error && <p className="mt-3 text-xs font-medium text-red-600">{error}</p>}

      {walk && (
        <div className="mt-4 space-y-2.5 rounded-2xl border border-ink-900/10 bg-surface-50 p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-ink-900">
              1. Derived CAP-0084 Address ({walk.handle})
            </span>
            <span className="font-mono text-ink-500">
              Ledger #{walk.latestLedger}
            </span>
          </div>
          <p className="break-all font-mono text-[11px] text-ink-700">
            {walk.muxedAddress} (muxed_id={walk.muxedId})
          </p>

          <div className="grid gap-2 pt-2 sm:grid-cols-2">
            <div>
              <span className="text-ink-500">2. On-chain get_route:</span>{" "}
              <strong className="font-mono">
                {walk.route ?? "Unregistered (zero-reserve virtual balance mode)"}
              </strong>
            </div>
            <div>
              <span className="text-ink-500">3. On-chain get_virtual_balance:</span>{" "}
              <strong className="font-mono">
                {(Number(walk.virtualBalanceStroops) / 10_000_000).toFixed(2)} USDC
              </strong>
            </div>
          </div>

          <div className="flex flex-wrap gap-4 pt-2">
            <a
              href={walk.explorerRouterUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-blue-700 hover:underline"
            >
              Inspect TellaDepositRouter on Stellar Expert ↗
            </a>
            {walk.explorerSmokeTxUrl && walk.smokeTxHash && (
              <a
                href={walk.explorerSmokeTxUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-blue-700 hover:underline"
              >
                RouteRegistered Smoke Tx ({walk.smokeTxHash.slice(0, 8)}…) ↗
              </a>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function ContractPill({
  label,
  id,
  href,
  sub,
}: {
  label: string;
  id: string;
  href?: string;
  sub: string;
}) {
  return (
    <div className="rounded-2xl border border-ink-900/10 bg-surface-50/80 p-3.5">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
        {label}
      </p>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1 block truncate font-mono text-xs font-semibold text-blue-700 hover:underline"
          title={id}
        >
          {id} ↗
        </a>
      ) : (
        <p className="mt-1 truncate font-mono text-xs font-semibold text-ink-800">
          {id}
        </p>
      )}
      <p className="mt-1 text-[11px] text-ink-600">{sub}</p>
    </div>
  );
}
