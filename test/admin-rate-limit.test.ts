import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("admin rate-limit credential handling", () => {
  it("uses a stable digest for the same admin key, without transmitting the credential", async () => {
    const fixtureKey = "unit-test-admin-credential";
    vi.stubEnv("KV_REST_API_URL", "https://redis.example.test");
    vi.stubEnv("KV_REST_API_TOKEN", "unit-test-redis-credential");
    vi.stubEnv("RATE_LIMIT_COOKIE_SECRET", "unit-test-pepper");
    vi.stubEnv("ADMIN_RATE_LIMIT", "1");
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ result: 1 }))
      .mockResolvedValueOnce(Response.json({ result: "OK" }))
      .mockResolvedValueOnce(Response.json({ result: 2 }));
    vi.stubGlobal("fetch", fetchMock);
    const { checkAdminRateLimit } = await import("../src/lib/admin-rate-limit");
    expect(await checkAdminRateLimit(new Request("https://site.example.test", {
      headers: { "x-admin-key": fixtureKey },
    }))).toBeNull();
    const throttled = await checkAdminRateLimit(new Request("https://site.example.test", {
      headers: { "x-consent-admin-key": fixtureKey },
    }));
    expect(throttled?.status).toBe(429);
    const paths = fetchMock.mock.calls.map(([url]) => decodeURIComponent(new URL(String(url)).pathname));
    expect(paths).toHaveLength(3);
    expect(paths.every((path) => !path.includes(fixtureKey))).toBe(true);
    expect(paths[0]).toMatch(/^\/incr\/rl:admin:v1:[0-9a-f]{64}$/);
    expect(paths[0]).toBe(paths[2]);
    expect(paths[1]).toBe(paths[0].replace("/incr/", "/set/"));
  });

  it("logs only safe diagnostics for failed Redis responses and network errors", async () => {
    vi.stubEnv("KV_REST_API_URL", "https://redis.example.test");
    vi.stubEnv("KV_REST_API_TOKEN", "unit-test-redis-credential");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("private backend error body", { status: 503 }))
      .mockRejectedValueOnce(new Error("private backend network details"));
    vi.stubGlobal("fetch", fetchMock);
    const { getKey } = await import("../src/lib/upstash");
    expect(await getKey("private-storage-key")).toBeNull();
    expect(await getKey("private-storage-key")).toBeNull();
    expect(log.mock.calls).toEqual([
      ["upstash request failed", { status: 503 }],
      ["upstash request error"],
    ]);
  });
});
