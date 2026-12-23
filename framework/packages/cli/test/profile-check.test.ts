import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { launchDriver } from "@hydra/execution";
import { profileCheck } from "../src/profile-check.js";

vi.mock("@hydra/execution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hydra/execution")>()),
  launchDriver: vi.fn(),
}));

it("uses the page origin as the scope", async () => {
  const driver = { useProfile: vi.fn(), goto: vi.fn(), exists: async () => true, close: vi.fn() };
  vi.mocked(launchDriver).mockResolvedValue(driver as never);
  const url = "https://app.test/deep/login?x=1";
  const result = await profileCheck({
    profile: resolve("examples/sample-sut/profile.yaml"),
    url,
  });
  expect(result.ok).toBe(true);
  expect(vi.mocked(launchDriver).mock.calls[0]![0].scope).toEqual(["https://app.test/"]);
  expect(driver.goto).toHaveBeenCalledWith(url);
});
