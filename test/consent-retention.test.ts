import { afterEach, expect, it, vi } from "vitest";

const { rpush, lrange, ltrim } = vi.hoisted(() => ({
  rpush: vi.fn(), lrange: vi.fn(), ltrim: vi.fn(),
}));

vi.mock("@/lib/upstash", () => ({ rpush, lrange, ltrim }));
vi.mock("@/lib/admin-rate-limit", () => ({ checkAdminRateLimit: vi.fn() }));
vi.mock("@/lib/dsr-utils", () => ({ normalizeUpstashList: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.resetAllMocks();
});

it("discards the oldest consent event and retains the newest when the list is full", async () => {
  vi.stubEnv("KV_REST_API_URL", "https://redis.example.test");
  vi.stubEnv("KV_REST_API_TOKEN", "unit-test-redis-credential");
  vi.stubEnv("UPSTASH_CONSENT_KEY", "consent-test");
  let events = Array.from({ length: 10_000 }, (_, i) => String(i));
  rpush.mockImplementation(async (_key: string, values: string[]) => events.push(...values));
  ltrim.mockImplementation(async (_key: string, start: number, stop: number) => {
    events = events.slice(start, stop === -1 ? undefined : stop + 1);
  });
  const { POST } = await import("../src/app/api/consent/route");
  const response = await POST(new Request("https://site.example.test/api/consent", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "grant", type: "analytics", subject: "new-test-record" }),
  }));
  expect(response.status).toBe(201);
  expect(ltrim).toHaveBeenCalledWith("consent-test", -10_000, -1);
  expect(events).toHaveLength(10_000);
  expect(events[0]).toBe("1");
  expect(JSON.parse(events[9999]).subject).toBe("new-test-record");
});
