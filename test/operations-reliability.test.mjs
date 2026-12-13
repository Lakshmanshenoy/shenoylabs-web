import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

function run(name, replies, env = {}) {
  const temp = mkdtempSync(join(tmpdir(), "shenoy-ops-"));
  const stub = join(temp, "network.mjs");
  const trace = join(temp, "requests.ndjson");
  try {
    writeFileSync(trace, "");
    writeFileSync(stub, `
import { appendFileSync } from "node:fs";
const queue = ${JSON.stringify(replies)};
globalThis.fetch = async (url, init) => {
  appendFileSync(${JSON.stringify(trace)}, JSON.stringify([String(url), init.method ?? "GET", init.redirect,
    Boolean(init.headers?.Authorization), Boolean(init.headers?.["x-vercel-protection-bypass"])]) + "\\n");
  const [status, body] = queue.shift() ?? [500, null];
  return new Response(JSON.stringify(body), { status, headers: {"Content-Type": "application/json"} });
};
`);
    const result = spawnSync(process.execPath, ["--import", stub, `scripts/${name}.mjs`],
      { env, encoding: "utf8", timeout: 5_000 });
    return { ...result, calls: readFileSync(trace, "utf8").split("\n").filter(Boolean).map(JSON.parse) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
const active = [200, { state: "active" }];
const disabled = [200, { state: "disabled_inactivity" }];
const hoursAgo = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
const job = (hours, conclusion) => [200, { workflow_runs: [
  { status: "completed", created_at: hoursAgo(hours), updated_at: hoursAgo(0), conclusion },
]}];

test("intentional disablement is quiet; unexpected disablement is not", () => {
  const quiet = run("check_maintenance_health", [disabled, disabled]);
  expect(quiet.status).toBe(0);
  expect(quiet.stdout).toContain("not_expected_active");
  const noisy = run("check_maintenance_health", [disabled, disabled],
    { MAINTENANCE_EXPECTED_SINCE: hoursAgo(36) });
  expect(noisy.status).toBe(1);
  expect(noisy.stdout).toContain('"status":"inactive"');
  expect(noisy.calls.every(([, method]) => method === "GET")).toBe(true);
});

test("watchdog distinguishes fresh success, failure, stale schedule and first-run grace", () => {
  const status = run("check_maintenance_health", [active, job(1, "success"), active, job(1, "failure")]);
  expect(status.status).toBe(1);
  expect(JSON.parse(status.stdout).map((x) => x.status)).toEqual(["ok", "failed"]);
  expect(status.calls.filter(([url]) => url.includes("/runs")).every(([url]) =>
    url.includes("event=schedule&branch=main"))).toBe(true);
  const grace = run("check_maintenance_health", [active, job(48, "success"), active, job(24, "success")],
    { MAINTENANCE_EXPECTED_SINCE: hoursAgo(4) });
  expect(grace.status).toBe(1);
  expect(JSON.parse(grace.stdout).map((x) => x.status)).toEqual(["waiting_for_first_scheduled_run", "stale"]);
});

const preview = { id: "dpl_Test001", project: { id: "prj_pIGmBLo26h0v1JptvLzl0C0F06Cr" },
  target: null, readyState: "READY", url: "shenoylabs-fixture-shenoylabs-8081s-projects.vercel.app" };
const previewEnv = { PREVIEW_DEPLOYMENT_ID: preview.id, VERCEL_READ_TOKEN: "mock-read-token",
  PREVIEW_PROTECTION_BYPASS: "mock-protection-token" };
const invalid = [400, { ok: false, message: "Please check your input and try again." }];
const unauthorized = [401, { error: "unauthorized" }];

test("preview check makes only restricted requests and keeps the Vercel credentials separate", () => {
  const result = run("smoke_contact_tina_preview", [[200, preview], invalid, unauthorized, unauthorized], previewEnv);
  expect(result.status).toBe(0);
  expect(result.calls.map(([, method, redirect, apiToken, bypass]) =>
    [method, redirect, apiToken, bypass])).toEqual([
    ["GET", "error", true, false], ["POST", "error", false, true],
    ["GET", "error", false, true], ["GET", "error", false, true],
  ]);
});

test("preview check refuses production, the wrong project, and firewall-only rejections", () => {
  for (const change of [{ target: "production" }, { projectId: "wrong" },
    { url: "shenoylabs-web.vercel.app" }]) {
    const result = run("smoke_contact_tina_preview", [[200, { ...preview, ...change }]], previewEnv);
    expect(result.status).toBe(1);
    expect(result.calls).toHaveLength(1);
  }
  const firewall = run("smoke_contact_tina_preview", [[200, preview], invalid, [401, { error: "deployment protected" }]], previewEnv);
  expect(firewall.status).toBe(1);
  expect(firewall.stderr).toContain("expected response");
});
