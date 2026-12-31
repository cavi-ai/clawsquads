import { describe, expect, it } from "vitest";
import { registerEphemeralSpawnHook } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { routerFor } from "../../src/squad/squad-registry.js";
import { createMultiTeamHarness, fakeToolApi } from "../helpers/multi-team-harness.js";
import { baseSquads } from "../helpers/multi-team-squads.js";

const { writeRegistry } = createMultiTeamHarness();

describe("shared specialist model routing", () => {
  it.each(["home", "consumer"])("enforces the %s squad's local-only policy on shared native sessions", async (side) => {
    const { home, alpha, beta } = baseSquads();
    const key = "llama-cpp/local";
    const strict = side === "home" ? home : alpha;
    strict.modelRouting = "local-only";
    for (const member of [strict.coordinator, ...strict.specialists]) member.model = key;
    const registry = await writeRegistry([home, alpha, beta]);
    const model = { primary: key, fallbacks: [] };
    const scout = { model, utilityModel: model, subagents: { model }, modelPolicy: { allow: [key] } };
    const { api, emit } = fakeToolApi(() => ({}));
    registerEphemeralSpawnHook(api, {
      router: routerFor(registry), squadsForProfile: () => [], listManifests: () => [home, alpha, beta],
      readHostConfig: () => ({ agents: { entries: { scout } } }),
      run: async () => ({ code: 0, stdout: JSON.stringify({ models: [{ key, available: true, local: true }] }), stderr: "" }),
    });
    for (const toolName of ["sessions_spawn", "sessions_create"]) {
      const launch = (agentId: string, extra = {}) =>
        emit("before_tool_call", { toolName, params: { agentId: "scout", ...extra } }, { agentId });
      expect(await launch("alpha-lead", { model: "cloud/remote" })).toMatchObject({ block: true });
      expect(await launch("alpha-lead")).toEqual({ params: { agentId: "scout" } });
      expect(await launch("beta-lead")).toMatchObject({ block: true });
      scout.modelPolicy.allow.push("cloud/remote");
      expect(await launch("alpha-lead")).toMatchObject({ block: true });
      scout.modelPolicy.allow.pop();
    }
  });
});
