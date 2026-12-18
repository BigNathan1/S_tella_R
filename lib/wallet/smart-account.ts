/**
 * OpenZeppelin Relayer Channels client & CAP-51 passkey smart-account adapter.
 *
 * Replaces deprecated Launchtube with the 2026 Stellar standard:
 * OpenZeppelin Relayer (`@openzeppelin/relayer-plugin-channels`) for
 * fee-sponsored / gasless Soroban contract transactions, paired with
 * `smart-account-kit` (OpenZeppelin context rules + `secp256r1` passkeys).
 */

export interface OzRelayerConfig {
  url: string;
  apiKey: string;
}

export interface RelayedTxResponse {
  transactionId: string;
  hash: string;
  status: string;
}

export function getOzRelayerConfig(): OzRelayerConfig | null {
  const url = process.env.OZ_RELAYER_URL?.trim();
  const apiKey = process.env.OZ_RELAYER_API_KEY?.trim();
  if (!url || !apiKey) return null;
  return { url: url.replace(/\/$/, ""), apiKey };
}

export function isOzRelayerConfigured(): boolean {
  return getOzRelayerConfig() !== null;
}

/**
 * Submits a signed Soroban authorization / transaction XDR to an OpenZeppelin
 * Relayer Channels endpoint for gasless fee-sponsored submission on Stellar.
 */
export async function submitViaOzRelayer({
  xdr,
  funcXdr,
  authEntriesXdr,
  fetchImpl = fetch,
}: {
  xdr?: string;
  funcXdr?: string;
  authEntriesXdr?: string[];
  fetchImpl?: typeof fetch;
}): Promise<RelayedTxResponse> {
  const cfg = getOzRelayerConfig();
  if (!cfg) {
    throw new Error(
      "OpenZeppelin Relayer is not configured (set OZ_RELAYER_URL and OZ_RELAYER_API_KEY)",
    );
  }
  if (!xdr && !funcXdr) {
    throw new Error("submitViaOzRelayer requires either `xdr` or `funcXdr`");
  }

  const payload = xdr
    ? { xdr }
    : { func: funcXdr, auth: authEntriesXdr ?? [] };

  const res = await fetchImpl(`${cfg.url}/api/v1/relayers/stellar/transactions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`OpenZeppelin Relayer failed (HTTP ${res.status}): ${text}`);
  }

  const body = (await res.json()) as {
    id?: string;
    transactionId?: string;
    hash?: string;
    status?: string;
  };
  return {
    transactionId: body.transactionId ?? body.id ?? "",
    hash: body.hash ?? "",
    status: body.status ?? "submitted",
  };
}

const SECP256R1_N = BigInt(
  "0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551",
);
const SECP256R1_HALF_N = SECP256R1_N >> BigInt(1);

/**
 * Converts a WebAuthn ASN.1 DER ECDSA P-256 signature into a low-S 64-byte
 * compact `(r || s)` signature required by Stellar CAP-51 `secp256r1_verify`.
 */
export function derToCompactSecp256r1(derSig: Uint8Array): Uint8Array {
  if (derSig.length < 8 || derSig[0] !== 0x30) {
    throw new Error("Invalid ASN.1 DER ECDSA signature");
  }
  let offset = 2;
  if (derSig[1] & 0x80) {
    offset = 2 + (derSig[1] & 0x7f);
  }
  if (derSig[offset] !== 0x02) throw new Error("Expected INTEGER tag for r");
  const rLen = derSig[offset + 1];
  const rBytes = derSig.subarray(offset + 2, offset + 2 + rLen);
  offset += 2 + rLen;

  if (derSig[offset] !== 0x02) throw new Error("Expected INTEGER tag for s");
  const sLen = derSig[offset + 1];
  const sBytes = derSig.subarray(offset + 2, offset + 2 + sLen);

  let sVal = BigInt("0x" + Buffer.from(sBytes).toString("hex"));
  if (sVal > SECP256R1_HALF_N) {
    sVal = SECP256R1_N - sVal;
  }

  const out = new Uint8Array(64);
  const rNorm = Buffer.from(rBytes).subarray(Math.max(0, rBytes.length - 32));
  out.set(rNorm, 32 - rNorm.length);
  const sHex = sVal.toString(16).padStart(64, "0");
  out.set(Buffer.from(sHex, "hex"), 32);
  return out;
}

export interface Cap51AuthPayload {
  smartAccountId: string;
  networkPassphrase: string;
  signatureExpirationLedger: number;
  challengeBase64Url: string;
}

/**
 * Builds a deterministic CAP-51 WebAuthn challenge over a Soroban authorization
 * preimage so the browser passkey signs a real on-chain authorization payload.
 */
export function buildCap51AuthChallenge(params: {
  smartAccountId: string;
  networkPassphrase: string;
  authEntryPreimageXdr: string;
  signatureExpirationLedger: number;
}): Cap51AuthPayload {
  const preimage = Buffer.from(params.authEntryPreimageXdr, "base64");
  const challengeBase64Url = preimage.toString("base64url");
  return {
    smartAccountId: params.smartAccountId,
    networkPassphrase: params.networkPassphrase,
    signatureExpirationLedger: params.signatureExpirationLedger,
    challengeBase64Url,
  };
}
