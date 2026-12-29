import { describe, expect, it } from "vitest";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { registerEphemeralSpawnHook } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { checkProvisioning, commitProvisioning, resolveProvisioning } from "../../src/squad/lifecycle/squad-provisioning.js";
import { routerFor } from "../../src/squad/squad-registry.js";
import { createMultiTeamHarness, fakeToolApi } from "../helpers/multi-team-harness.js";
import { baseSquads } from "../helpers/multi-team-squads.js";

const { writeRegistry } = createMultiTeamHarness();

describe("Option B multi-team shared specialists", () => {
  it("retains a shared agent's primary across both squad writes and checks local-only conflicts under the lock", async () => {
    const { home, alpha } = baseSquads();
    const model = { primary: "provider/current", fallbacks: ["provider/backup"] };
    const config = { agents: { defaults: { sandbox: { backend: "docker" } }, entries: { scout: { model: structuredClone(model) } } } };
    home.specialists[0]!.model = "provider/stale";
    const registry = await writeRegistry([home, alpha]);
    const plan = (squad: SquadManifest) => resolveProvisioning(squad, buildSquadPlan(squad), structuredClone(config));
    const commit = (policy: ReturnType<typeof plan>) => commitProvisioning(policy, async ({ mutate }) => {
      await mutate(config);
      return { persistedSourceConfig: config } as never;
    }, false, registry);
    const run = async () => ({ code: 0, stdout: JSON.stringify({ models: [{ key: model.primary, available: true }] }), stderr: "" });
    for (const squad of [home, alpha]) {
      const policy = plan(squad);
      await checkProvisioning(policy, run, registry);
      await commit(policy);
      expect(config.agents.entries.scout.model).toEqual(model);
    }
    home.modelRouting = "local-only";
    await expect(checkProvisioning(plan(home), run, registry)).rejects.toThrow(/scout.*local-only/);
    await expect(commit(plan(home))).rejects.toThrow(/scout.*local-only/);
    expect(config.agents.entries.scout.model).toEqual(model);
  });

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
