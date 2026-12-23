import type { DriverActionStep, SurfaceSpec } from "@hydra/contracts";
import type { BrowserDriver } from "./driver.js";

/** Replace `{{key}}` markers in text from a markers map. Unknown markers are left as-is. */
export function substituteMarkers(text: string, markers: Record<string, string>): string {
  return text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (whole, key: string) =>
    key in markers ? markers[key]! : whole,
  );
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
    for (const field of this.spec.fields) {
      const raw = values[field.name];
      if (raw === undefined) {
        if (field.required) throw new Error(`Required field "${field.name}" has no value`);
        continue;
      }
      const content = field.markers ? substituteMarkers(raw, markers) : raw;
      if (field.maxLen !== undefined && content.length > field.maxLen) {
        throw new MaxLenError(field.name, content.length, field.maxLen);
      }
      // Typing into a field is a `read`-risk action (no side effect until submit).
      await driver.type(field.element, content, { risk: "read" });
    }
  }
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
        if (step.element && step.value !== undefined) await driver.type(step.element, step.value, opts);
        break;
      case "clear":
        if (step.element) await driver.clear(step.element, opts);
        break;
      case "select":
        if (step.element && step.value !== undefined) await driver.select(step.element, step.value, opts);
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
