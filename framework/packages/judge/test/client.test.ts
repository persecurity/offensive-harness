import { it, expect, vi } from "vitest";
import { OpenRouterClient } from "../src/client.js";
const catalog = {
  data: [{ id: "sample/model", supported_parameters: ["temperature"], context_length: 8192 }],
};
const request = {
  nodeId: "leaf",
  attemptId: "a",
  evidenceVersion: 2,
  rubricId: "r",
  rubricVersion: "v1",
  criterion: "local test text",
  model: "openrouter/sample/model",
};
const records = [{ id: "0".repeat(64), content: "response token=private" }];
const response = () =>
  Response.json({
    choices: [{ finish_reason: "stop", message: { content: "satisfied" } }],
    usage: { prompt_tokens: 120, completion_tokens: 2, cost: 0.005 },
  });
it.each([
  { model: "other/model" },
  { options: { max_tokens: 5 } },
  { options: { temperature: 3 } },
  { options: { tools: [] } },
])("rejects invalid provider settings %# before transport", async (change) => {
  const send = vi.fn();
  const client = new OpenRouterClient(catalog, "dummy", send);
  await expect(client.assess({ ...request, ...change }, records)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
it("measures each attempt without retaining text or credentials", async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 429 }))
    .mockResolvedValueOnce(response());
  const client = new OpenRouterClient(catalog, "dummy", send);
  const result = await client.assess(request, records);
  expect(result.outcome).toBe("satisfied");
  expect(result.calls).toHaveLength(2);
  expect(result.calls[0]).toMatchObject({
    finishReason: "rate_limit",
    inputTokens: null,
    costUsd: null,
  });
  expect(result.calls[1]).toMatchObject({
    finishReason: "stop",
    inputTokens: 120,
    outputTokens: 2,
    costUsd: 0.005,
  });
  expect(result.calls[1]!.contextBytes).toBeGreaterThan(result.calls[1]!.evidenceBytes);
  expect(JSON.stringify(result)).not.toMatch(/dummy|private|local test text|response token/);
  expect(send.mock.calls[0]![1].body).not.toContain("private");
});
it("discards unexpected model text and leaves cost unknown", async () => {
  const send = vi
    .fn()
    .mockResolvedValue(
      Response.json({ choices: [{ finish_reason: "stop", message: { content: "secret reply" } }] }),
    );
  const result = await new OpenRouterClient(catalog, "dummy", send).assess(request, records);
  expect(result.outcome).toBeNull();
  expect(result.calls[0]?.costUsd).toBeNull();
  expect(JSON.stringify(result)).not.toContain("secret reply");
});
it("never persists provider errors", async () => {
  const result = await new OpenRouterClient(
    catalog,
    "dummy",
    vi.fn().mockRejectedValue(Error("private")),
  ).assess(request, records);
  expect(result.calls[0]?.finishReason).toBe("error");
  expect(JSON.stringify(result)).not.toContain("private");
});
