import { ImageResponse } from "next/og";
import { StrKey } from "@stellar/stellar-sdk";
import { isValidMuxedContractAddress } from "@/lib/wallet/muxed-deposit";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const address = (searchParams.get("address") || "").trim();
  const label = (searchParams.get("label") || "Stellar USDC Deposit").trim().slice(0, 48);

  if (
    !StrKey.isValidEd25519PublicKey(address) &&
    !isValidMuxedContractAddress(address)
  ) {
    return new Response("Invalid Stellar G... or W... address", { status: 400 });
  }

  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&margin=12&data=${encodeURIComponent(
    `web+stellar:pay?destination=${address}&asset_code=USDC`,
  )}`;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#0b1220",
          color: "#ffffff",
          padding: 40,
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ fontSize: 22, opacity: 0.8, marginBottom: 16 }}>
          {label}
        </div>
        <div
          style={{
            backgroundColor: "#ffffff",
            padding: 20,
            borderRadius: 24,
            display: "flex",
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qrUrl} width={280} height={280} alt="Stellar USDC QR" />
        </div>
        <div
          style={{
            marginTop: 20,
            fontSize: 16,
            fontFamily: "monospace",
            color: "#93c5fd",
            textAlign: "center",
            maxWidth: 520,
            wordBreak: "break-all",
          }}
        >
          {address}
        </div>
      </div>
    ),
    { width: 640, height: 640 },
  );
}
