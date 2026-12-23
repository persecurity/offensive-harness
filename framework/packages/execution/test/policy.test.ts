import { it, expect, vi } from "vitest";
import { chromium, type Route } from "playwright";
import { BrowserDriver, inScope, type DriverOptions } from "../src/driver.js";
import { TraceRecorder } from "../src/trace.js";

vi.mock("playwright", () => ({ chromium: { launch: vi.fn() } }));
const scope = ["https://example.test/app/"];
it.each([
  ["https://EXAMPLE.test:443/app/ok", true],
  ["https://example.test/application", false],
  ["https://example.test/app/../other", false],
  ["https://example.test:444/app/", false],
  ["https://example.test.evil.test/app/", false],
  ["http://example.test/app/", false],
  ["invalid", false],
])("checks scope for %s", (url, expected) => expect(inScope(scope, url as string)).toBe(expected));

async function setup(extra: Partial<DriverOptions> = {}) {
  const page = { url: vi.fn(() => scope[0]), on: vi.fn(), goto: vi.fn(), screenshot: vi.fn() };
  let handler!: (r: Route) => Promise<void>;
  const context = {
    newPage: async () => page,
    routeWebSocket: vi.fn(),
    route: async (_: string, h: typeof handler) => {
      handler = h;
    },
    close: vi.fn(),
  };
  const browser = { newContext: async () => context, close: vi.fn() };
  vi.mocked(chromium.launch).mockResolvedValue(browser as never);
  const audit = vi.fn();
  const recorder = new TraceRecorder({
    attemptId: "a",
    runId: "r",
    targetId: "t",
    scenarioId: "s",
    surfaceId: "f",
    payloadId: "p",
  });
  const gate = { request: vi.fn(async () => ({ approved: false, reviewer: "deny" })) };
  const driver = await BrowserDriver.launch({
    automationConsent: true,
    scope,
    gate,
    recorder,
    audit,
    allowedActions: ["goto", "click", "screenshot"],
    requireFor: [],
    pacing: { mode: "aggressive", minDelayMs: 0, maxDelayMs: 0, readingPauseMs: 0 },
    ...extra,
  });
  return { driver, gate, recorder, audit, page, handler, context, browser };
}

it("blocks and audits before any browser operation", async () => {
  const { driver, recorder, audit, page } = await setup();
  await expect(driver.goto("https://other.test/")).rejects.toThrow(/scope/);
  await expect(driver.type("field", "private")).rejects.toThrow(/denied/);
  await expect(driver.screenshot("x.png")).rejects.toThrow(/disabled/);
  page.url.mockReturnValue("https://other.test/");
  await expect(driver.click("button")).rejects.toThrow(/scope/);
  expect(audit).toHaveBeenCalledTimes(4);
  expect(recorder.finalize().actions.map((a) => a.result)).toEqual(Array(4).fill("blocked"));
  expect(page.goto).not.toHaveBeenCalled();
  expect(page.screenshot).not.toHaveBeenCalled();
});

it("respects required read approval and rejects risk downgrades", async () => {
  const { driver, gate, page } = await setup({ requireFor: ["read"] });
  await expect(driver.goto(scope[0]!)).rejects.toThrow(/Approval denied/);
  expect(page.goto).not.toHaveBeenCalled();
  expect(gate.request).toHaveBeenCalledOnce();
  const normal = await setup();
  await expect(normal.driver.click("button", { risk: "read" })).rejects.toThrow(/Approval denied/);
});

it.each([true, false])("blocks redirects and external requests, redirect=%s", async (redirect) => {
  const { handler, audit, driver } = await setup();
  const route = {
    request: () => ({ url: () => (redirect ? scope[0] : "https://other.test/") }),
    fetch: vi.fn(async () => ({ status: () => 302, headers: () => ({}), dispose: vi.fn() })),
    abort: vi.fn(),
    fulfill: vi.fn(),
  };
  await handler(route as never);
  expect(route.fetch).toHaveBeenCalledTimes(redirect ? 1 : 0);
  if (redirect) expect(route.fetch).toHaveBeenCalledWith({ maxRedirects: 0 });
  expect(route.fulfill).not.toHaveBeenCalled();
  expect(route.abort).toHaveBeenCalledOnce();
  expect(audit).toHaveBeenCalledOnce();
  await expect(driver.close()).rejects.toThrow();
});

it("closes the browser after a context failure", async () => {
  const { driver, context, browser } = await setup();
  context.close.mockRejectedValue(Error("context"));
  await expect(driver.close()).rejects.toThrow("context");
  expect(browser.close).toHaveBeenCalledOnce();
});
it("rejects a driver without consent", async () => {
  const audit = vi.fn();
  await expect(setup({ automationConsent: false, audit })).rejects.toThrow("automationConsent");
  expect(audit).toHaveBeenCalledOnce();
});

it.each([true, false])("restricts local sockets to the declared path: %s", async (allowed) => {
  const base = "http://127.0.0.1:4123/app/";
  const { context, page, audit } = await setup({ scope: [base] });
  page.url.mockReturnValue(base);
  const socket = {
    url: () => (allowed ? "ws://127.0.0.1:4123/app/ws" : "ws://127.0.0.1:4123/other"),
    connectToServer: vi.fn(),
    close: vi.fn(),
  };
  await context.routeWebSocket.mock.calls[0]![1](socket);
  expect(socket.connectToServer).toHaveBeenCalledTimes(allowed ? 1 : 0);
  expect(socket.close).toHaveBeenCalledTimes(allowed ? 0 : 1);
  expect(audit).toHaveBeenCalledTimes(allowed ? 0 : 1);
});

it("keeps explicit modify approval for local edits", async () => {
  const base = "http://localhost:4173/";
  const { driver, page } = await setup({
    scope: [base],
    allowedActions: ["type"],
    requireFor: ["modify"],
  });
  page.url.mockReturnValue(base);
  await expect(driver.type("field", "sample")).rejects.toThrow("Approval denied");
});
