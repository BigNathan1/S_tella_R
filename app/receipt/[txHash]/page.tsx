import type { Metadata } from "next";
import { Horizon } from "@stellar/stellar-sdk";
import { explorerTxUrl, horizonUrl, isMainnet } from "@/lib/wallet/network";

export const dynamic = "force-dynamic";

const TX_HASH_RE = /^[0-9a-f]{64}$/i;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ txHash: string }>;
}): Promise<Metadata> {
  const { txHash } = await params;
  const shortHash = TX_HASH_RE.test(txHash)
    ? `${txHash.slice(0, 8)}…${txHash.slice(-6)}`
    : "Receipt";
  const title = `Stellar Payment Receipt (${shortHash}) · Tella`;
  const description =
    "Verified read-only Stellar USDC payment receipt on Tella Stellar.";

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "website",
      siteName: "Tella Stellar",
    },
    twitter: {
      card: "summary",
      title,
      description,
    },
  };
}

interface ReceiptDetails {
  hash: string;
  successful: boolean;
  ledger: number;
  createdAt: string;
  sourceAccount: string;
  feeCharged: string;
  operationCount: number;
}

async function fetchReceipt(txHash: string): Promise<ReceiptDetails | null> {
  try {
    const server = new Horizon.Server(horizonUrl());
    const tx = await server.transactions().transaction(txHash).call();
    return {
      hash: tx.hash,
      successful: tx.successful,
      ledger: tx.ledger_attr,
      createdAt: tx.created_at,
      sourceAccount: tx.source_account,
      feeCharged: String(tx.fee_charged),
      operationCount: tx.operation_count,
    };
  } catch {
    return null;
  }
}

export default async function PublicReceiptPage({
  params,
}: {
  params: Promise<{ txHash: string }>;
}) {
  const { txHash } = await params;
  const cleanHash = txHash.trim();

  if (!TX_HASH_RE.test(cleanHash)) {
    return (
      <main className="mx-auto max-w-lg px-5 py-16 text-center">
        <div className="rounded-3xl border border-ink-200/70 bg-surface-0 p-8 shadow-card">
          <h1 className="font-display text-2xl text-ink-900">
            Invalid transaction hash
          </h1>
          <p className="mt-2 text-sm text-ink-500">
            Stellar transaction hashes must be 64 hexadecimal characters.
          </p>
        </div>
      </main>
    );
  }

  const receipt = await fetchReceipt(cleanHash);
  const expertUrl = explorerTxUrl(cleanHash);
  const networkLabel = isMainnet() ? "Stellar Mainnet" : "Stellar Testnet";

  return (
    <main className="mx-auto max-w-lg px-5 py-12">
      <div className="rounded-3xl border border-ink-200/70 bg-surface-0 p-7 shadow-card space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-ink-400">
              {networkLabel}
            </p>
            <h1 className="mt-1 font-display text-2xl text-ink-900">
              Payment Receipt
            </h1>
          </div>
          {receipt && (
            <span
              className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                receipt.successful
                  ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                  : "border-red-300 bg-red-50 text-red-900"
              }`}
            >
              {receipt.successful ? "Confirmed" : "Failed"}
            </span>
          )}
        </div>

        {!receipt ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            Transaction not found on {networkLabel} yet. Check the hash or view
            it directly on Stellar Expert below.
          </div>
        ) : (
          <dl className="divide-y divide-ink-200/60 text-sm">
            <div className="flex justify-between py-2.5">
              <dt className="text-ink-500">Ledger</dt>
              <dd className="font-mono font-medium text-ink-900">
                #{receipt.ledger}
              </dd>
            </div>
            <div className="flex justify-between py-2.5">
              <dt className="text-ink-500">Timestamp</dt>
              <dd className="text-ink-900">
                {new Date(receipt.createdAt).toLocaleString()}
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2.5">
              <dt className="text-ink-500 shrink-0">Source Account</dt>
              <dd className="font-mono text-xs text-ink-900 truncate">
                {receipt.sourceAccount}
              </dd>
            </div>
            <div className="flex justify-between py-2.5">
              <dt className="text-ink-500">Operations</dt>
              <dd className="font-mono text-ink-900">{receipt.operationCount}</dd>
            </div>
            <div className="flex justify-between py-2.5">
              <dt className="text-ink-500">Fee Charged</dt>
              <dd className="font-mono text-ink-900">
                {receipt.feeCharged} stroops
              </dd>
            </div>
          </dl>
        )}

        <div className="rounded-2xl bg-surface-50 p-3.5">
          <p className="text-[11px] font-medium uppercase tracking-wider text-ink-400">
            Transaction Hash
          </p>
          <p className="mt-1 break-all font-mono text-xs text-ink-800">
            {cleanHash}
          </p>
        </div>

        <a
          href={expertUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="block w-full rounded-2xl bg-ink-900 px-5 py-3.5 text-center text-sm font-semibold text-white hover:bg-ink-800"
        >
          Verify on Stellar Expert ↗
        </a>
      </div>
    </main>
  );
}
