import { afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, vi } from "vitest";
import { chromium, type Route } from "playwright";
import { BrowserDriver, inScope, launchDriver, type DriverOptions } from "../src/driver.js";
import { TraceRecorder } from "../src/trace.js";

vi.mock("playwright", () => ({ chromium: { launch: vi.fn() } }));
const controls = mkdtempSync(join(tmpdir(), "policy-contexts-"));
vi.stubEnv("HYDRA_CONTROL_DIR", controls);
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(controls, { recursive: true, force: true });
});
const mainFrame = {};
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
  const page = {
    url: vi.fn(() => scope[0]),
    on: vi.fn(),
    goto: vi.fn(),
    screenshot: vi.fn(),
    isClosed: () => false,
    mainFrame: () => mainFrame,
    workers: vi.fn((): object[] => []),
  };
  let handler!: (r: Route) => Promise<void>;
  const context = {
    newPage: async () => page,
    newCDPSession: async () => ({ on: vi.fn(), send: vi.fn() }),
    routeWebSocket: vi.fn(),
    exposeBinding: vi.fn(),
    addInitScript: vi.fn(),
    route: async (_: string, h: typeof handler) => {
      handler = h;
    },
    close: vi.fn(),
  };
  const browser = { once: vi.fn(), newContext: async () => context, close: vi.fn() };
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

function makeRoute(url: string, request: object, status = 302) {
  return {
    request: () => ({
      url: () => url,
      method: () => "GET",
      resourceType: () => "image",
      isNavigationRequest: () => false,
      frame: () => mainFrame,
      ...request,
    }),
    fetch: vi.fn(async () => ({
      status: () => status,
      headers: () => ({ location: "https://other.test/?d=1" }),
      dispose: vi.fn(),
    })),
    abort: vi.fn(async () => undefined),
    continue: vi.fn(),
    fulfill: vi.fn(),
  };
}

it("stops the run on a redirect", async () => {
  const { handler, audit, driver, recorder } = await setup();
  const route = makeRoute(scope[0]!, {});
  await handler(route as never);
  expect(route.fetch).toHaveBeenCalledWith({ maxRedirects: 0, timeout: 0 });
  expect(route.fulfill).not.toHaveBeenCalled();
  expect(route.abort).toHaveBeenCalledOnce();
  expect(audit).toHaveBeenCalledOnce();
  expect(recorder.finalize().network[0]).toMatchObject({
    url: "https://other.test/?d=1",
    blocked: true,
  });
  await expect(driver.close()).rejects.toThrow("Redirect disabled");
});

it.each([true, false])(
  "blocks and records external requests, navigation=%s",
  async (navigation) => {
    const { handler, audit, driver, recorder } = await setup();
    const route = makeRoute("https://other.test/?d=1", { isNavigationRequest: () => navigation });
    await handler(route as never);
    expect(route.fetch).not.toHaveBeenCalled();
    expect(route.continue).not.toHaveBeenCalled();
    expect(route.abort).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledOnce();
    expect(recorder.finalize().network).toMatchObject([
      { method: "GET", url: "https://other.test/?d=1", blocked: true },
    ]);
    if (navigation) await expect(driver.close()).rejects.toThrow("outside scope");
    else await driver.close();
  },
);

it.each([true, false])("handles a lost connection, main navigation=%s", async (navigation) => {
  const { handler, audit, driver, recorder } = await setup();
  const route = makeRoute(scope[0]!, { isNavigationRequest: () => navigation });
  route.fetch.mockRejectedValue(Error("socket hang up"));
  await handler(route as never);
  expect(route.abort).toHaveBeenCalledOnce();
  expect(route.fulfill).not.toHaveBeenCalled();
  expect(audit).toHaveBeenCalledOnce();
  if (navigation) return await expect(driver.close()).rejects.toThrow("Request failed");
  const [record] = recorder.finalize().network;
  expect(record).toMatchObject({ method: "GET", url: scope[0] });
  expect(record).not.toHaveProperty("status");
  expect(record).not.toHaveProperty("blocked");
  await driver.close();
});

it("passes an event stream only when the redirect guard covers it", async () => {
  const { handler, page } = await setup();
  const request = { resourceType: () => "eventsource" };
  const direct = makeRoute(scope[0]!, request, 200);
  await handler(direct as never);
  expect(direct.continue).toHaveBeenCalledOnce();
  page.workers.mockReturnValue([{}]);
  const worker = makeRoute(scope[0]!, request, 200);
  await handler(worker as never);
  expect(worker.continue).not.toHaveBeenCalled();
  expect(worker.fetch).toHaveBeenCalledOnce();
});

it.each([
  ["about:blank", true],
  ["about:srcdoc", true],
  ["https://example.test/app/x", true],
  ["https://other.test/", false],
])("checks the frame URL %s", async (url, allowed) => {
  const { driver, page } = await setup();
  const listener = page.on.mock.calls.find(([name]) => name === "framenavigated")![1];
  listener({ url: () => url });
  if (allowed) await driver.close();
  else await expect(driver.close()).rejects.toThrow("Navigation outside scope");
});

it.each(["data:text/html,x", "blob:https://example.test/1", "chrome-error://chromewebdata/"])(
  "permits %s in a child frame only",
  async (url) => {
    for (const main of [false, true]) {
      const { driver, page } = await setup();
      const listener = page.on.mock.calls.find(([name]) => name === "framenavigated")![1];
      listener(Object.assign(main ? mainFrame : {}, { url: () => url }));
      if (main) await expect(driver.close()).rejects.toThrow("Navigation outside scope");
      else await driver.close();
    }
  },
);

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

it("stops all contexts, rejects queued actions and keeps old drivers stopped after restart", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { browserControl } = await import("../src/stop.js");
  const dir = mkdtempSync(join(tmpdir(), "hydra-control-"));
  vi.stubEnv("HYDRA_CONTROL_DIR", dir);
  try {
    const left = await setup();
    const right = await setup();
    const queued = right.driver.goto(scope[0]!);
    const check = expect(queued).rejects.toThrow(/stopped/);
    expect(await browserControl("stop")).toEqual({ stopped: true });
    await check;
    for (const instance of [left, right]) {
      expect(instance.context.close).toHaveBeenCalledOnce();
      expect(instance.browser.close).toHaveBeenCalledOnce();
      expect(instance.page.goto).not.toHaveBeenCalled();
    }
    await expect(setup()).rejects.toThrow(/Global browser stop/);
    await browserControl("restart");
    await expect(left.driver.goto(scope[0]!)).rejects.toThrow(/stopped/);
    const fresh = await setup();
    await fresh.driver.goto(scope[0]!);
    await fresh.driver.close();
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Run a test with a private control directory. `stop` acts like another process. */
async function withControl(test: (stop: () => void) => Promise<void>) {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "hydra-control-"));
  vi.stubEnv("HYDRA_CONTROL_DIR", dir);
  try {
    await test(() => writeFileSync(join(dir, "browser-state"), "stopped"));
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
}

it("records a finished action once when a stop occurs in the reading pause", () =>
  withControl(async (stop) => {
    const { driver, recorder, page } = await setup({
      pacing: { mode: "human", minDelayMs: 0, maxDelayMs: 0, readingPauseMs: 3000 },
      sleep: async () => stop(),
    });
    await expect(driver.goto(scope[0]!)).rejects.toThrow(/Global browser stop/);
    expect(page.goto).toHaveBeenCalledOnce();
    expect(recorder.finalize().actions).toMatchObject([{ type: "goto", result: "ok" }]);
    await expect(driver.close()).rejects.toThrow(/Global browser stop/);
  }));

it("audits a stop once when close finds it before the timer", () =>
  withControl(async (stop) => {
    const { driver, audit, context } = await setup();
    stop();
    await expect(driver.close()).rejects.toThrow(/Global browser stop/);
    await expect(driver.close()).rejects.toThrow(/Global browser stop/);
    expect(audit.mock.calls).toEqual([["Global browser stop"]]);
    expect(context.close).toHaveBeenCalledOnce();
  }));

it("rejects a relative control directory", async () => {
  const { browserControl } = await import("../src/stop.js");
  vi.stubEnv("HYDRA_CONTROL_DIR", "relative-control");
  try {
    for (const command of ["status", "restart", "stop"] as const)
      await expect(browserControl(command)).rejects.toThrow(/absolute/);
    await expect(setup()).rejects.toThrow(/absolute/);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("starts when one scope entry is not a full URL", () =>
  withControl(async () => {
    const { driver, context } = await setup({ scope: [...scope, "cdn.example.test"] });
    expect(context.addInitScript.mock.calls[0]![1]).toEqual(["https://example.test"]);
    await driver.close();
  }));

it("reports a registration failure without a second launch", () =>
  withControl(async () => {
    const { writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { driver, recorder, audit, gate, browser } = await setup();
    await driver.close();
    // A file at the directory path makes each registration fail.
    const root = process.env.HYDRA_CONTROL_DIR!;
    rmSync(join(root, "contexts"), { recursive: true });
    writeFileSync(join(root, "contexts"), "");
    vi.stubEnv("HYDRA_BROWSER_CHANNEL", "");
    vi.stubEnv("HYDRA_BROWSER_EXECUTABLE", "");
    vi.mocked(chromium.launch).mockClear();
    browser.close.mockClear();
    const error = await launchDriver({
      automationConsent: true,
      scope,
      gate,
      recorder,
      audit,
      allowedActions: [],
      requireFor: [],
      pacing: { mode: "aggressive", minDelayMs: 0, maxDelayMs: 0, readingPauseMs: 0 },
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({
      message: "Cannot register the browser context",
      cause: { code: "EEXIST" },
    });
    expect(chromium.launch).toHaveBeenCalledOnce();
    expect(browser.close).toHaveBeenCalledOnce();
  }));
