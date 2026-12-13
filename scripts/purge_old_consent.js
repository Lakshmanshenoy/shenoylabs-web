#!/usr/bin/env node
// Read-only unless --apply is supplied. Never deletes or rebuilds the whole list.
import { countResult, positiveInteger, redisClient } from "./maintenance_redis.js";

const DAY_MS = 86_400_000;
const BATCH_SIZE = 50;
const MAX_REMOVALS = 500;

function expired(raw, cutoff) {
  if (typeof raw !== "string") return false;
  try {
    let event = JSON.parse(raw);
    // The writer sends one event in an array; preserve unknown/mixed batches.
    if (Array.isArray(event) && event.length === 1) {
      event = typeof event[0] === "string" ? JSON.parse(event[0]) : event[0];
    }
    const ts = event?.ts;
    // Only act on canonical UTC timestamps written by the consent route.
    if (typeof ts !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(ts)) return false;
    const time = Date.parse(ts);
    return Number.isFinite(time) && new Date(time).toISOString() === ts && time < cutoff;
  } catch {
    return false;
  }
}

async function run() {
  const args = process.argv.slice(2);
  const apply = args.length === 1 && args[0] === "--apply";
  if (args.length && !apply && !(args.length === 1 && args[0] === "--dry-run")) {
    throw new Error("Usage: node scripts/purge_old_consent.js [--dry-run|--apply]");
  }
  const env = process.env;
  const days = positiveInteger(env.CONSENT_RETENTION_DAYS ?? env.CONSENT_RETENTION_DAYS_OVERRIDE ?? "1825",
    "CONSENT_RETENTION_DAYS");
  if (!Number.isSafeInteger(days * DAY_MS)) throw new Error("Consent retention window is too large.");
  const cutoff = Date.now() - days * DAY_MS;
  const key = env.UPSTASH_CONSENT_KEY || "consent_events";
  const redis = redisClient(env);
  const entries = await redis.command(["LRANGE", key, 0, -1]);
  if (!Array.isArray(entries)) throw new Error("Invalid Redis consent list response.");
  const candidates = entries.filter((raw) => expired(raw, cutoff));
  console.log(`Consent cleanup: ${entries.length} inspected; ${candidates.length} eligible (${days}-day window).`);
  if (!apply) {
    console.log("Dry run: no records removed.");
    return;
  }

  // Positive counts are bounded by the inspected snapshot. LREM targets the
  // exact stored value, so append/trim activity cannot shift a deletion to a
  // different record. A rejected/interrupted batch can be safely retried.
  const counts = new Map();
  for (const raw of candidates.slice(0, MAX_REMOVALS)) {
    counts.set(raw, (counts.get(raw) ?? 0) + 1);
  }
  const commands = [...counts].map(([raw, count]) => ["LREM", key, count, raw]);
  let removed = 0;
  for (let i = 0; i < commands.length; i += BATCH_SIZE) {
    const batch = commands.slice(i, i + BATCH_SIZE);
    const replies = await redis.pipeline(batch);
    removed += replies.reduce((sum, value, j) => sum + countResult(value, batch[j][2]), 0);
  }
  console.log(`Removed ${removed} expired records; at most ${MAX_REMOVALS} attempted this run.`);
}

run().catch((error) => {
  console.error("Consent cleanup failed:", error.message);
  process.exitCode = 1;
});
