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

// NIST P-256 (secp256r1) parameters per FIPS 186-5 / Stellar CAP-0051.
const P256_FIELD_PRIME = BigInt(
  "0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff",
);
const P256_CURVE_B = BigInt(
  "0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b",
);
export const P256_CURVE_ORDER = BigInt(
  "0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551",
);
export const P256_HALF_ORDER = P256_CURVE_ORDER >> BigInt(1);

function bytesToBigInt(bytes: Uint8Array): bigint {
  let acc = BigInt(0);
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << BigInt(8)) | BigInt(bytes[i]);
  }
  return acc;
}

function bigIntToFixedBytes(value: bigint, byteLength: number): Uint8Array {
  const out = new Uint8Array(byteLength);
  let rem = value;
  const mask = BigInt(0xff);
  const shift = BigInt(8);
  for (let i = byteLength - 1; i >= 0; i--) {
    out[i] = Number(rem & mask);
    rem >>= shift;
  }
  if (rem !== BigInt(0)) {
    throw new Error("Scalar exceeds target fixed byte length");
  }
  return out;
}

function modField(n: bigint): bigint {
  const r = n % P256_FIELD_PRIME;
  return r < BigInt(0) ? r + P256_FIELD_PRIME : r;
}

function assertValidP256Point(xBytes: Uint8Array, yBytes: Uint8Array): void {
  if (xBytes.length !== 32 || yBytes.length !== 32) {
    throw new Error("P-256 affine coordinates must each be 32 bytes");
  }
  const x = bytesToBigInt(xBytes);
  const y = bytesToBigInt(yBytes);
  if (
    x <= BigInt(0) ||
    x >= P256_FIELD_PRIME ||
    y <= BigInt(0) ||
    y >= P256_FIELD_PRIME
  ) {
    throw new Error("P-256 public key coordinate out of field range");
  }
  const lhs = modField(y * y);
  const x2 = modField(x * x);
  const x3 = modField(x2 * x);
  const rhs = modField(x3 - BigInt(3) * x + P256_CURVE_B);
  if (lhs !== rhs) {
    throw new Error("Point does not lie on the NIST P-256 (secp256r1) curve");
  }
}

function readDerPositiveInteger(
  buf: Uint8Array,
  offset: number,
): { value: bigint; nextOffset: number } {
  if (offset + 2 > buf.length || buf[offset] !== 0x02) {
    throw new Error("Invalid DER signature: expected INTEGER tag (0x02)");
  }
  const len = buf[offset + 1];
  if (len === 0 || len > 33 || offset + 2 + len > buf.length) {
    throw new Error("Invalid DER signature: out-of-bounds INTEGER length");
  }
  const slice = buf.subarray(offset + 2, offset + 2 + len);
  if ((slice[0] & 0x80) !== 0) {
    throw new Error("Invalid DER signature: negative INTEGER");
  }
  if (slice[0] === 0x00 && (slice.length === 1 || (slice[1] & 0x80) === 0)) {
    throw new Error("Invalid DER signature: non-minimal INTEGER zero padding");
  }
  return {
    value: bytesToBigInt(slice),
    nextOffset: offset + 2 + len,
  };
}

/**
 * Converts a WebAuthn ASN.1 DER-encoded ECDSA P-256 signature into the 64-byte
 * compact `(r || s)` representation with canonical low-S normalization required
 * by Stellar Protocol 30 / CAP-0051 `secp256r1_verify`.
 */
export function derToCompactP256Signature(der: Uint8Array): Uint8Array {
  if (der.length < 8 || der.length > 72 || der[0] !== 0x30) {
    throw new Error("Invalid DER signature: expected SEQUENCE tag (0x30)");
  }
  const seqLen = der[1];
  if ((seqLen & 0x80) !== 0 || seqLen + 2 !== der.length) {
    throw new Error("Invalid DER signature: SEQUENCE length mismatch");
  }

  const rParsed = readDerPositiveInteger(der, 2);
  const sParsed = readDerPositiveInteger(der, rParsed.nextOffset);
  if (sParsed.nextOffset !== der.length) {
    throw new Error("Invalid DER signature: unexpected trailing bytes");
  }

  const r = rParsed.value;
  let s = sParsed.value;
  if (
    r <= BigInt(0) ||
    r >= P256_CURVE_ORDER ||
    s <= BigInt(0) ||
    s >= P256_CURVE_ORDER
  ) {
    throw new Error("Invalid P-256 signature scalar: out of [1, n - 1] range");
  }

  if (s > P256_HALF_ORDER) {
    s = P256_CURVE_ORDER - s;
  }

  const out = new Uint8Array(64);
  out.set(bigIntToFixedBytes(r, 32), 0);
  out.set(bigIntToFixedBytes(s, 32), 32);
  return out;
}

function readCborHead(
  buf: Uint8Array,
  offset: number,
): { major: number; argument: number; nextOffset: number } {
  if (offset >= buf.length) {
    throw new Error("Truncated COSE CBOR public key");
  }
  const initial = buf[offset];
  const major = initial >> 5;
  const info = initial & 0x1f;
  if (info < 24) {
    return { major, argument: info, nextOffset: offset + 1 };
  }
  if (info === 24) {
    if (offset + 2 > buf.length) throw new Error("Truncated CBOR uint8");
    return { major, argument: buf[offset + 1], nextOffset: offset + 2 };
  }
  if (info === 25) {
    if (offset + 3 > buf.length) throw new Error("Truncated CBOR uint16");
    return {
      major,
      argument: (buf[offset + 1] << 8) | buf[offset + 2],
      nextOffset: offset + 3,
    };
  }
  throw new Error("Unsupported CBOR integer width in COSE public key");
}

function skipCborItem(buf: Uint8Array, offset: number): number {
  const head = readCborHead(buf, offset);
  if (head.major === 0 || head.major === 1 || head.major === 7) {
    return head.nextOffset;
  }
  if (head.major === 2 || head.major === 3) {
    if (head.nextOffset + head.argument > buf.length) {
      throw new Error("Truncated CBOR byte/text string in COSE public key");
    }
    return head.nextOffset + head.argument;
  }
  if (head.major === 4) {
    let cur = head.nextOffset;
    for (let i = 0; i < head.argument; i++) cur = skipCborItem(buf, cur);
    return cur;
  }
  if (head.major === 5) {
    let cur = head.nextOffset;
    for (let i = 0; i < head.argument; i++) {
      cur = skipCborItem(buf, cur);
      cur = skipCborItem(buf, cur);
    }
    return cur;
  }
  throw new Error("Unsupported CBOR major type in COSE public key");
}

/**
 * Extracts and curve-validates an uncompressed 65-byte (`0x04 || x || y`)
 * secp256r1 public key from either a COSE_Key WebAuthn attestation payload or
 * an existing 65-byte SEC1 uncompressed public key.
 */
export function extractUncompressedP256PublicKey(
  coseOrSec1: Uint8Array,
): Uint8Array {
  if (coseOrSec1.length === 65 && coseOrSec1[0] === 0x04) {
    const x = coseOrSec1.subarray(1, 33);
    const y = coseOrSec1.subarray(33, 65);
    assertValidP256Point(x, y);
    const copy = new Uint8Array(65);
    copy.set(coseOrSec1);
    return copy;
  }

  const mapHead = readCborHead(coseOrSec1, 0);
  if (mapHead.major !== 5) {
    throw new Error("Invalid COSE public key: expected CBOR map");
  }

  let cursor = mapHead.nextOffset;
  let kty: number | undefined;
  let alg: number | undefined;
  let crv: number | undefined;
  let xBytes: Uint8Array | undefined;
  let yBytes: Uint8Array | undefined;

  for (let i = 0; i < mapHead.argument; i++) {
    const keyHead = readCborHead(coseOrSec1, cursor);
    if (keyHead.major !== 0 && keyHead.major !== 1) {
      throw new Error("Invalid COSE public key: non-integer CBOR map label");
    }
    const label =
      keyHead.major === 0 ? keyHead.argument : -1 - keyHead.argument;
    cursor = keyHead.nextOffset;

    if (label === 1 || label === 3 || label === -1) {
      const valHead = readCborHead(coseOrSec1, cursor);
      if (valHead.major !== 0 && valHead.major !== 1) {
        throw new Error("Invalid COSE public key: expected integer parameter");
      }
      const val =
        valHead.major === 0 ? valHead.argument : -1 - valHead.argument;
      cursor = valHead.nextOffset;
      if (label === 1) kty = val;
      else if (label === 3) alg = val;
      else crv = val;
    } else if (label === -2 || label === -3) {
      const valHead = readCborHead(coseOrSec1, cursor);
      if (valHead.major !== 2) {
        throw new Error("Invalid COSE public key: coordinate must be bstr");
      }
      const end = valHead.nextOffset + valHead.argument;
      if (end > coseOrSec1.length) {
        throw new Error("Truncated COSE coordinate byte string");
      }
      const slice = coseOrSec1.subarray(valHead.nextOffset, end);
      cursor = end;
      if (label === -2) xBytes = slice;
      else yBytes = slice;
    } else {
      cursor = skipCborItem(coseOrSec1, cursor);
    }
  }

  if (cursor !== coseOrSec1.length) {
    throw new Error("Invalid COSE public key: unexpected trailing bytes");
  }
  if (kty !== 2) {
    throw new Error(`Unsupported COSE key type (expected EC2=2, got ${kty})`);
  }
  if (alg !== undefined && alg !== -7) {
    throw new Error(`Unsupported COSE algorithm (expected ES256=-7, got ${alg})`);
  }
  if (crv !== 1) {
    throw new Error(`Unsupported COSE EC2 curve (expected P-256=1, got ${crv})`);
  }
  if (!xBytes || !yBytes) {
    throw new Error("COSE EC2 public key missing x or y coordinate");
  }

  assertValidP256Point(xBytes, yBytes);
  const out = new Uint8Array(65);
  out[0] = 0x04;
  out.set(xBytes, 1);
  out.set(yBytes, 33);
  return out;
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
