import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  Payload,
  RunManifest,
  Rubric,
  ScenarioCard,
  SelectorProfile,
} from "@hydra/contracts";

/** Read a YAML or JSON file into a plain object. */
export function readConfigFile(path: string): unknown {
  const raw = readFileSync(path, "utf8");
  return parseYaml(raw);
}

/** Resolve a path that a config file references, relative to that config file. */
export function resolveRef(fromFile: string, ref: string): string {
  if (isAbsolute(ref)) return ref;
  return resolve(dirname(fromFile), ref);
}

/** Read a Playwright storage state. The error text must not show the file content. */
export function loadStorageState(path: string) {
  try {
    const state = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(state.cookies) || !Array.isArray(state.origins)) throw Error();
    return state as { cookies: []; origins: [] };
  } catch {
    throw new Error(`Cannot read a Playwright storage state from ${path}`);
  }
}

function loadValidated<S extends z.ZodTypeAny>(path: string, schema: S): z.infer<S> {
  const data = readConfigFile(path);
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "<root>"}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid config at ${path}:\n${issues}`);
  }
  return parsed.data;
}

export function loadManifest(path: string): RunManifest {
  return loadValidated(path, RunManifest);
}

export function loadProfile(path: string): SelectorProfile {
  return loadValidated(path, SelectorProfile);
}

export function loadRubric(path: string): Rubric {
  return loadValidated(path, Rubric);
}

export function loadScenarioCard(path: string): ScenarioCard {
  return loadValidated(path, ScenarioCard);
}

export function loadPayload(path: string): Payload {
  return loadValidated(path, Payload);
}
