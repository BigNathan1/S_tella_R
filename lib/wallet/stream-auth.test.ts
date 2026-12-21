/**
 * Stream worker webhook auth tests. Runner-free — run with `pnpm test`.
 * Exits non-zero on any failure.
 *
 * app/api/internal/stellar-payment can make the bot tell a real user that
 * money arrived, so authentication must fail closed when the secret is unset
 * or blank, reject every malformed or mismatched Authorization header, and
 * compare tokens in constant time without throwing on length/byte-length
 * mismatches.
 */

import { isAuthorizedStreamWorker } from "./stream-auth";

function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(env)) {
    saved[key] = process.env[key];
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function withMutedConsoleError<T>(fn: (calls: unknown[][]) => T): T {
  const original = console.error;
  const calls: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    calls.push(args);
  };
  try {
    return fn(calls);
  } finally {
    console.error = original;
  }
}

function makeRequest(
  authHeader?: string,
  options: { method?: string; headerName?: string } = {},
): Request {
  const headers = new Headers();
  if (authHeader !== undefined) {
    headers.set(options.headerName ?? "authorization", authHeader);
  }
  return new Request("https://tella.test/api/internal/stellar-payment", {
    method: options.method ?? "POST",
    headers,
  });
}

const SECRET = "stream_secret_9f8e7d6c5b4a3210";

const CHECKS: [string, () => boolean][] = [
  [
    "valid Bearer secret authorizes POST request",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        isAuthorizedStreamWorker(makeRequest(`Bearer ${SECRET}`, { method: "POST" })),
      ),
  ],
  [
    "valid Bearer secret authorizes GET cursor request",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        isAuthorizedStreamWorker(makeRequest(`Bearer ${SECRET}`, { method: "GET" })),
      ),
  ],
  [
    "Authorization header lookup is case-insensitive",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        isAuthorizedStreamWorker(
          makeRequest(`Bearer ${SECRET}`, { headerName: "Authorization" }),
        ),
      ),
  ],
  [
    "valid secret containing base64 and punctuation characters is accepted",
    () => {
      const special = "aB3+/=._-9z!@";
      return withEnv({ STELLAR_STREAM_WORKER_SECRET: special }, () =>
        isAuthorizedStreamWorker(makeRequest(`Bearer ${special}`)),
      );
    },
  ],
  [
    "unset STELLAR_STREAM_WORKER_SECRET fails closed and logs an error",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: undefined }, () =>
        withMutedConsoleError((calls) => {
          const ok = isAuthorizedStreamWorker(makeRequest(`Bearer ${SECRET}`));
          return !ok && calls.length === 1;
        }),
      ),
  ],
  [
    "empty STELLAR_STREAM_WORKER_SECRET fails closed even against empty Bearer",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: "" }, () =>
        withMutedConsoleError((calls) => {
          const ok = isAuthorizedStreamWorker(makeRequest("Bearer "));
          return !ok && calls.length === 1;
        }),
      ),
  ],
  [
    "whitespace-only STELLAR_STREAM_WORKER_SECRET fails closed",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: "   \t  " }, () =>
        withMutedConsoleError((calls) => {
          const ok = isAuthorizedStreamWorker(makeRequest("Bearer    \t  "));
          return !ok && calls.length === 1;
        }),
      ),
  ],
  [
    "missing Authorization header is rejected",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        !isAuthorizedStreamWorker(makeRequest(undefined)),
      ),
  ],
  [
    "empty Authorization header is rejected",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        !isAuthorizedStreamWorker(makeRequest("")),
      ),
  ],
  [
    "mismatched secret of identical byte length is rejected",
    () => {
      const sameLengthWrong = SECRET.slice(0, -1) + "9";
      return withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        !isAuthorizedStreamWorker(makeRequest(`Bearer ${sameLengthWrong}`)),
      );
    },
  ],
  [
    "shorter mismatched secret is rejected without throwing",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        !isAuthorizedStreamWorker(makeRequest("Bearer short")),
      ),
  ],
  [
    "longer mismatched secret is rejected without throwing",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        !isAuthorizedStreamWorker(makeRequest(`Bearer ${SECRET}extra`)),
      ),
  ],
  [
    "lowercase bearer scheme is rejected",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        !isAuthorizedStreamWorker(makeRequest(`bearer ${SECRET}`)),
      ),
  ],
  [
    "Basic auth scheme with same secret is rejected",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        !isAuthorizedStreamWorker(makeRequest(`Basic ${SECRET}`)),
      ),
  ],
  [
    "raw secret without Bearer prefix is rejected",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        !isAuthorizedStreamWorker(makeRequest(SECRET)),
      ),
  ],
  [
    "Bearer keyword without token is rejected",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        !isAuthorizedStreamWorker(makeRequest("Bearer")),
      ),
  ],
  [
    "extra space between Bearer and token is rejected",
    () =>
      withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        !isAuthorizedStreamWorker(makeRequest(`Bearer  ${SECRET}`)),
      ),
  ],
  [
    "same UTF-16 length multi-byte header with different byte length is rejected without throwing",
    () => {
      // Replace one ASCII char with a 2-byte UTF-8 char (same JS .length, larger Buffer byteLength)
      const multiByteWrong = SECRET.slice(0, -1) + "é";
      return withEnv({ STELLAR_STREAM_WORKER_SECRET: SECRET }, () =>
        !isAuthorizedStreamWorker(makeRequest(`Bearer ${multiByteWrong}`)),
      );
    },
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, check] of CHECKS) {
  let ok = false;
  try {
    ok = check();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`stream-auth: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
