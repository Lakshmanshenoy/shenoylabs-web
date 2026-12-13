#!/usr/bin/env node
// This restricted smoke test does not send mail or create a GitHub branch or PR.
const id = process.env.PREVIEW_DEPLOYMENT_ID;
const token = process.env.VERCEL_READ_TOKEN;
const team = process.env.VERCEL_TEAM_ID;
const expectedProject = "prj_pIGmBLo26h0v1JptvLzl0C0F06Cr";
const bypass = process.env.PREVIEW_PROTECTION_BYPASS;

async function fetchOnce(url, init = {}) {
  return fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(12_000) });
}

async function run() {
  if (!/^dpl_[A-Za-z0-9]+$/.test(id ?? "") || !token ||
      (team && !/^team_[A-Za-z0-9]+$/.test(team))) {
    throw new Error("Set PREVIEW_DEPLOYMENT_ID and VERCEL_READ_TOKEN; optionally VERCEL_TEAM_ID.");
  }
  const metadataUrl = new URL("https://api.vercel.com/v13/deployments/" + id);
  if (team) metadataUrl.searchParams.set("teamId", team);
  const metadata = await fetchOnce(metadataUrl, { headers: { Authorization: "Bearer " + token } });
  if (!metadata.ok) throw new Error("Cannot verify deployment metadata (HTTP " + metadata.status + ").");
  const deployment = await metadata.json();
  if (deployment.id !== id || (deployment.projectId ?? deployment.project?.id) !== expectedProject ||
      ![null, "preview"].includes(deployment.target) || deployment.readyState !== "READY" ||
      typeof deployment.url !== "string" || !/^shenoylabs-[a-z0-9]+-shenoylabs-8081s-projects\.vercel\.app$/.test(deployment.url)) {
    throw new Error("Refused: expected a ready Shenoy Labs preview deployment, not an alias or production.");
  }

  const base = "https://" + deployment.url;
  const previewHeaders = bypass ? { "x-vercel-protection-bypass": bypass } : {};
  async function check(path, init, status, matches) {
    let response;
    try {
      response = await fetchOnce(base + path, { ...init, headers: { ...previewHeaders, ...init.headers } });
    } catch {
      throw new Error(path + " request failed or Vercel blocked it.");
    }
    if (response.status !== status) throw new Error(path + " returned HTTP " + response.status + ".");
    const data = await response.json().catch(() => null);
    if (!matches(data)) throw new Error(path + " did not return the app's expected response.");
    console.log(path + " passed");
  }

  // Invalid normal form data stops at validation, before rate limiting, CAPTCHA,
  // or email. Tina uses GET only and must reject requests without an admin key.
  await check("/api/contact", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ submittedAt: Date.now() - 5000 }) }, 400,
    (data) => data?.ok === false && data?.message === "Please check your input and try again.");
  for (const path of ["/api/tina/github", "/api/tina/github/tree"]) {
    await check(path, { method: "GET" }, 401, (data) => data?.error === "unauthorized");
  }
}

run().catch((error) => {
  // Print only our own diagnostics; fetch/JSON internals and responses stay private.
  const message = error instanceof SyntaxError || error instanceof TypeError ? "Invalid response or connection failure." : error.message;
  console.error("Preview smoke test failed:", message);
  process.exitCode = 1;
});
