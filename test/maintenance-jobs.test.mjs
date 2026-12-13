import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const old = '{"ts":"2000-01-01T00:00:00.000Z","name":"old"}';
const recent = '{"ts":"2099-01-01T00:00:00.000Z","name":"new"}';
const malformed = '{"ts":"2000-02-31T00:00:00.000Z"}';
const oldSecond = JSON.stringify(['{"ts":"2001-01-01T00:00:00.000Z"}']);
const source = [old, recent, old, malformed, oldSecond, JSON.stringify([old, recent]), '{"unrecognized":true}'];

function invoke(script, fixture, args = [], env = {}) {
  const temp = mkdtempSync(join(tmpdir(), "shenoy-jobs-"));
  const config = join(temp, "fixture.json");
  const trace = join(temp, "trace.ndjson");
  const stub = join(temp, "network.mjs");
  try {
    writeFileSync(config, JSON.stringify(fixture));
    writeFileSync(trace, "");
    writeFileSync(stub, `
import { appendFileSync, readFileSync } from "node:fs";
const [config, trace] = [process.env.FIXTURE, process.env.TRACE];
const fixture = JSON.parse(readFileSync(config, "utf8"));
const replies = [...fixture.replies];
globalThis.fetch = async (url, opts) => {
  const body = opts.body ? JSON.parse(opts.body) : null;
  appendFileSync(trace, JSON.stringify({ url: String(url), method: opts.method, body }) + "\\n");
  if (!fixture.hosts.some((host) => new URL(url).hostname === host)) throw new Error("Unexpected host");
  if (!replies.length) throw new Error("Unexpected request");
  const reply = replies.shift();
  if (reply.throw) throw new Error("private backend text");
  return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
};
`);
    const result = spawnSync(process.execPath, ["--import", stub, `scripts/${script}.js`, ...args], {
      env: {
        FIXTURE: config, TRACE: trace,
        KV_REST_API_URL: "https://redis.example/", KV_REST_API_TOKEN: "mock",
        ...env,
      },
      encoding: "utf8",
      timeout: 5_000,
    });
    const calls = readFileSync(trace, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
    return { ...result, calls };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const redis = (replies) => ({ hosts: ["redis.example"], replies });
const monitorGitHub = (replies) => ({
  hosts: ["redis.example", "api.github.com"], replies,
});
const above = { body: [{ result: 51 }, { result: 0 }] };
const issueEnv = { RATE_LIMIT_MONITOR_POST_ISSUES: "true", GITHUB_REPOSITORY: "example/repo", GITHUB_TOKEN: "fixture" };

test("default consent run uses only LRANGE and reports eligible records", () => {
  const result = invoke("purge_old_consent", redis([{ body: { result: source } }]));
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("3 eligible");
  expect(result.stdout).toContain("Dry run");
  expect(result.calls).toEqual([{ url: "https://redis.example/", method: "POST", body: ["LRANGE", "consent_events", 0, -1] }]);
});

test("apply targets only exact expired values; lower counts after concurrent trimming are fine", () => {
  const result = invoke("purge_old_consent", redis([
    { body: { result: source } }, { body: [{ result: 1 }, { result: 1 }] },
  ]), ["--apply"], { UPSTASH_CONSENT_KEY: "alternate" });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("Removed 2");
  expect(result.calls[1]).toEqual({
    url: "https://redis.example/pipeline", method: "POST",
    body: [["LREM", "alternate", 2, old], ["LREM", "alternate", 1, oldSecond]],
  });
  expect(result.calls).toHaveLength(2);
});

test("apply bounds a large backlog to 500 removals per run", () => {
  const result = invoke("purge_old_consent", redis([
    { body: { result: Array(550).fill(old) } }, { body: [{ result: 500 }] },
  ]), ["--apply"]);
  expect(result.status).toBe(0);
  expect(result.calls[1].body).toEqual([["LREM", "consent_events", 500, old]]);
});

test("consent apply fails on per-command errors without logging provider payloads", () => {
  const result = invoke("purge_old_consent", redis([
    { body: { result: [old] } }, { body: [{ error: "private backend text" }] },
  ]), ["--apply"]);
  expect(result.status).toBe(1);
  expect(result.stderr).not.toContain("private backend text");
  expect(result.stdout).not.toContain("Removed");
});

test("consent rejects missing credentials and invalid retention before contacting Redis", () => {
  for (const env of [{ KV_REST_API_TOKEN: "" }, { CONSENT_RETENTION_DAYS: "-1" }]) {
    const result = invoke("purge_old_consent", redis([]), ["--apply"], env);
    expect(result.status).toBe(1);
    expect(result.calls).toEqual([]);
  }
});

test("monitor uses the REST pipeline and defaults to no issue writes at the threshold", () => {
  const result = invoke("monitor_rate_limits", redis([above]));
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("Report-only mode");
  expect(result.calls).toEqual([{
    url: "https://redis.example/pipeline", method: "POST", body: [["LLEN", "bad-bots"], ["LLEN", "rate-limit-events"]],
  }]);
});

test("monitor treats valid zero counts as healthy and rejects invalid count responses", () => {
  const valid = invoke("monitor_rate_limits", redis([{ body: [{ result: 0 }, { result: 0 }] }]));
  expect(valid.status).toBe(0);
  expect(valid.stdout).toContain("No thresholds reached");
  for (const bad of [{ result: null }, { error: "private backend text" }]) {
    const invalid = invoke("monitor_rate_limits", redis([{ body: [bad, { result: 0 }] }]));
    expect(invalid.status).toBe(1);
    expect(invalid.stdout).not.toContain("No thresholds reached");
    expect(invalid.stderr).not.toContain("private backend text");
  }
});

test("monitor opt-in creates one mock issue, but never posts after a failed or matching lookup", () => {
  const created = invoke("monitor_rate_limits", monitorGitHub([
    above, { body: [] }, { status: 201, body: { number: 1 } },
  ]), [], issueEnv);
  expect(created.status).toBe(0);
  expect(created.calls.map(({ method }) => method)).toEqual(["POST", "GET", "POST"]);
  expect(created.calls[2].body.body).toContain("cumulative counts");

  for (const reply of [
    { status: 500, body: { error: "private backend text" } },
    { body: [{ title: "[auto] Rate-limit alert: previous" }] },
  ]) {
    const result = invoke("monitor_rate_limits", monitorGitHub([above, reply]), [], issueEnv);
    expect(result.status).toBe(reply.status ? 1 : 0);
    expect(result.calls.map(({ method }) => method)).toEqual(["POST", "GET"]);
    expect(result.stderr).not.toContain("private backend text");
  }
});
