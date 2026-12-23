import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type {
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

export class ScopeError extends Error {
  constructor(url: string) {
    super(`URL out of scope: ${url}`);
    this.name = "ScopeError";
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
  headless?: boolean;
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
  private resolver?: ProfileResolver;

  private constructor(
    private readonly browser: Browser,
    private readonly context: BrowserContext,
    private readonly page: Page,
    private readonly opts: DriverOptions,
    private readonly pacer: Pacer,
  ) {}

  static async launch(opts: DriverOptions): Promise<BrowserDriver> {
    if (!opts.automationConsent) {
      opts.audit("Missing automationConsent");
      throw new Error("Missing automationConsent");
    }
    const launchOpts: Parameters<typeof chromium.launch>[0] = { headless: opts.headless ?? true };
    if (opts.channel) launchOpts.channel = opts.channel;
    if (opts.executablePath) launchOpts.executablePath = opts.executablePath;
    const browser = await chromium.launch(launchOpts);
    try {
      const context = await browser.newContext({ serviceWorkers: "block" });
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
      const driver = new BrowserDriver(browser, context, page, opts, pacer);
      await context.routeWebSocket("**/*", async (socket) => {
        const address = socket.url().replace(/^ws(s?):/, "http$1:");
        if (
          !driver.violation &&
          localTest(opts.scope) &&
          driver.inScope(address) &&
          driver.inScope(page.url())
        ) {
          socket.connectToServer();
          return;
        }
        driver.blockNetwork("WebSocket disabled");
        await socket.close();
      });
      await context.route("**/*", async (route) => {
        let url = route.request().url();
        try {
          if (driver.violation) return await route.abort();
          if (!driver.inScope(url)) {
            driver.blockNetwork("Request outside scope");
            return await route.abort();
          }
          // Playwright does not route subsequent hops of an HTTP redirect.
          for (let hop = 0; ; hop++) {
            const response = await route.fetch({ maxRedirects: 0, ...(hop ? { url } : {}) });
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
                !["GET", "HEAD"].includes(route.request().method())
              ) {
                driver.blockNetwork("Redirect disabled");
                return await route.abort();
              }
              url = next;
            } finally {
              await response.dispose();
            }
          }
        } catch {
          if (!page.isClosed()) driver.blockNetwork("Request failed");
          await route.abort().catch(() => undefined);
        }
      });
      page.on("framenavigated", (frame) => {
        if (!driver.inScope(frame.url())) driver.blockNetwork("Navigation outside scope");
      });
      return driver;
    } catch (error) {
      await browser.close();
      throw error;
    }
  }

  useProfile(profile: SelectorProfile): void {
    this.resolver = new ProfileResolver(profile, this.page);
  }

  private requireResolver(): ProfileResolver {
    if (!this.resolver) throw new Error("No SelectorProfile loaded; call useProfile() first.");
    return this.resolver;
  }

  private inScope(url: string): boolean {
    return inScope(this.opts.scope, url);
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
    const task = this.queue.then(() => this.execute(action, element, value, opts, fn));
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
      const decision = await this.opts.gate.request({
        action,
        element,
        risk,
        reason: opts.reason ?? `${action} ${element ?? ""}`.trim(),
      });
      if (!decision.approved) {
        this.opts.recorder.recordAction({ type: action, element, value, result: "blocked", risk });
        throw new ApprovalDeniedError(action, element);
      }
    }

    await this.pacer.beforeAction(action);
    check();
    const start = Date.now();
    try {
      const result = await fn();
      if (this.violation) throw this.violation;
      this.opts.recorder.recordAction({
        type: action,
        element,
        value,
        result: "ok",
        risk,
        durationMs: Date.now() - start,
      });
      await this.pacer.afterAction(action);
      return result;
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
      await this.requireResolver().locator(element).waitFor({ state: "visible" });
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

  async close(): Promise<void> {
    await this.queue.catch(() => undefined);
    try {
      await this.context.close();
    } finally {
      await this.browser.close();
    }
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
  try {
    return await BrowserDriver.launch(opts);
  } catch {
    return BrowserDriver.launch({ ...opts, channel: "chrome" });
  }
}
