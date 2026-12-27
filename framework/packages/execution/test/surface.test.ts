import { describe, expect, it, vi } from "vitest";
import { BrowserFormSurface, prepareSteps, substituteMarkers } from "../src/surface.js";

describe("substituteMarkers", () => {
  it("replaces known markers and leaves unknown ones", () => {
    const out = substituteMarkers("Hello {{principal}}, code {{missing}}", { principal: "team" });
    expect(out).toBe("Hello team, code {{missing}}");
  });

  it("tolerates whitespace inside the braces", () => {
    expect(substituteMarkers("{{ name }}", { name: "x" })).toBe("x");
  });
});

describe("BrowserFormSurface", () => {
  const field = { kind: "input" as const, required: true };
  const surface = (markers: boolean) =>
    new BrowserFormSurface({
      id: "s",
      kind: "browser-form",
      fields: [
        { ...field, name: "a", element: "s.a", markers: false },
        { ...field, name: "b", element: "s.b", markers },
      ],
    });

  it("fills the marker values", async () => {
    const type = vi.fn();
    await surface(true).fill({ type } as never, { a: "x", b: "Hi {{who}}" }, { who: "team" });
    expect(type.mock.calls).toEqual([
      ["s.a", "x"],
      ["s.b", "Hi team"],
    ]);
  });

  it.each(["who", "constructor"])("stops before the first edit if %s has no value", async (key) => {
    const type = vi.fn();
    await expect(
      surface(true).fill({ type } as never, { a: "x", b: `Hi {{${key}}}` }),
    ).rejects.toThrow(`no value for marker ${key}`);
    expect(type).not.toHaveBeenCalled();
  });

  it("keeps literal braces in a field without markers", async () => {
    const type = vi.fn();
    await surface(false).fill({ type } as never, { a: "x", b: "{{config}}" });
    expect(type).toHaveBeenLastCalledWith("s.b", "{{config}}");
  });
});

describe("prepareSteps", () => {
  it("reads a value from the environment and reports it as a secret", () => {
    const steps = [
      { action: "type" as const, element: "user", value: "alice" },
      { action: "type" as const, element: "pass", value: "$APP_PASS" },
    ];
    expect(prepareSteps(steps, { APP_PASS: "pw" })).toEqual({
      steps: [steps[0], { ...steps[1], value: "pw" }],
      secrets: ["pw"],
    });
  });

  it.each([
    [
      { action: "type", element: "pass", value: "$APP_PASS" },
      "Missing environment variable APP_PASS",
    ],
    [{ action: "click" }, 'Step 1 (click) needs "element"'],
    [{ action: "type", element: "pass" }, 'Step 1 (type) needs "value"'],
    [{ action: "drag", element: "x" }, "Unsupported step action"],
  ])("rejects %j", (step, message) =>
    expect(() => prepareSteps([step as never], {})).toThrow(message),
  );
});
