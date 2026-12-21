import type { AnchorTomlConfig } from "./sep10";

/**
 * SEP-24 Hosted Interactive Withdrawal / Deposit adapter for Stellar anchors.
 * Zero hardcoded FX rates — all quotes and payout rails come live from the anchor.
 */

export interface Sep24InteractiveResponse {
  type: "interactive_customer_info_needed";
  url: string;
  id: string;
}

export interface Sep24TransactionStatus {
  id: string;
  kind: "withdrawal" | "deposit";
  status: string;
  amount_in?: string;
  amount_out?: string;
  amount_fee?: string;
  withdraw_anchor_account?: string;
  withdraw_memo?: string;
  withdraw_memo_type?: string;
}

export async function startSep24Withdrawal(params: {
  anchor: AnchorTomlConfig;
  jwtToken: string;
  assetCode: string;
  account: string;
  amount?: string;
  fetchImpl?: typeof fetch;
}): Promise<Sep24InteractiveResponse> {
  if (!params.anchor.transferServerSep24) {
    throw new Error(`Anchor ${params.anchor.homeDomain} does not advertise TRANSFER_SERVER_SEP0024`);
  }
  const fetchImpl = params.fetchImpl ?? fetch;

  const res = await fetchImpl(
    `${params.anchor.transferServerSep24}/transactions/withdraw/interactive`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.jwtToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        asset_code: params.assetCode,
        account: params.account,
        ...(params.amount ? { amount: params.amount } : {}),
      }),
    },
  );

  if (!res.ok) {
    throw new Error(`SEP-24 withdraw/interactive failed (HTTP ${res.status})`);
  }
  const body = (await res.json()) as Sep24InteractiveResponse;
  if (!body.url || !body.id) {
    throw new Error("SEP-24 response missing interactive url or transaction id");
  }
  return body;
}

export async function getSep24Transaction(params: {
  anchor: AnchorTomlConfig;
  jwtToken: string;
  transactionId: string;
  fetchImpl?: typeof fetch;
}): Promise<Sep24TransactionStatus> {
  if (!params.anchor.transferServerSep24) {
    throw new Error(`Anchor ${params.anchor.homeDomain} does not advertise TRANSFER_SERVER_SEP0024`);
  }
  const fetchImpl = params.fetchImpl ?? fetch;
  const res = await fetchImpl(
    `${params.anchor.transferServerSep24}/transaction?id=${encodeURIComponent(params.transactionId)}`,
    {
      headers: { Authorization: `Bearer ${params.jwtToken}` },
    },
  );
  if (!res.ok) {
    throw new Error(`SEP-24 transaction lookup failed (HTTP ${res.status})`);
  }
  const body = (await res.json()) as { transaction?: Sep24TransactionStatus };
  if (!body.transaction) {
    throw new Error("SEP-24 transaction response missing transaction object");
  }
  return body.transaction;
}
