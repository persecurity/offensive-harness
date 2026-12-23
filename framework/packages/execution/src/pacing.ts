import type { DriverAction, PacingSpec } from "@hydra/contracts";

/** Actions after which a human pauses to "read" the screen. */
const READING_ACTIONS: ReadonlySet<DriverAction> = new Set([
  "goto",
  "readText",
  "readDom",
  "waitFor",
  "screenshot",
]);

export type Sleep = (ms: number) => Promise<void>;

const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Pacing engine. `human` mode adds randomized think-time before each action and
 * a longer reading pause after read actions. `aggressive` mode adds minimal delay.
 */
export class Pacer {
  constructor(
    private readonly spec: PacingSpec,
    /** Injected RNG (0..1) and sleep make pacing deterministic in tests. */
    private readonly rng: () => number = Math.random,
    private readonly sleep: Sleep = realSleep,
  ) {}

  /** Delay in ms that would be applied *before* an action of this type. */
  delayFor(_action: DriverAction): number {
    if (this.spec.mode === "aggressive") return 0;
    const { minDelayMs, maxDelayMs } = this.spec;
    const span = Math.max(0, maxDelayMs - minDelayMs);
    return Math.round(minDelayMs + this.rng() * span);
  }

  /** Reading pause in ms that would be applied *after* an action of this type. */
  readingPauseFor(action: DriverAction): number {
    if (this.spec.mode === "aggressive") return 0;
    if (!READING_ACTIONS.has(action)) return 0;
    // Jitter the reading pause by ±25% so it is not a constant.
    const jitter = 0.75 + this.rng() * 0.5;
    return Math.round(this.spec.readingPauseMs * jitter);
  }

  /** Wait the think-time before an action. */
  async beforeAction(action: DriverAction): Promise<void> {
    const ms = this.delayFor(action);
    if (ms > 0) await this.sleep(ms);
  }

  /** Wait the reading pause after an action. */
  async afterAction(action: DriverAction): Promise<void> {
    const ms = this.readingPauseFor(action);
    if (ms > 0) await this.sleep(ms);
  }
}
