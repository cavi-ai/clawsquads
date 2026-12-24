import { describe, expect, it } from "vitest";

import { buildSquadPlanContext } from "../../src/squad/lifecycle/squad-plan-context.js";
import type { SquadRegistry } from "../../src/squad/squad-registry.js";

describe("squad plan context", () => {
  it("names each model's provider in lower case, so one provider is listed once", async () => {
    const models = [
      { key: "OpenAI/gpt-5", available: true },
      { key: "openai/gpt-5-mini", available: true },
      { key: "plain-model", available: true },
    ];
    const context = await buildSquadPlanContext({
      registry: { list: () => [] } as unknown as SquadRegistry,
      run: async (args) => ({ code: 0, stdout: args[0] === "models" ? JSON.stringify({ models }) : "[]", stderr: "" }),
      readHostConfig: () => ({ agents: { list: [{ id: "main", workspace: "/w/main" }] } }),
      stat: async () => ({ isDirectory: () => true }),
    });

    expect(context.models.map((model) => model.provider)).toEqual(["openai", "openai", "default"]);
    expect(context.providersAvailable).toEqual(["default", "openai"]);
  });
});
