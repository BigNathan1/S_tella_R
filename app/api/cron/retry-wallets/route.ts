import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron/auth";
import { listUsersNeedingWallet } from "@/lib/users/repository";
import {
  isWalletStuckPastThreshold,
  provisionWalletForUserDetailed,
  summarizeRetryTelemetry,
} from "@/lib/wallet/provision";
import { notifyUser } from "@/lib/messaging/notify";
import { raiseAlert } from "@/lib/observability/alerts";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/cron/retry-wallets
 *
 * Retries failed or stranded pending wallet creations sequentially, skipping
 * any wallet already activated concurrently and emitting structured retry
 * telemetry (`attempted`, `succeeded`, `failed`, `sponsorLowBalance`) plus an
 * alert if any wallet remains unactivated past 10 minutes or fails retry.
 */
export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let users;
  try {
    users = await listUsersNeedingWallet();
  } catch (err) {
    console.error("[cron:retry-wallets] lookup failed", err);
    return NextResponse.json({ error: "Lookup failed" }, { status: 500 });
  }

  if (users.length === 0) {
    return NextResponse.json(summarizeRetryTelemetry(0, []));
  }

  console.log("[cron:retry-wallets] retrying", { count: users.length });

  const nowMs = Date.now();
  const outcomes: {
    status: "skipped_active" | "succeeded" | "failed";
    sponsorLowBalance: boolean;
    remainedStuckOver10m: boolean;
  }[] = [];

  for (const user of users) {
    if (user.wallet_status === "active" && user.wallet_address) {
      outcomes.push({
        status: "skipped_active",
        sponsorLowBalance: false,
        remainedStuckOver10m: false,
      });
      continue;
    }

    const result = await provisionWalletForUserDetailed(user.id);
    if (result.status === "skipped_active") {
      outcomes.push({
        status: "skipped_active",
        sponsorLowBalance: false,
        remainedStuckOver10m: false,
      });
      continue;
    }

    if (result.status === "failed") {
      outcomes.push({
        status: "failed",
        sponsorLowBalance: result.sponsorLowBalance,
        remainedStuckOver10m: isWalletStuckPastThreshold(user, nowMs),
      });
      continue;
    }

    outcomes.push({
      status: "succeeded",
      sponsorLowBalance: false,
      remainedStuckOver10m: false,
    });

    try {
      await notifyUser({
        user,
        body: [
          "✅ Your wallet is ready.",
          "",
          "Ask me for your *address* to receive funds, or say *balance* to check it.",
        ].join("\n"),
      });
    } catch (err) {
      console.error("[cron:retry-wallets] ready notification failed", {
        userId: user.id,
        err,
      });
    }
  }

  const telemetry = summarizeRetryTelemetry(users.length, outcomes);

  console.log("[cron:retry-wallets] done", telemetry);

  if (
    telemetry.failed > 0 ||
    telemetry.stuckOver10m > 0 ||
    telemetry.sponsorLowBalance
  ) {
    raiseAlert({
      kind: "wallet_provisioning_stuck",
      force: telemetry.sponsorLowBalance || telemetry.stuckOver10m > 0,
      message: `${telemetry.failed} wallet(s) failed retry (${telemetry.stuckOver10m} unactivated > 10m; sponsorLowBalance=${telemetry.sponsorLowBalance}).`,
      context: {
        checked: telemetry.checked,
        attempted: telemetry.attempted,
        succeeded: telemetry.succeeded,
        failed: telemetry.failed,
        sponsorLowBalance: telemetry.sponsorLowBalance,
        stuckOver10m: telemetry.stuckOver10m,
      },
    });
  }

  return NextResponse.json(telemetry);
}
