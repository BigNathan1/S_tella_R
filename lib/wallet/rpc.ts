import { rpc, scValToNative } from "@stellar/stellar-sdk";
import { stellarRpcUrl } from "@/lib/wallet/network";

/**
 * Stellar RPC client for smart-contract simulation, invocation, and event
 * polling (preferred over Horizon for Soroban contracts and Protocol 27+).
 */

/**
 * Strips path segments (e.g. Validation Cloud `/v1/<apiKey>` or QuickNode token
 * paths), query parameters (`?api_key=...`), fragments, and basic-auth userinfo
 * from an HTTP(S)/WS(S) URL, preserving only `protocol + "//" + hostname`.
 */
export function redactUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return `${parsed.protocol}//${parsed.hostname}`;
  } catch {
    return trimmed.replace(
      /\b([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)(?:[^/\s@]+@)?([^/:\s?#]+)(?::\d+)?[^\s"'<>]*/g,
      "$1$2",
    );
  }
}

/**
 * Replaces any embedded URLs inside error messages/stacks with `redactUrl(...)`
 * so provider API keys in RPC or Horizon URLs never leak into Fly.io or Vercel
 * logs.
 */
export function sanitizeRpcError(err: unknown): string {
  const raw =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === "string"
        ? err
        : (() => {
            try {
              return JSON.stringify(err);
            } catch {
              return String(err);
            }
          })();
  return raw.replace(/https?:\/\/[^\s"'<>)\]]+/gi, (match) => redactUrl(match));
}

let _rpcServer: rpc.Server | null = null;

export function getStellarRpc(): rpc.Server {
  if (_rpcServer) return _rpcServer;
  _rpcServer = new rpc.Server(stellarRpcUrl());
  return _rpcServer;
}

export interface RpcHealthSummary {
  status: string;
  latestLedger: number;
  oldestLedger: number;
  ledgerRetentionWindow: number;
}

export async function getRpcHealth(): Promise<RpcHealthSummary> {
  try {
    const health = await getStellarRpc().getHealth();
    return {
      status: health.status,
      latestLedger: health.latestLedger,
      oldestLedger: health.oldestLedger,
      ledgerRetentionWindow: health.ledgerRetentionWindow,
    };
  } catch (err) {
    const message = sanitizeRpcError(err);
    console.error("[stellar-rpc] getHealth failed", {
      rpc: redactUrl(stellarRpcUrl()),
      error: message,
    });
    throw new Error(message);
  }
}

export interface DecodedPolicyEvent {
  id: string;
  ledger: number;
  txHash: string;
  topicName: string;
  topics: unknown[];
  value: unknown;
}

/**
 * Polls `getEvents` scoped strictly to `contractId`, clamping `startLedger`
 * to `getHealth().oldestLedger` so cursor resumes after downtime never fail
 * with out-of-window RPC errors.
 */
export async function pollContractEvents({
  contractId,
  startLedger,
  cursor,
  limit = 50,
}: {
  contractId: string;
  startLedger?: number;
  cursor?: string;
  limit?: number;
}): Promise<{
  events: DecodedPolicyEvent[];
  latestLedger: number;
  nextCursor: string | null;
}> {
  const server = getStellarRpc();
  const health = await getRpcHealth();

  const request: rpc.Api.GetEventsRequest = cursor
    ? {
        cursor,
        filters: [{ type: "contract", contractIds: [contractId] }],
        limit,
      }
    : {
        startLedger: Math.max(
          startLedger ?? Math.max(health.oldestLedger, health.latestLedger - 200),
          health.oldestLedger,
        ),
        filters: [{ type: "contract", contractIds: [contractId] }],
        limit,
      };

  let res: rpc.Api.GetEventsResponse;
  try {
    res = await server.getEvents(request);
  } catch (err) {
    const message = sanitizeRpcError(err);
    console.error("[stellar-rpc] getEvents failed", {
      rpc: redactUrl(stellarRpcUrl()),
      contractId,
      error: message,
    });
    throw new Error(message);
  }
  const events: DecodedPolicyEvent[] = res.events.map((ev) => {
    const decodedTopics = ev.topic.map((t) => scValToNative(t));
    const topicName =
      typeof decodedTopics[0] === "string" ? decodedTopics[0] : "unknown";
    return {
      id: ev.id,
      ledger: ev.ledger,
      txHash: ev.txHash,
      topicName,
      topics: decodedTopics,
      value: scValToNative(ev.value),
    };
  });

  return {
    events,
    latestLedger: res.latestLedger,
    nextCursor: res.cursor ?? null,
  };
}
