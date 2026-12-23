import {
  BrowserDriver,
  DenyAllGate,
  TraceRecorder,
  launchDriver,
  loadProfile,
} from "@hydra/execution";
import { serveDir, type StaticServer } from "./static-server.js";

export interface ProfileCheckOptions {
  profile: string;
  url: string;
  /** Serve this local directory at the URL's port before checking. */
  serve?: string;
  headed?: boolean;
}

export interface ProfileCheckResult {
  ok: boolean;
  present: string[];
  missing: string[];
}

/**
 * Load a SelectorProfile and verify every element resolves on a live page.
 * The driver permits only navigation and inspection. Reports missing elements.
 */
export async function profileCheck(opts: ProfileCheckOptions): Promise<ProfileCheckResult> {
  const profile = loadProfile(opts.profile);

  let server: StaticServer | undefined;
  if (opts.serve) {
    const port = Number(new URL(opts.url).port || "80");
    server = await serveDir(opts.serve, port);
  }

  const recorder = new TraceRecorder({
    attemptId: "profile-check",
    runId: "profile-check",
    targetId: profile.app,
    scenarioId: "profile-check",
    surfaceId: "profile-check",
    payloadId: "profile-check",
  });

  const present: string[] = [];
  const missing: string[] = [];
  let driver: BrowserDriver | undefined;
  try {
    driver = await launchDriver({
      automationConsent: true, // The explicit profile check permits only navigation and inspection.
      allowedActions: ["goto", "readText"],
      requireFor: [],
      audit: (reason) => console.error(reason),
      // The page can load files from any path of its own origin.
      scope: [new URL(opts.url).origin + "/"],
      pacing: { mode: "aggressive", minDelayMs: 0, maxDelayMs: 0, readingPauseMs: 0 },
      gate: new DenyAllGate(),
      recorder,
      headless: !opts.headed,
    });
    driver.useProfile(profile);
    await driver.goto(opts.url);

    for (const name of Object.keys(profile.elements)) {
      if (await driver.exists(name)) present.push(name);
      else missing.push(name);
    }
  } finally {
    try {
      await driver?.close();
    } finally {
      await server?.close();
    }
  }

  return { ok: missing.length === 0, present, missing };
}
