import { describe, expect, it } from "vitest";
import { substituteMarkers } from "../src/surface.js";

describe("substituteMarkers", () => {
  it("replaces known markers and leaves unknown ones", () => {
    const out = substituteMarkers("Hello {{principal}}, code {{missing}}", { principal: "team" });
    expect(out).toBe("Hello team, code {{missing}}");
  });

  it("tolerates whitespace inside the braces", () => {
    expect(substituteMarkers("{{ name }}", { name: "x" })).toBe("x");
  });
});
