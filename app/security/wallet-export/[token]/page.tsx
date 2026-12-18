import { loadResetContext } from "@/lib/security/reset-tokens";
import { listFactors } from "@/lib/auth/factors";
import { isFrozen } from "@/lib/users/wallet-gate";
import { ConfirmShell } from "@/app/confirm/[token]/confirm-shell";
import { InvalidLinkCard } from "@/app/security/[token]/invalid-link-card";
import { WalletExportClient } from "./wallet-export-client";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Back up your Stellar wallet",
  description: "Single-use, Passkey or PIN-gated SEP-0005 wallet backup.",
  other: { referrer: "no-referrer" },
  robots: { index: false, follow: false, nocache: true },
};

export default async function WalletExportPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const ctx = await loadResetContext(token, "wallet_export");

  if (!ctx) {
    return (
      <ConfirmShell>
        <InvalidLinkCard />
      </ConfirmShell>
    );
  }

  if (isFrozen(ctx.user)) {
    return (
      <ConfirmShell>
        <div className="space-y-3 text-center">
          <h1 className="text-xl font-semibold">Wallet export blocked</h1>
          <p className="text-sm text-neutral-600">
            Your account is currently frozen. Unfreeze your account before
            backing up or exporting your Stellar key.
          </p>
        </div>
      </ConfirmShell>
    );
  }

  const factors = await listFactors(ctx.user);

  return (
    <ConfirmShell>
      <WalletExportClient
        token={token}
        publicKey={ctx.user.wallet_address ?? ""}
        hasPin={factors.pin}
        hasPasskey={factors.passkey}
      />
    </ConfirmShell>
  );
}
