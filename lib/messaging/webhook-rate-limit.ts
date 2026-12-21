/**
 * Lightweight per-(provider, externalId) sliding-window rate limiter protecting
 * WhatsApp (Meta/Twilio) and Telegram webhook entrypoints from spam floods
 * while allowing the HTTP route to return a graceful 200 ACK.
 */

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(options: {
    maxRequests?: number;
    windowMs?: number;
    now?: () => number;
  } = {}) {
    this.maxRequests = options.maxRequests ?? 20;
    this.windowMs = options.windowMs ?? 60_000;
    this.now = options.now ?? (() => Date.now());
  }

  check(key: string): RateLimitResult {
    const t = this.now();
    const cutoff = t - this.windowMs;
    const prev = this.buckets.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= this.maxRequests) {
      this.buckets.set(key, active);
      const retryAfterMs = Math.max(1, active[0] + this.windowMs - t);
      return { allowed: false, remaining: 0, retryAfterMs };
    }

    active.push(t);
    this.buckets.set(key, active);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterMs: 0,
    };
  }
}

const defaultInboundLimiter = new SlidingWindowRateLimiter({
  maxRequests: 20,
  windowMs: 60_000,
});

export function checkInboundRateLimit(
  provider: string,
  externalId: string,
): RateLimitResult {
  return defaultInboundLimiter.check(`${provider}:${externalId}`);
}
