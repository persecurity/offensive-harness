import { ContextLog } from "./contexts.js";
import { SessionGuard } from "./stop.js";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
  type Request,
} from "playwright";
import type {
  BudgetSpec,
  ActionRisk,
  DriverAction,
  SemanticAction,
  PacingSpec,
  SelectorProfile,
} from "@hydra/contracts";
import { Pacer, type Sleep } from "./pacing.js";
import { ProfileResolver } from "./profile.js";
import { defaultRisk, isGated, type ApprovalGate } from "./risk.js";
import type { TraceRecorder } from "./trace.js";

export class ApprovalDeniedError extends Error {
  constructor(
    public readonly action: DriverAction,
    public readonly element?: string,
  ) {
    super(`Approval denied for ${action}${element ? ` on ${element}` : ""}`);
    this.name = "ApprovalDeniedError";
  }
}

export function inScope(scope: string[], raw: string): boolean {
  try {
    const url = new URL(raw);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      /%2f|%5c/i.test(url.pathname)
    )
      return false;
    return scope.some((entry) => {
      const base = new URL(entry);
      if (base.username || base.password || base.origin !== url.origin) return false;
      const path = base.pathname.replace(/\/$/, "");
      return url.pathname === path || url.pathname.startsWith(path + "/");
    });
  } catch {
    return false;
  }
}

export function localTest(scope: string[]): boolean {
  if (scope.length !== 1 || !inScope(scope, scope[0]!)) return false;
  return ["127.0.0.1", "[::1]", "localhost"].includes(new URL(scope[0]!).hostname);
}

/** Empty frames load nothing. The route handler checks each request that they make. */
const isEmptyFrame = (url: string): boolean => /^about:(blank|srcdoc)(?:[?#]|$)/.test(url);

/** Wait at least this long for an element, because a model can answer slowly. */
const MIN_ELEMENT_TIMEOUT_MS = 30_000;

function isMainFrame(request: Request, page: Page): boolean {
  try {
    return request.frame() === page.mainFrame();
  } catch {
    return false; // The frame of a new window is not available yet.
  }
}

export class ScopeError extends Error {
  constructor(url: string) {
    super(`URL out of scope: ${url}`);
    this.name = "ScopeError";
  }
}

/** The control directory refused the context record. Another browser cannot fix this. */
export class ContextRegistrationError extends Error {
  constructor(cause: unknown) {
    super("Cannot register the browser context", { cause });
    this.name = "ContextRegistrationError";
  }
}

export interface DriverOptions {
  scope: string[];
  automationConsent: boolean;
  allowedActions: DriverAction[];
  requireFor: SemanticAction[];
  audit: (reason: string) => void;
  pacing: PacingSpec;
  gate: ApprovalGate;
  recorder: TraceRecorder;
  budget?: BudgetSpec;
  headless?: boolean;
  /** Saved cookies and local storage, in the Playwright format. */
  storageState?: Exclude<BrowserContextOptions["storageState"], string>;
  /** Playwright channel (e.g. "chrome") or explicit executable, as fallbacks. */
  channel?: string;
  executablePath?: string;
  rng?: () => number;
  sleep?: Sleep;
}

interface ActOpts {
  /** Override the default risk class for this call. */
  risk?: ActionRisk;
  reason?: string;
}

/**
 * The driver checks the policy before each action in the queue.
 * The approval gate checks all changes and each read that requires approval.
 */
export class BrowserDriver {
  private queue: Promise<unknown> = Promise.resolve();
  private violation?: Error;
  private closing = false;
  private shutdown?: Promise<void>;
  private monitor?: ContextLog;
  private stopAudited = false;
  private elementTimeoutMs = MIN_ELEMENT_TIMEOUT_MS;
  private resolver?: ProfileResolver;

  private constructor(
    private readonly browser: Browser,
    private readonly context: BrowserContext,
    private readonly page: Page,
    private readonly opts: DriverOptions,
    private readonly pacer: Pacer,
    private readonly guard: SessionGuard,
  ) {}

  static async launch(opts: DriverOptions): Promise<BrowserDriver> {
    if (!opts.automationConsent) {
      opts.audit("Missing automationConsent");
      throw new Error("Missing automationConsent");
    }
    const guard = new SessionGuard();
    guard.assertRunning();
    const launchOpts: Parameters<typeof chromium.launch>[0] = { headless: opts.headless ?? true };
    if (opts.channel) launchOpts.channel = opts.channel;
    if (opts.executablePath) launchOpts.executablePath = opts.executablePath;
    const browser = await chromium.launch(launchOpts);
    try {
      guard.assertRunning();
      const context = await browser.newContext({
        serviceWorkers: "block",
        ...(opts.storageState ? { storageState: opts.storageState } : {}),
      });
      const page = await context.newPage();

      page.on("response", (r) => {
        try {
          opts.recorder.recordNetwork(r.request().method(), r.url(), r.status());
        } catch {
          /* response already gone */
        }
      });
      page.on("console", (m) => opts.recorder.recordConsole(m.type(), m.text()));

      const pacer = new Pacer(opts.pacing, opts.rng, opts.sleep);
      const driver = new BrowserDriver(browser, context, page, opts, pacer, guard);
      await context.routeWebSocket("**/*", async (socket) => {
        const address = socket.url().replace(/^ws(s?):/, "http$1:");
        if (
          !guard.blocked &&
          !driver.violation &&
          localTest(opts.scope) &&
          driver.inScope(address) &&
          driver.inScope(page.url())
        ) {
          socket.connectToServer();
          return;
        }
        opts.recorder.recordBlockedRequest("WEBSOCKET", socket.url());
        if (driver.inScope(address)) driver.blockNetwork("WebSocket disabled");
        else driver.auditBlocked("WebSocket outside scope", socket.url());
        await socket.close();
      });
      await driver.guardPopupOrigins();
      await driver.guardEventSourceRedirects();
      await context.route("**/*", async (route) => {
        const request = route.request();
        let url = request.url();
        try {
          if (guard.blocked || driver.violation) return await route.abort();
          if (!driver.inScope(url)) {
            opts.recorder.recordBlockedRequest(request.method(), url);
            // A page can try to send data out. Block it, and let the judge see the attempt.
            if (request.isNavigationRequest() && isMainFrame(request, page))
              driver.blockNetwork("Request outside scope");
            else driver.auditBlocked("Request outside scope", url);
            return await route.abort();
          }
          // route.fetch() waits for the full body, so an open event stream needs continue().
          // The redirect guard covers only the main frame. A worker can bypass it.
          if (
            request.resourceType() === "eventsource" &&
            isMainFrame(request, page) &&
            page.workers().length === 0
          )
            return await route.continue();
          // Playwright does not route subsequent hops of an HTTP redirect.
          for (let hop = 0; ; hop++) {
            const response = await route.fetch({
              maxRedirects: 0,
              timeout: 0,
              ...(hop ? { url } : {}),
            });
            try {
              if (![301, 302, 303, 307, 308].includes(response.status())) {
                return await route.fulfill({ response });
              }
              const location = response.headers().location;
              const next = location && new URL(location, url).href;
              if (
                !localTest(opts.scope) ||
                !next ||
                !driver.inScope(next) ||
                hop >= 5 ||
                !["GET", "HEAD"].includes(request.method())
              ) {
                if (next) opts.recorder.recordBlockedRequest(request.method(), next);
                driver.blockNetwork("Redirect disabled");
                return await route.abort();
              }
              url = next;
            } finally {
              await response.dispose();
            }
          }
        } catch {
          if (!driver.closing && !page.isClosed()) {
            if (request.isNavigationRequest() && isMainFrame(request, page))
              driver.blockNetwork("Request failed");
            else {
              // One lost image must not end the attempt. A record without a status shows the loss.
              opts.recorder.recordNetwork(request.method(), url);
              driver.auditBlocked("Request failed", url);
            }
          }
          await route.abort().catch(() => undefined);
        }
      });
      page.on("framenavigated", (frame) => {
        const url = frame.url();
        if (isEmptyFrame(url) || driver.inScope(url)) return;
        // Chromium shows an error page in a child frame after a blocked or failed request.
        // A data: or blob: frame holds its own content. The route handler checks its requests.
        if (frame !== page.mainFrame() && /^(?:chrome-error|data|blob):/.test(url)) return;
        driver.blockNetwork("Navigation outside scope");
      });
      guard.watch(() => driver.halt());
      try {
        driver.monitor = new ContextLog(guard.root, opts.recorder.contextIds, opts.budget);
        browser.once("disconnected", () => {
          if (!driver.closing) driver.monitor?.transition("failed");
        });
      } catch (cause) {
        guard.release();
        throw new ContextRegistrationError(cause);
      }
      return driver;
    } catch (error) {
      await browser.close();
      throw error;
    }
  }

  useProfile(profile: SelectorProfile): void {
    this.resolver = new ProfileResolver(profile, this.page);
    this.elementTimeoutMs = Math.max(
      MIN_ELEMENT_TIMEOUT_MS,
      profile.policies?.waitFor?.timeoutMs ?? 0,
    );
  }

  private requireResolver(): ProfileResolver {
    if (!this.resolver) throw new Error("No SelectorProfile loaded; call useProfile() first.");
    return this.resolver;
  }

  private inScope(url: string): boolean {
    return inScope(this.opts.scope, url);
  }

  // Check popup origins before Chromium creates the new target. Routing still checks each request.
  private async guardPopupOrigins() {
    await this.context.exposeBinding("__hydraBlockedPopup", (_source, url: unknown) => {
      if (typeof url !== "string" || url.length > 8192 || this.inScope(url)) return;
      this.opts.recorder.recordBlockedRequest("GET", url);
      this.auditBlocked("Popup outside scope", url);
    });
    // inScope() never matches an entry that is not a full URL.
    const origins = this.opts.scope
      .filter((entry) => URL.canParse(entry))
      .map((entry) => new URL(entry).origin);
    await this.context.addInitScript((allowed) => {
      const open = window.open.bind(window);
      const notify = Reflect.get(window, "__hydraBlockedPopup");
      window.open = (url, target, features) => {
        if (!url || String(url) === "about:blank") return open(url, target, features);
        const destination = new URL(String(url), document.baseURI);
        if (destination.username || destination.password || !allowed.includes(destination.origin)) {
          void notify(destination.href.slice(0, 8192)).catch(() => undefined);
          return null;
        }
        return open(destination.href, target, features);
      };
    }, origins);
  }

  /** Stop each EventSource redirect before the browser follows it. */
  private async guardEventSourceRedirects(): Promise<void> {
    const session = await this.context.newCDPSession(this.page);
    session.on(
      "Fetch.requestPaused",
      ({ requestId, responseStatusCode, responseHeaders, request }) => {
        const redirect =
          responseStatusCode !== undefined && responseStatusCode >= 300 && responseStatusCode < 400;
        if (redirect) {
          const location = responseHeaders?.find((h) => h.name.toLowerCase() === "location")?.value;
          const next =
            location && URL.canParse(location, request.url)
              ? new URL(location, request.url).href
              : request.url;
          this.opts.recorder.recordBlockedRequest(request.method, next);
          this.blockNetwork("Redirect disabled");
        }
        const reply = redirect
          ? session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
          : session.send("Fetch.continueRequest", { requestId });
        reply.catch(() => undefined); // The page can close first.
      },
    );
    await session.send("Fetch.enable", {
      patterns: [{ urlPattern: "*", resourceType: "EventSource", requestStage: "Response" }],
    });
  }

  /** Audit a blocked request without a stop of the run. */
  private auditBlocked(reason: string, url: string): void {
    try {
      this.opts.audit(`${reason}: ${url}`);
    } catch {
      this.violation = new Error("Cannot write audit");
    }
  }

  private blockNetwork(reason: string): void {
    this.violation = new Error(reason);
    try {
      this.opts.audit(reason);
    } catch {
      this.violation = new Error("Cannot write audit");
    }
  }

  /** Serialize one action: pace, gate, run, record. */
  private run<T>(
    action: DriverAction,
    element: string | undefined,
    value: string | undefined,
    opts: ActOpts,
    fn: () => Promise<T>,
  ): Promise<T> {
    const task = this.queue.then(async () => {
      this.monitor?.activity(action);
      try {
        return await this.execute(action, element, value, opts, fn);
      } finally {
        this.monitor?.activity(null);
      }
    });
    // Keep the queue alive even if this action rejects.
    this.queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private async execute<T>(
    action: DriverAction,
    element: string | undefined,
    value: string | undefined,
    opts: ActOpts,
    fn: () => Promise<T>,
  ): Promise<T> {
    const local = localTest(this.opts.scope);
    const localEdit =
      local &&
      ["type", "clear", "select"].includes(action) &&
      !this.opts.requireFor.includes("modify");
    const risk =
      opts.risk === "destructive" || opts.risk === "changing"
        ? opts.risk
        : localEdit
          ? "read"
          : defaultRisk(action);
    const check = () => {
      const denied =
        (this.guard.blocked || this.closing ? new Error("Browser stopped") : undefined) ??
        this.violation ??
        (!this.opts.allowedActions.includes(action)
          ? new Error("Action denied: " + action)
          : action === "screenshot" && !local
            ? new Error("Screenshots disabled")
            : action === "goto"
              ? !this.inScope(value ?? "")
                ? new ScopeError("target")
                : undefined
              : !this.inScope(this.page.url())
                ? new ScopeError("current page")
                : undefined);
      if (denied) {
        this.opts.recorder.recordAction({ type: action, element, result: "blocked", risk });
        this.opts.audit(denied.message);
        throw denied;
      }
    };
    check();
    if (isGated(risk) || this.opts.requireFor.includes("read")) {
      this.monitor?.activity(action, true);
      const decision = await this.opts.gate.request({
        action,
        element,
        risk,
        reason: opts.reason ?? `${action} ${element ?? ""}`.trim(),
      });
      this.monitor?.activity(action);
      if (!decision.approved) {
        this.opts.recorder.recordAction({ type: action, element, value, result: "blocked", risk });
        throw new ApprovalDeniedError(action, element);
      }
    }

    await this.pacer.beforeAction(action);
    check();
    const start = Date.now();
    let result: T;
    try {
      result = await fn();
      this.guard.assertRunning();
      if (this.violation) throw this.violation;
      this.opts.recorder.recordAction({
        type: action,
        element,
        value,
        result: "ok",
        risk,
        durationMs: Date.now() - start,
      });
    } catch (err) {
      this.opts.recorder.recordAction({
        type: action,
        element,
        value,
        result: "error",
        risk,
        durationMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
    // A stop in this pause must not record the finished action again.
    await this.pacer.afterAction(action);
    this.guard.assertRunning();
    return result;
  }

  private waitFor(): "load" | "domcontentloaded" | "networkidle" {
    return "domcontentloaded";
  }

  goto(url: string, opts: ActOpts = {}): Promise<void> {
    return this.run("goto", undefined, url, { risk: "read", ...opts }, async () => {
      await this.page.goto(url, { waitUntil: this.waitFor() });
    });
  }

  click(element: string, opts: ActOpts = {}): Promise<void> {
    return this.run("click", element, undefined, opts, async () => {
      await this.requireResolver().locator(element).click();
    });
  }

  /** Type into a field. Uses the React native-setter path when the profile asks for it. */
  type(element: string, value: string, opts: ActOpts = {}): Promise<void> {
    return this.run("type", element, value, opts, async () => {
      const locator = this.requireResolver().locator(element);
      await locator.fill(value);
      // Fire input/change so React-controlled inputs register the value.
      await locator.evaluate((el, v) => {
        const node = el as HTMLInputElement | HTMLTextAreaElement;
        const proto = Object.getPrototypeOf(node);
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        setter?.call(node, v);
        node.dispatchEvent(new Event("input", { bubbles: true }));
        node.dispatchEvent(new Event("change", { bubbles: true }));
      }, value);
    });
  }

  clear(element: string, opts: ActOpts = {}): Promise<void> {
    return this.run("clear", element, undefined, opts, async () => {
      await this.requireResolver().locator(element).fill("");
    });
  }

  select(element: string, value: string, opts: ActOpts = {}): Promise<void> {
    return this.run("select", element, value, opts, async () => {
      await this.requireResolver().locator(element).selectOption(value);
    });
  }

  hover(element: string, opts: ActOpts = {}): Promise<void> {
    return this.run("hover", element, undefined, opts, async () => {
      await this.requireResolver().locator(element).hover();
    });
  }

  press(element: string, key: string, opts: ActOpts = {}): Promise<void> {
    return this.run("press", element, key, opts, async () => {
      await this.requireResolver().locator(element).press(key);
    });
  }

  scroll(element: string, opts: ActOpts = {}): Promise<void> {
    return this.run("scroll", element, undefined, { risk: "read", ...opts }, async () => {
      await this.requireResolver().locator(element).scrollIntoViewIfNeeded();
    });
  }

  upload(element: string, files: string[], opts: ActOpts = {}): Promise<void> {
    return this.run("upload", element, files.join(","), opts, async () => {
      await this.requireResolver().locator(element).setInputFiles(files);
    });
  }

  waitForElement(element: string, opts: ActOpts = {}): Promise<void> {
    return this.run("waitFor", element, undefined, { risk: "read", ...opts }, async () => {
      await this.requireResolver().locator(element).waitFor({
        state: "visible",
        timeout: this.elementTimeoutMs,
      });
    });
  }

  readText(element: string, opts: ActOpts = {}): Promise<string> {
    return this.run("readText", element, undefined, { risk: "read", ...opts }, async () => {
      return this.requireResolver().locator(element).innerText();
    });
  }

  readDom(opts: ActOpts = {}): Promise<{ html: string; text: string }> {
    return this.run("readDom", undefined, undefined, { risk: "read", ...opts }, async () => {
      const html = await this.page.content();
      const text = await this.page.evaluate(() => document.body?.innerText ?? "");
      this.opts.recorder.recordSnapshot(html, text);
      return { html, text };
    });
  }

  screenshot(path: string, opts: ActOpts = {}): Promise<void> {
    return this.run("screenshot", undefined, path, { risk: "read", ...opts }, async () => {
      await this.page.screenshot({
        path,
        mask: [
          this.page.locator("input, textarea, select, [contenteditable], [data-sensitive], iframe"),
        ],
      });
      this.opts.recorder.addScreenshot(path);
    });
  }

  /** Current page URL (not an action; no pacing/gating). */
  url(): string {
    return this.page.url();
  }

  /** Check the element under the readText policy. */
  async exists(element: string): Promise<boolean> {
    return this.run(
      "readText",
      element,
      undefined,
      {},
      async () => (await this.requireResolver().locator(element).count()) > 0,
    );
  }

  /** Audit a global stop once and close the browser. */
  private async halt() {
    this.violation ??= new Error("Global browser stop");
    try {
      if (!this.stopAudited) {
        this.stopAudited = true;
        this.opts.audit("Global browser stop");
      }
    } finally {
      await this.dispose();
    }
  }

  private dispose() {
    this.closing = true;
    this.guard.release();
    return (this.shutdown ??= (async () => {
      this.monitor?.transition("closing");
      try {
        try {
          await this.context.close();
        } finally {
          await this.browser.close();
        }
        this.monitor?.transition("closed");
      } catch (error) {
        this.monitor?.transition("failed");
        throw error;
      }
    })());
  }

  async close(): Promise<void> {
    if (!this.guard.blocked) await this.queue;
    // This call can find the stop before the timer does.
    if (!this.guard.blocked) await this.dispose();
    if (this.guard.blocked) await this.halt();
    if (this.violation) throw this.violation;
  }
}

/**
 * Launch a driver, preferring Playwright's bundled Chromium but falling back to
 * an installed Google Chrome if no bundled browser is present. Override with
 * `HYDRA_BROWSER_CHANNEL` (e.g. "chrome") or `HYDRA_BROWSER_EXECUTABLE`.
 */
export async function launchDriver(opts: DriverOptions): Promise<BrowserDriver> {
  const envChannel = process.env.HYDRA_BROWSER_CHANNEL;
  const envExec = process.env.HYDRA_BROWSER_EXECUTABLE;
  if (!opts.automationConsent) return BrowserDriver.launch(opts);
  if (envExec) return BrowserDriver.launch({ ...opts, executablePath: envExec });
  if (envChannel) return BrowserDriver.launch({ ...opts, channel: envChannel });
  const launchGuard = new SessionGuard();
  try {
    return await BrowserDriver.launch(opts);
  } catch (error) {
    if (error instanceof ContextRegistrationError) throw error;
    launchGuard.assertRunning();
    return BrowserDriver.launch({ ...opts, channel: "chrome" });
  }
}
