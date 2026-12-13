import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({
    host: "shenoy.example.test",
    origin: "https://shenoy.example.test",
    "x-real-ip": "192.0.2.10",
  }),
}));
vi.mock("@/lib/upstash", () => ({ getKey: vi.fn(), setKey: vi.fn() }));
vi.mock("@/lib/site", () => ({
  siteConfig: { url: "https://shenoy.example.test", contactEmail: "contact@example.test" },
}));

const details = {
  name: "Asha & Rāvi",
  email: "reader+test@example.test",
  subject: 'Research & a "quick question"',
  message: "First line of the note.\nSecond line stays on its own.",
  captchaToken: "fixture-token",
};
const request = () => new Request("https://shenoy.example.test/api/contact", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ ...details, submittedAt: Date.now() - 5000 }),
});

beforeEach(() => {
  vi.stubEnv("KV_REST_API_URL", "");
  vi.stubEnv("KV_REST_API_TOKEN", "");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "fixture-captcha-secret");
  vi.stubEnv("RESEND_API_KEY", "fixture-mail-token");
  vi.stubEnv("CONTACT_TO_EMAIL", "test-inbox@example.test");
  vi.stubEnv("CONTACT_FROM_EMAIL", "forms@example.test");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

it("delivers the submitted text and reply-to without generating an HTML body", async () => {
  const send = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      return Response.json({ success: true, action: "contact_form", hostname: "shenoy.example.test" });
    }
    if (url !== "https://api.resend.com/emails") throw new Error("Unexpected mock request");
    const body = JSON.parse(String(init?.body));
    expect(body).not.toHaveProperty("html");
    expect(body).toEqual({
      from: "forms@example.test",
      to: ["test-inbox@example.test"],
      reply_to: details.email,
      subject: "New contact request: " + details.subject,
      text: [
        "New Shenoy Labs contact form submission",
        "Name: " + details.name, "Email: " + details.email, "Subject: " + details.subject,
        "", "Message:", details.message,
      ].join("\n"),
    });
    return Response.json({ id: "synthetic-mail" });
  });
  vi.stubGlobal("fetch", send);
  const { POST } = await import("../src/app/api/contact/route");
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect((await response.json()).ok).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
});

it("does not contact the email provider when verification fails", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const send = vi.fn(async (url: string) => {
    if (url !== "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      throw new Error("Unexpected mock request");
    }
    return Response.json({ success: false, "error-codes": ["timeout-or-duplicate"] });
  });
  vi.stubGlobal("fetch", send);
  const { POST } = await import("../src/app/api/contact/route");
  const response = await POST(request());
  expect(response.status).toBe(400);
  expect((await response.json()).ok).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
});
