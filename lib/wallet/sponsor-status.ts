import { Horizon, Keypair } from "@stellar/stellar-sdk";
import { horizonUrl } from "@/lib/wallet/network";

export const SPONSOR_LOW_XLM_THRESHOLD = 15;

export interface SponsorXlmStatus {
  configured: boolean;
  publicKey: string | null;
  xlmBalance: number | null;
  lowBalance: boolean;
  thresholdXlm: number;
}

/**
 * Queries the active Stellar sponsor account's native XLM balance via Horizon.
 * Never exposes `STELLAR_SPONSOR_SECRET_KEY` and degrades gracefully if unset or unreachable.
 */
export async function getSponsorXlmStatus(): Promise<SponsorXlmStatus> {
  const secret = process.env.STELLAR_SPONSOR_SECRET_KEY?.trim();
  if (!secret) {
    return {
      configured: false,
      publicKey: null,
      xlmBalance: null,
      lowBalance: false,
      thresholdXlm: SPONSOR_LOW_XLM_THRESHOLD,
    };
  }

  let publicKey: string;
  try {
    publicKey = Keypair.fromSecret(secret).publicKey();
  } catch {
    return {
      configured: false,
      publicKey: null,
      xlmBalance: null,
      lowBalance: false,
      thresholdXlm: SPONSOR_LOW_XLM_THRESHOLD,
    };
  }

  try {
    const server = new Horizon.Server(horizonUrl());
    const account = await server.loadAccount(publicKey);
    const native = account.balances.find((b) => b.asset_type === "native");
    const xlmBalance = native ? Number(native.balance) : 0;
    return {
      configured: true,
      publicKey,
      xlmBalance: Number.isFinite(xlmBalance) ? xlmBalance : 0,
      lowBalance: Number.isFinite(xlmBalance) && xlmBalance < SPONSOR_LOW_XLM_THRESHOLD,
      thresholdXlm: SPONSOR_LOW_XLM_THRESHOLD,
    };
  } catch {
    return {
      configured: true,
      publicKey,
      xlmBalance: null,
      lowBalance: false,
      thresholdXlm: SPONSOR_LOW_XLM_THRESHOLD,
    };
  }
}
