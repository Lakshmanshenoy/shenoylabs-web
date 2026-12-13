#!/usr/bin/env node
// Reports cumulative sampled list lengths, not a per-hour event rate.
import { countResult, positiveInteger, redisClient } from "./maintenance_redis.js";

async function run() {
  const env = process.env;
  const badThreshold = positiveInteger(env.THRESHOLD_BAD_BOTS || "50", "THRESHOLD_BAD_BOTS");
  const rateThreshold = positiveInteger(env.THRESHOLD_RATE_LIMIT_EVENTS || "10", "THRESHOLD_RATE_LIMIT_EVENTS");
  const redis = redisClient(env);
  const counts = await redis.pipeline([["LLEN", "bad-bots"], ["LLEN", "rate-limit-events"]]);
  const [bad, rate] = counts.map((value) => countResult(value));
  console.log(`bad-bots=${bad} (threshold=${badThreshold}), rate-limit-events=${rate} (threshold=${rateThreshold})`);
  if (bad < badThreshold && rate < rateThreshold) {
    console.log("No thresholds reached.");
    return;
  }
  console.log("At least one cumulative threshold reached.");
  if (env.RATE_LIMIT_MONITOR_POST_ISSUES !== "true") {
    console.log("Report-only mode: no GitHub issue changes.");
    return;
  }

  const repo = env.GITHUB_REPOSITORY;
  const token = env.GITHUB_TOKEN;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !token) {
    throw new Error("Missing GitHub issue credentials or repository.");
  }
  const url = `https://api.github.com/repos/${repo}/issues`;
  const prefix = "[auto] Rate-limit alert";
  async function github(target, payload) {
    let response;
    try {
      response = await fetch(target, {
        method: payload ? "POST" : "GET",
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
        },
        body: payload ? JSON.stringify(payload) : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new Error("GitHub Issues request failed.");
    }
    if (!response.ok) throw new Error("GitHub Issues HTTP " + response.status + ".");
    try {
      return await response.json();
    } catch {
      throw new Error("Invalid GitHub Issues response.");
    }
  }

  // Look through the open issues before posting. Do not create a duplicate
  // after a failed read or append repeated comments for a cumulative count.
  for (let page = 1; ; page++) {
    const issues = await github(`${url}?state=open&per_page=100&page=${page}`);
    if (!Array.isArray(issues)) throw new Error("Invalid GitHub Issues list.");
    if (issues.some((issue) => !issue?.pull_request && typeof issue?.title === "string" && issue.title.startsWith(prefix))) {
      console.log("An open rate-limit alert already exists.");
      return;
    }
    if (issues.length < 100) break;
  }
  await github(url, {
    title: `${prefix}: cumulative threshold reached`,
    body: `Sampled list lengths: bad-bots ${bad} (threshold ${badThreshold}), rate-limit-events ${rate} (threshold ${rateThreshold}). These are cumulative counts, not an hourly event rate.`,
  });
  console.log("Created a GitHub rate-limit alert.");
}

run().catch((error) => {
  console.error("Rate-limit monitor failed:", error.message);
  process.exitCode = 1;
});
