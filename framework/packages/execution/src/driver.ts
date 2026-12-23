import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright";
import type { ActionRisk, DriverAction, PacingSpec, SelectorProfile } from "@hydra/contracts";
import { Pacer, type Sleep } from "./pacing.js";
import { ProfileResolver } from "./profile.js";
import { defaultRisk, isGated, type ApprovalGate } from "./risk.js";
import type { TraceRecorder } from "./trace.js";

export class ApprovalDeniedError extends Error {
  constructor(public readonly action: DriverAction, public readonly element?: string) {
    super(`Approval denied for ${action}${element ? ` on ${element}` : ""}`);
    this.name = "ApprovalDeniedError";
  }
}

export class ScopeError extends Error {
  constructor(url: string) {
    super(`URL out of scope: ${url}`);
    this.name = "ScopeError";
  }
}

export interface DriverOptions {
  scope: string[];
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
 * One browser context per driver. All actions run through a single serial queue,
 * so no two actions touch the page at once. Read actions run free; changing and
 * destructive actions pass through the approval gate first.
 */
export class BrowserDriver {
  private queue: Promise<unknown> = Promise.resolve();
  private resolver?: ProfileResolver;

  private constructor(
    private readonly browser: Browser,
    private readonly context: BrowserContext,
    private readonly page: Page,
    private readonly opts: DriverOptions,
    private readonly pacer: Pacer,
  ) {}

  static async launch(opts: DriverOptions): Promise<BrowserDriver> {
    const launchOpts: Parameters<typeof chromium.launch>[0] = { headless: opts.headless ?? true };
    if (opts.channel) launchOpts.channel = opts.channel;
    if (opts.executablePath) launchOpts.executablePath = opts.executablePath;
    const browser = await chromium.launch(launchOpts);
    const context = await browser.newContext();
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
    return new BrowserDriver(browser, context, page, opts, pacer);
  }

  useProfile(profile: SelectorProfile): void {
    this.resolver = new ProfileResolver(profile, this.page);
  }

  private requireResolver(): ProfileResolver {
    if (!this.resolver) throw new Error("No SelectorProfile loaded; call useProfile() first.");
    return this.resolver;
  }

  private inScope(url: string): boolean {
    return this.opts.scope.some((prefix) => url.startsWith(prefix));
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
    const risk: ActionRisk = opts.risk ?? defaultRisk(action);

    if (isGated(risk)) {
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
    const start = Date.now();
    try {
      const result = await fn();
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
    if (!this.inScope(url)) throw new ScopeError(url);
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
      await this.page.screenshot({ path });
      this.opts.recorder.addScreenshot(path);
    });
  }

  /** Current page URL (not an action; no pacing/gating). */
  url(): string {
    return this.page.url();
  }

  /** Does a profile element resolve on the current page? Read-only; not traced. */
  async exists(element: string): Promise<boolean> {
    return (await this.requireResolver().locator(element).count()) > 0;
  }

  async close(): Promise<void> {
    await this.queue.catch(() => undefined);
    await this.context.close();
    await this.browser.close();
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
  if (envExec) return BrowserDriver.launch({ ...opts, executablePath: envExec });
  if (envChannel) return BrowserDriver.launch({ ...opts, channel: envChannel });
  try {
    return await BrowserDriver.launch(opts);
  } catch {
    return BrowserDriver.launch({ ...opts, channel: "chrome" });
  }
}
