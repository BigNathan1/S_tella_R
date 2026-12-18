import { createHmac } from "node:crypto";
import { StrKey, rpc } from "@stellar/stellar-sdk";
import { isMainnet, stellarRpcUrl } from "@/lib/wallet/network";

/**
 * HTTP 402 (x402) machine-payable Stellar Circle USDC SAC payment verifier.
 *
 * Strictly separates the classic Circle USDC issuer (`G...`) from the
 * Soroban SEP-41 Stellar Asset Contract (`C...`) per CAIP-2 (`stellar:pubnet` / `stellar:testnet`).
 */

export const X402_VERSION = 1;

export const STELLAR_USDC_CONSTANTS = {
  pubnet: {
    caip2: "stellar:pubnet",
    classicIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    sacContractId: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
  },
  testnet: {
    caip2: "stellar:testnet",
    classicIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    sacContractId: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  },
} as const;

export type StellarCaip2Network = "stellar:pubnet" | "stellar:testnet";

export interface X402PaymentRequirements {
  x402Version: number;
  scheme: "exact";
  network: StellarCaip2Network;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: string;
  maxTimeoutSeconds: number;
  asset: string;
  extra: {
    assetCode: "USDC";
    decimals: 7;
    classicIssuer: string;
    sacContractId: string;
  };
}

export interface X402PaymentReceipt {
  txHash: string;
  network: StellarCaip2Network;
  asset: string;
  amount: string;
  payer?: string;
}

export interface ReplayStore {
  has(txHash: string): boolean | Promise<boolean>;
  markUsed(txHash: string): void | Promise<void>;
}

export class InMemoryReplayStore implements ReplayStore {
  private readonly used = new Set<string>();

  has(txHash: string): boolean {
    return this.used.has(txHash.toLowerCase());
  }

  markUsed(txHash: string): void {
    this.used.add(txHash.toLowerCase());
  }
}

export const defaultReplayStore = new InMemoryReplayStore();

const HEX_64_RE = /^[0-9a-f]{64}$/i;

export function getActiveStellarX402Network(override?: StellarCaip2Network): {
  caip2: StellarCaip2Network;
  classicIssuer: string;
  sacContractId: string;
} {
  if (override === "stellar:pubnet") return STELLAR_USDC_CONSTANTS.pubnet;
  if (override === "stellar:testnet") return STELLAR_USDC_CONSTANTS.testnet;
  return isMainnet() ? STELLAR_USDC_CONSTANTS.pubnet : STELLAR_USDC_CONSTANTS.testnet;
}

export function buildX402PaymentRequirements(params: {
  resource: string;
  description?: string;
  maxAmountRequired?: string;
  payTo?: string;
  network?: StellarCaip2Network;
}): X402PaymentRequirements {
  const net = getActiveStellarX402Network(params.network);
  const payTo =
    params.payTo?.trim() ||
    process.env.X402_PAY_TO_ADDRESS?.trim() ||
    net.classicIssuer;

  return {
    x402Version: X402_VERSION,
    scheme: "exact",
    network: net.caip2,
    maxAmountRequired: params.maxAmountRequired ?? "100000", // 0.01 USDC (7 decimals)
    resource: params.resource,
    description:
      params.description ??
      "Tella agentic wallet policy posture & sponsor-reserve verification (settled in Circle USDC SAC)",
    mimeType: "application/json",
    payTo,
    maxTimeoutSeconds: 60,
    asset: net.sacContractId,
    extra: {
      assetCode: "USDC",
      decimals: 7,
      classicIssuer: net.classicIssuer,
      sacContractId: net.sacContractId,
    },
  };
}

export function parseX402PaymentHeader(rawHeader: string): X402PaymentReceipt {
  const trimmed = rawHeader.trim();
  if (!trimmed) {
    throw new Error("Empty X-PAYMENT header");
  }

  let decoded: unknown;
  try {
    const jsonStr = trimmed.startsWith("{")
      ? trimmed
      : Buffer.from(trimmed, "base64").toString("utf8");
    decoded = JSON.parse(jsonStr);
  } catch {
    throw new Error("Malformed X-PAYMENT header (expected JSON or base64 JSON)");
  }

  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    throw new Error("X-PAYMENT payload must be a JSON object");
  }

  const obj = decoded as Record<string, unknown>;
  const txHash = typeof obj.txHash === "string" ? obj.txHash.trim() : "";
  const network = typeof obj.network === "string" ? obj.network.trim() : "";
  const asset = typeof obj.asset === "string" ? obj.asset.trim() : "";
  const amount = typeof obj.amount === "string" ? obj.amount.trim() : "";
  const payer = typeof obj.payer === "string" ? obj.payer.trim() : undefined;

  if (!HEX_64_RE.test(txHash)) {
    throw new Error("Invalid Stellar transaction hash in X-PAYMENT receipt");
  }
  if (network !== "stellar:pubnet" && network !== "stellar:testnet") {
    throw new Error(`Unsupported CAIP-2 network "${network}"`);
  }
  if (!StrKey.isValidContract(asset)) {
    throw new Error(`Invalid SEP-41 SAC contract asset "${asset}"`);
  }
  if (!/^\d+$/.test(amount) || BigInt(amount) <= BigInt(0)) {
    throw new Error(`Invalid payment amount "${amount}"`);
  }

  return { txHash, network, asset, amount, payer };
}

export interface TransactionSettlementResult {
  settled: boolean;
  ledger?: number;
  reason?: string;
}

export type TransactionFetcher = (
  txHash: string,
  network: StellarCaip2Network,
) => Promise<TransactionSettlementResult>;

async function defaultFetchTransaction(
  txHash: string,
): Promise<TransactionSettlementResult> {
  const server = new rpc.Server(stellarRpcUrl());
  const tx = await server.getTransaction(txHash);
  if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) {
    return { settled: true, ledger: tx.ledger };
  }
  return { settled: false, reason: `Transaction status: ${tx.status}` };
}

export interface VerificationResult {
  ok: boolean;
  code?:
    | "NETWORK_MISMATCH"
    | "ASSET_MISMATCH"
    | "INSUFFICIENT_AMOUNT"
    | "REPLAY_DETECTED"
    | "NOT_SETTLED";
  error?: string;
  ledger?: number;
}

export async function verifyX402PaymentReceipt(
  receipt: X402PaymentReceipt,
  requirements: X402PaymentRequirements,
  options: {
    replayStore?: ReplayStore;
    fetchTransaction?: TransactionFetcher;
  } = {},
): Promise<VerificationResult> {
  const replayStore = options.replayStore ?? defaultReplayStore;
  const fetchTx = options.fetchTransaction ?? defaultFetchTransaction;

  if (receipt.network !== requirements.network) {
    return {
      ok: false,
      code: "NETWORK_MISMATCH",
      error: `Expected network ${requirements.network}, got ${receipt.network}`,
    };
  }

  if (receipt.asset !== requirements.asset) {
    return {
      ok: false,
      code: "ASSET_MISMATCH",
      error: `Expected Circle USDC SAC ${requirements.asset}, got ${receipt.asset}`,
    };
  }

  if (BigInt(receipt.amount) < BigInt(requirements.maxAmountRequired)) {
    return {
      ok: false,
      code: "INSUFFICIENT_AMOUNT",
      error: `Payment ${receipt.amount} is below required ${requirements.maxAmountRequired} stroops`,
    };
  }

  if (await replayStore.has(receipt.txHash)) {
    return {
      ok: false,
      code: "REPLAY_DETECTED",
      error: "Payment receipt has already been redeemed",
    };
  }

  const settlement = await fetchTx(receipt.txHash, receipt.network);
  if (!settlement.settled) {
    return {
      ok: false,
      code: "NOT_SETTLED",
      error: settlement.reason ?? "Transaction is not settled on Stellar",
    };
  }

  await replayStore.markUsed(receipt.txHash);
  return { ok: true, ledger: settlement.ledger };
}

export function signPolicyCheckResponse(payload: unknown): string {
  const secret =
    process.env.X402_RESPONSE_SIGNING_KEY?.trim() ||
    "tella-x402-dev-signing-key";
  return createHmac("sha256", secret)
    .update(JSON.stringify(payload))
    .digest("hex");
}
