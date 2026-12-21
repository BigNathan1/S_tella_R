import { NextResponse } from "next/server";
import { StrKey } from "@stellar/stellar-sdk";
import {
  X402_VERSION,
  buildX402PaymentRequirements,
  parseX402PaymentHeader,
  signPolicyCheckResponse,
  verifyX402PaymentReceipt,
} from "@/lib/x402/stellar-verifier";

export const dynamic = "force-dynamic";

async function handlePolicyCheck(request: Request, address: string | null) {
  if (!address || !StrKey.isValidEd25519PublicKey(address)) {
    return NextResponse.json(
      { error: "Provide a valid Stellar G... account address." },
      { status: 400 },
    );
  }

  const requirements = buildX402PaymentRequirements({
    resource: request.url,
  });

  const paymentHeader =
    request.headers.get("x-payment") ??
    request.headers.get("payment-signature");

  if (!paymentHeader) {
    const body = {
      x402Version: X402_VERSION,
      error: "Payment Required",
      accepts: [requirements],
    };
    const encoded = Buffer.from(JSON.stringify(body), "utf8").toString("base64");
    return NextResponse.json(body, {
      status: 402,
      headers: {
        "X-PAYMENT-REQUIRED": encoded,
        "Cache-Control": "no-store",
      },
    });
  }

  let receipt;
  try {
    receipt = parseX402PaymentHeader(paymentHeader);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid X-PAYMENT header" },
      { status: 400 },
    );
  }

  const verified = await verifyX402PaymentReceipt(receipt, requirements);
  if (!verified.ok) {
    const status = verified.code === "REPLAY_DETECTED" ? 409 : 402;
    return NextResponse.json(
      {
        error: verified.error,
        code: verified.code,
        accepts: [requirements],
      },
      { status },
    );
  }

  const payload = {
    ok: true,
    address,
    network: requirements.network,
    checkedAt: new Date().toISOString(),
    policy: {
      contractStandard: "SEP-41 / TellaPolicyContract",
      usdcSacContractId: requirements.extra.sacContractId,
      usdcClassicIssuer: requirements.extra.classicIssuer,
      timelockProtected: true,
      guardianFreezeSupported: true,
    },
    sponsorReserveQuote: {
      baseReserveXlm: "1.5",
      usdcTrustlineReserveXlm: "0.5",
      estimatedFeeStroops: "1000",
      sponsoredOnboardingAvailable: true,
    },
    receipt: {
      txHash: receipt.txHash,
      ledger: verified.ledger ?? null,
      amountStroops: receipt.amount,
      asset: receipt.asset,
    },
  };

  const signature = signPolicyCheckResponse(payload);
  const paymentResponse = Buffer.from(
    JSON.stringify({ settled: true, txHash: receipt.txHash, network: receipt.network }),
    "utf8",
  ).toString("base64");

  return NextResponse.json(
    { ...payload, signature },
    {
      status: 200,
      headers: {
        "X-PAYMENT-RESPONSE": paymentResponse,
        "X-TELLA-SIGNATURE": signature,
        "Cache-Control": "no-store",
      },
    },
  );
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  return handlePolicyCheck(request, searchParams.get("address"));
}

export async function POST(request: Request) {
  let address: string | null = null;
  try {
    const body = (await request.json()) as { address?: string };
    address = typeof body?.address === "string" ? body.address.trim() : null;
  } catch {
    address = null;
  }
  return handlePolicyCheck(request, address);
}
