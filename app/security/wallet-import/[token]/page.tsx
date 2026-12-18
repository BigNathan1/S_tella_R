import { loadResetContext } from "@/lib/security/reset-tokens";
import { listFactors } from "@/lib/auth/factors";
import { isFrozen } from "@/lib/users/wallet-gate";
import { ConfirmShell } from "@/app/confirm/[token]/confirm-shell";
import { InvalidLinkCard } from "@/app/security/[token]/invalid-link-card";
import { WalletImportClient } from "./wallet-import-client";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Import a Stellar wallet",
  description: "Single-use, Passkey or PIN-gated SEP-0005 wallet import.",
  other: { referrer: "no-referrer" },
  robots: { index: false, follow: false, nocache: true },
};

export default async function WalletImportPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const ctx = await loadResetContext(token, "wallet_import");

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
          <h1 className="text-xl font-semibold">Wallet import blocked</h1>
          <p className="text-sm text-neutral-600">
            Your account is currently frozen. Unfreeze your account before
            importing a Stellar wallet.
          </p>
        </div>
      </ConfirmShell>
    );
  }

  const factors = await listFactors(ctx.user);

  return (
    <ConfirmShell>
      <WalletImportClient
        token={token}
        hasPin={factors.pin}
        hasPasskey={factors.passkey}
      />
    </ConfirmShell>
  );
}
