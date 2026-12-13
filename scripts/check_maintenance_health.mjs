#!/usr/bin/env node
// Run from an independent scheduler, not from the repo whose schedules are checked.
const root = "https://api.github.com/repos/Lakshmanshenoy/shenoylabs-web/actions/workflows/";
const checks = [["purge-consent.yml", 30], ["monitor-rate-limits.yml", 3]];
const report = [];

async function read(path) {
  const response = await fetch(root + path, {
    headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("GitHub HTTP " + response.status);
  return response.json();
}

const enabledAt = process.env.MAINTENANCE_EXPECTED_SINCE;
const since = enabledAt ? Date.parse(enabledAt) : null;
if (since !== null && (!Number.isFinite(since) || since > Date.now() ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(enabledAt))) {
  console.error("MAINTENANCE_EXPECTED_SINCE must be a past UTC ISO timestamp.");
  process.exit(2);
}

for (const [file, staleHours] of checks) {
  try {
    const workflow = await read(file);
    if (typeof workflow.state !== "string") throw new Error("Invalid workflow state");
    if (workflow.state !== "active") {
      report.push({ file, status: since === null ? "not_expected_active" : "inactive", githubState: workflow.state });
      continue;
    }
    const data = await read(file + "/runs?event=schedule&branch=main&per_page=20");
    if (!Array.isArray(data.workflow_runs)) throw new Error("Invalid workflow run list");
    const completed = data.workflow_runs.find((run) => run.status === "completed");
    const finishedAt = completed && Date.parse(completed.created_at);
    if (completed && !Number.isFinite(finishedAt)) throw new Error("Invalid workflow run timestamp");
    const grace = since !== null && Date.now() - since <= staleHours * 3_600_000;
    if (since !== null && (!completed || finishedAt < since) && grace) {
      report.push({ file, status: "waiting_for_first_scheduled_run" });
    } else if (!completed || (since !== null && finishedAt < since) ||
               Date.now() - finishedAt > staleHours * 3_600_000) {
      report.push({ file, status: "stale", lastScheduledAt: completed?.created_at ?? null });
    } else {
      report.push({ file, status: completed.conclusion === "success" ? "ok" : "failed",
        lastScheduledAt: completed.created_at, conclusion: completed.conclusion });
    }
  } catch {
    report.push({ file, status: "check_error" });
  }
}

console.log(JSON.stringify(report));
process.exitCode = report.some(({ status }) => ["stale", "failed", "inactive", "check_error"].includes(status)) ? 1 : 0;
