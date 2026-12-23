import { describe, expect, it } from "vitest";
import { Pacer } from "../src/pacing.js";
import type { PacingSpec } from "@hydra/contracts";

const human: PacingSpec = { mode: "human", minDelayMs: 800, maxDelayMs: 2500, readingPauseMs: 3000 };
const aggressive: PacingSpec = { mode: "aggressive", minDelayMs: 0, maxDelayMs: 0, readingPauseMs: 0 };

describe("Pacer", () => {
  it("human delay stays within [min, max]", () => {
    const lo = new Pacer(human, () => 0);
    const hi = new Pacer(human, () => 1);
    expect(lo.delayFor("click")).toBe(800);
    expect(hi.delayFor("click")).toBe(2500);
  });

  it("human adds a reading pause only after read actions", () => {
    const p = new Pacer(human, () => 0.5);
    expect(p.readingPauseFor("goto")).toBeGreaterThan(0);
    expect(p.readingPauseFor("click")).toBe(0);
  });

  it("aggressive mode has no delay and no reading pause", () => {
    const p = new Pacer(aggressive, () => 0.5);
    expect(p.delayFor("click")).toBe(0);
    expect(p.readingPauseFor("goto")).toBe(0);
  });

  it("beforeAction actually sleeps the computed delay", async () => {
    const slept: number[] = [];
    const p = new Pacer(human, () => 0, async (ms) => void slept.push(ms));
    await p.beforeAction("click");
    expect(slept).toEqual([800]);
  });
});
