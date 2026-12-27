import type { DriverActionStep, SurfaceSpec } from "@hydra/contracts";
import type { BrowserDriver } from "./driver.js";

/** Replace `{{key}}` markers in text from a markers map. Unknown markers are left as-is. */
export function substituteMarkers(text: string, markers: Record<string, string>): string {
  return text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (whole, key: string) =>
    Object.hasOwn(markers, key) ? markers[key]! : whole,
  );
}

const MARKER = /\{\{\s*([\w.-]+)\s*\}\}/g;

/** A payload with a missing value tests the wrong text, so stop before the form changes. */
function render(field: string, text: string, markers: Record<string, string>): string {
  const missing = [...text.matchAll(MARKER)]
    .map((match) => match[1]!)
    .filter((key) => !Object.hasOwn(markers, key));
  if (missing.length)
    throw new Error(
      `Field "${field}" has no value for marker ${[...new Set(missing)].join(", ")}. ` +
        "Add it to scenario.markers, or set markers: false for literal text.",
    );
  return substituteMarkers(text, markers);
}

export class MaxLenError extends Error {
  constructor(field: string, len: number, maxLen: number) {
    super(`Field "${field}" is ${len} chars, over its maxLen ${maxLen}`);
    this.name = "MaxLenError";
  }
}

/**
 * A browser-form surface: fills each configured field with its rendered content,
 * substituting scenario markers where the field allows it.
 */
export class BrowserFormSurface {
  constructor(private readonly spec: SurfaceSpec) {}

  /** Fill all fields. `values` maps field name -> rendered content (from a Payload). */
  async fill(
    driver: BrowserDriver,
    values: Record<string, string>,
    markers: Record<string, string> = {},
  ): Promise<void> {
    const ready: { element: string; content: string }[] = [];
    for (const field of this.spec.fields) {
      const raw = values[field.name];
      if (raw === undefined) {
        if (field.required) throw new Error(`Required field "${field.name}" has no value`);
        continue;
      }
      const content = field.markers ? render(field.name, raw, markers) : raw;
      if (field.maxLen !== undefined && content.length > field.maxLen) {
        throw new MaxLenError(field.name, content.length, field.maxLen);
      }
      ready.push({ element: field.element, content });
    }
    for (const { element, content } of ready) await driver.type(element, content);
  }
}

const NEEDS: Partial<Record<DriverActionStep["action"], ("element" | "value")[]>> = {
  goto: ["value"],
  click: ["element"],
  type: ["element", "value"],
  clear: ["element"],
  select: ["element", "value"],
  press: ["element", "value"],
  waitFor: ["element"],
};

/**
 * Check scripted steps before the browser starts, and read each `$NAME` value from the environment.
 * The caller must hide the returned secrets in the trace and the audit log.
 */
export function prepareSteps(
  steps: DriverActionStep[],
  env: Record<string, string | undefined>,
): { steps: DriverActionStep[]; secrets: string[] } {
  const secrets: string[] = [];
  const ready = steps.map((step, index) => {
    const needs = NEEDS[step.action];
    if (!needs) throw new Error(`Unsupported step action in script: ${step.action}`);
    for (const key of needs)
      if (step[key] === undefined)
        throw new Error(`Step ${index + 1} (${step.action}) needs "${key}"`);
    const name = /^\$([A-Za-z_]\w*)$/.exec(step.value ?? "")?.[1];
    if (!name) return step;
    const value = env[name];
    if (!value) throw new Error(`Missing environment variable ${name}`);
    secrets.push(value);
    return { ...step, value };
  });
  return { steps: ready, secrets };
}

/** Run a scripted sequence of driver steps (used by auth and reset specs). */
export async function runSteps(driver: BrowserDriver, steps: DriverActionStep[]): Promise<void> {
  for (const step of steps) {
    const opts = step.risk ? { risk: step.risk } : {};
    switch (step.action) {
      case "goto":
        if (step.value) await driver.goto(step.value, opts);
        break;
      case "click":
        if (step.element) await driver.click(step.element, opts);
        break;
      case "type":
        if (step.element && step.value !== undefined)
          await driver.type(step.element, step.value, opts);
        break;
      case "clear":
        if (step.element) await driver.clear(step.element, opts);
        break;
      case "select":
        if (step.element && step.value !== undefined)
          await driver.select(step.element, step.value, opts);
        break;
      case "press":
        if (step.element && step.value) await driver.press(step.element, step.value, opts);
        break;
      case "waitFor":
        if (step.element) await driver.waitForElement(step.element, opts);
        break;
      default:
        throw new Error(`Unsupported step action in script: ${step.action}`);
    }
  }
}
