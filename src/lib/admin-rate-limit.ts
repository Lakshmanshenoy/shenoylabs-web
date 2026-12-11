import { createHash, createHmac } from "node:crypto";
import { incr, setKey } from "./upstash";

const ADMIN_RATE_LIMIT = Number(process.env.ADMIN_RATE_LIMIT ?? 30);
const ADMIN_RATE_WINDOW_MS = Number(process.env.ADMIN_RATE_WINDOW_MS ?? 60_000);

// In-memory fallback when Upstash isn't configured. Map key -> { count, reset }
const _inMemory = new Map<string, { count: number; reset: number }>();

export async function checkAdminRateLimit(req: Request) {
  const headerKey = req.headers.get("x-admin-key") ?? req.headers.get("x-consent-admin-key") ?? "";
  if (!headerKey) return null;

  // Never send authentication credentials to storage or use them as loggable identifiers.
  const pepper = process.env.RATE_LIMIT_COOKIE_SECRET;
  const digest = pepper ? createHmac("sha256", pepper) : createHash("sha256");
  const keyId = digest.update("shenoylabs:admin-rate-limit:v1\0").update(headerKey).digest("hex");
  const upstashKey = `rl:admin:v1:${keyId}`;

  // Try Upstash first (atomic INCR)
  try {
    const inc = await incr(upstashKey);
    const count = inc === null ? null : Number(inc);
    if (!Number.isNaN(count) && count !== null) {
      if (count === 1) {
        try {
          await setKey(upstashKey, String(count), ADMIN_RATE_WINDOW_MS);
        } catch (e) {
          // ignore TTL set failures
        }
      }
      if (count > ADMIN_RATE_LIMIT) {
        const retryAfter = Math.ceil(ADMIN_RATE_WINDOW_MS / 1000);
        return new Response(
          JSON.stringify({ error: "rate_limited", message: `Too many requests (admin): ${ADMIN_RATE_LIMIT} per ${ADMIN_RATE_WINDOW_MS / 1000}s` }),
          { status: 429, headers: { "Content-Type": "application/json", "Retry-After": String(retryAfter) } }
        );
      }
      return null;
    }
  } catch {
    console.error("adminRateLimit upstash error");
  }

  // Fallback in-memory token window
  try {
    const now = Date.now();
    const existing = _inMemory.get(upstashKey) ?? { count: 0, reset: now + ADMIN_RATE_WINDOW_MS };
    if (now > existing.reset) {
      existing.count = 0;
      existing.reset = now + ADMIN_RATE_WINDOW_MS;
    }
    existing.count += 1;
    _inMemory.set(upstashKey, existing);
    if (existing.count > ADMIN_RATE_LIMIT) {
      const retryAfter = Math.ceil((existing.reset - now) / 1000);
      return new Response(
        JSON.stringify({ error: "rate_limited", message: `Too many requests (admin): ${ADMIN_RATE_LIMIT} per ${ADMIN_RATE_WINDOW_MS / 1000}s` }),
        { status: 429, headers: { "Content-Type": "application/json", "Retry-After": String(retryAfter) } }
      );
    }
  } catch {
    console.error("adminRateLimit memory fallback error");
  }

  return null;
}

export default { checkAdminRateLimit };
