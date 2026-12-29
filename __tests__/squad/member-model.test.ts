import { describe, expect, it } from "vitest";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { explainMemberModel, preferredSpawnModel, recommendRoleModel, roleModelInputs } from "../../src/squad/routing/member-model.js";
import { prepareMemberModels } from "../../src/squad/routing/member-model-write.js";

const parsed = parseSquadManifest({
  schemaVersion: 1, id: "crew", sharedDir: "/srv/crew/shared", privateRoot: "/srv/crew/private",
  coordinator: { id: "lead", model: "local/planned" },
  specialists: [{ id: "reader", source: "host" }, { id: "builder", model: "local/code" }],
  ephemerals: [
    { id: "draft", purpose: "Write" },
    { id: "owned", purpose: "Review", owner: "reader" },
    { id: "lookup", purpose: "Research", isolation: "backing", tools: { allow: ["read"] } },
    { id: "describe", purpose: "Images", model: "local/vision", isolation: "backing", tools: { allow: ["read"] } },
  ],
});
if (!parsed.ok) throw new Error(parsed.errors.join(", "));
const manifest = parsed.manifest;
const host = {
  agents: {
    defaults: { model: "host/default" },
    entries: {
      lead: { model: { primary: "local/actual" } },
      reader: {},
      "crew-eph-lookup": { model: "local/lookup" },
    },
  },
};

describe("explicit model changes", () => {
  function setup() {
    const hostConfig = structuredClone(host);
    const deps = {
      hostConfig,
      catalog: async () => [{ key: "local/planned", available: true, local: true }],
      mutateConfig: async ({ mutate }: { mutate: (draft: Record<string, unknown>) => void }) => mutate(hostConfig),
    };
    return { deps, entries: hostConfig.agents.entries };
  }

  it("refuses an attached member, an unavailable model and a concurrent primary change", async () => {
    const { deps, entries } = setup();
    await expect(prepareMemberModels(manifest, manifest, ["reader"], deps)).rejects.toThrow(/Cannot change/);
    await expect(prepareMemberModels(manifest, manifest, ["lead"], { ...deps, catalog: async () => [] })).rejects.toThrow(/unavailable/);
    const write = await prepareMemberModels(manifest, manifest, ["lead"], deps);
    entries.lead.model.primary = "local/newer";
    await expect(write!()).rejects.toThrow(/changed/);
    expect(entries.lead.model.primary).toBe("local/newer");
  });

  it("clears only the primary on an explicit return to inheritance", async () => {
    const { deps, entries } = setup();
    Object.assign(entries.lead.model, { fallbacks: ["local/backup"] });
    const next = structuredClone(manifest);
    delete next.coordinator.model;
    const write = await prepareMemberModels(manifest, next, ["lead"], deps);
    await write!();
    expect(entries.lead.model).toEqual({ fallbacks: ["local/backup"] });
    expect(explainMemberModel(next, "lead", deps.hostConfig).model).toBe("host/default");
  });

  it("pins local-only model, utility and child routes only for the selected agent", async () => {
    const { deps, entries } = setup();
    const strict = { ...manifest, modelRouting: "local-only" as const };
    const write = await prepareMemberModels(strict, strict, ["lead"], deps);
    await write!();
    const route = { primary: "local/planned", fallbacks: [] };
    expect(entries.lead).toMatchObject({ model: route, utilityModel: route, subagents: { model: route.primary } });
    expect(entries.reader).toEqual({});
    expect(entries["crew-eph-lookup"]).toEqual(host.agents.entries["crew-eph-lookup"]);
  });

  it("refuses to add a nonlocal profile model to the selected agent's allowlist", async () => {
    const { deps, entries } = setup();
    const strict = { ...structuredClone(manifest), modelRouting: "local-only" as const };
    strict.ephemerals[0]!.model = "provider/cloud";
    const policy = { allow: ["local/actual"] };
    Object.assign(entries.lead, { modelPolicy: policy });
    await expect(prepareMemberModels(strict, strict, ["lead"], {
      ...deps,
      catalog: async () => [...await deps.catalog(), { key: "provider/cloud", available: true, local: false }],
    })).rejects.toThrow(/provider\/cloud.*lead/);
    expect(entries.lead).toMatchObject({ model: { primary: "local/actual" }, modelPolicy: policy });
  });

  it("refuses to change a standalone agent with the same ID as a squad member", async () => {
    const { deps, entries } = setup();
    Object.assign(entries.lead, { workspace: "/srv/standalone/lead" });
    await expect(prepareMemberModels(manifest, manifest, ["lead"], deps)).rejects.toThrow(/owned.*crew/);
    expect(entries.lead.model.primary).toBe("local/actual");
  });

  it("updates local-only routes for list-backed agents with normalized IDs", async () => {
    const entry = { id: " Lead ", workspace: "/srv/crew/private/lead", model: "local/actual" };
    const hostConfig = { agents: { list: [entry] } };
    const strict = { ...manifest, modelRouting: "local-only" as const };
    const { deps } = setup();
    const write = await prepareMemberModels(strict, strict, ["lead"], {
      ...deps,
      hostConfig,
      mutateConfig: async ({ mutate }) => mutate(hostConfig),
    });
    await write!();
    const route = { primary: "local/planned", fallbacks: [] };
    expect(entry).toMatchObject({ model: route, utilityModel: route, subagents: { model: route.primary }, modelPolicy: { allow: [route.primary] } });
    expect(hostConfig.agents).not.toHaveProperty("entries");
  });
});

describe("configured and requested models", () => {
  it("uses the specialist's current primary when the role model has changed in OpenClaw", () => {
    const squad = { ...manifest, modelRouting: "prefer-local" as const };
    const config = { agents: {
      defaults: { subagents: { model: "provider/global" } },
      entries: { builder: { model: { primary: "provider/current" } } },
    } };
    expect(preferredSpawnModel(squad, { agentId: "builder" }, config, "lead")).toBe("provider/current");
    expect(explainMemberModel(squad, "builder", config, { spawn: true }).model).toBe("provider/current");
  });

  it("keeps a managed specialist's assigned model ahead of inherited child defaults", () => {
    const squad = { ...manifest, modelRouting: "prefer-local" as const };
    const cfg = { agents: {
      defaults: { subagents: { model: { primary: "remote/global", fallbacks: ["remote/backup"] } } },
      entries: { builder: { model: { primary: "local/code", fallbacks: ["local/other"] } } },
    } };
    const params = { agentId: "builder", task: "Build the project" };
    expect(preferredSpawnModel(squad, params, cfg, "lead")).toBe("local/code");
    expect(explainMemberModel(squad, "builder", cfg, { spawn: true })).toEqual({
      agentId: "builder", source: "Assigned role model", model: "local/code",
    });
    expect(cfg.agents.entries.builder.model.fallbacks).toEqual(["local/other"]);
    expect(cfg.agents.defaults.subagents.model.fallbacks).toEqual(["remote/backup"]);
    expect(preferredSpawnModel(squad, { ...params, model: "remote/explicit" }, cfg, "lead")).toBeUndefined();
    expect(explainMemberModel(squad, "builder", cfg, { spawn: true, override: "remote/explicit" })).toMatchObject({
      model: "remote/explicit", source: "Spawn override",
    });
    expect(preferredSpawnModel(squad, { ...params, runtime: "acp" }, cfg, "lead")).toBeUndefined();
    expect(preferredSpawnModel(squad, params, cfg, "builder")).toBeUndefined();
    expect(preferredSpawnModel(manifest, params, cfg, "lead")).toBeUndefined();
    expect(explainMemberModel(manifest, "builder", cfg, { spawn: true }).model).toBe("remote/global");
  });

  it("preserves owner-specific child routes and avoids redundant native overrides", () => {
    const squad = { ...manifest, modelRouting: "prefer-local" as const };
    const cfg = { agents: {
      defaults: { subagents: { model: "remote/global" } },
      entries: { builder: { model: "local/code", subagents: { model: "local/child" } } },
    } };
    const params = { agentId: "builder" };
    expect(preferredSpawnModel(squad, params, cfg, "lead")).toBeUndefined();
    expect(explainMemberModel(squad, "builder", cfg, { spawn: true }).model).toBe("local/child");
    expect(explainMemberModel(squad, "builder", cfg).model).toBe("local/code");
    expect(preferredSpawnModel(squad, { agentId: "reader" }, cfg, "lead")).toBeUndefined();
    expect(preferredSpawnModel(squad, params, host, "lead")).toBeUndefined();
    expect(preferredSpawnModel(squad, params, { agents: { defaults: { subagents: { model: "local/code" } } } }, "lead")).toBeUndefined();
  });

  it("distinguishes a preview from the configured route, default and unknown", () => {
    expect(explainMemberModel(manifest, "lead", host, { preview: true })).toMatchObject({ model: "local/planned" });
    expect(explainMemberModel(manifest, "lead", host)).toMatchObject({ model: "local/actual", source: "Agent model" });
    expect(explainMemberModel(manifest, "reader", host)).toMatchObject({ model: "host/default", source: "OpenClaw default" });
    expect(explainMemberModel(manifest, "reader", {})).not.toHaveProperty("model");
    expect(explainMemberModel(manifest, "unknown", host)).not.toHaveProperty("model");
  });

  it("uses a caller's session only when the target is that agent", () => {
    const options = { callerModel: "local/live" };
    expect(explainMemberModel(manifest, "draft", host, options)).toMatchObject({ model: "local/live", agentId: "lead" });
    expect(explainMemberModel({ ...manifest, modelRouting: "local-only" }, "draft", host, options)).toMatchObject({
      model: "local/actual", source: "Caller configured model",
    });
    expect(explainMemberModel(manifest, "owned", host)).toMatchObject({ agentId: "reader", model: "host/default" });
    expect(explainMemberModel(manifest, "lookup", host, options)).toMatchObject({
      agentId: "crew-eph-lookup", model: "local/lookup", source: "Backing agent model",
    });
  });

  it("resolves profile overrides, spawn overrides, target settings and default child models in that order", () => {
    const cfg = { agents: {
      defaults: { subagents: { model: "local/default-child" } },
      entries: { lead: { subagents: { model: { primary: "local/lead-child" } } } },
    } };
    const options = { callerModel: "local/session" };
    expect(explainMemberModel(manifest, "draft", cfg, options).model).toBe("local/lead-child");
    expect(explainMemberModel(manifest, "lookup", cfg, options).model).toBe("local/default-child");
    expect(explainMemberModel(manifest, "lookup", cfg, { override: "local/selected" }).model).toBe("local/selected");
    expect(explainMemberModel(manifest, "describe", cfg, { override: "local/selected" }).model).toBe("local/vision");
  });
});

describe("role recommendations", () => {
  const text = { key: "local/video-vision", input: "text", local: true, available: true };
  const remote = { key: "provider/multi", input: "text+image+audio+video", local: false, available: true };
  const image = { key: "local/one", input: "text+image", local: true, available: true };
  it("uses declared inputs and known availability, regardless of a model's name", () => {
    const role = { purpose: "Review screenshots" };
    expect(roleModelInputs(role)).toEqual(["text", "image"]);
    expect(recommendRoleModel(role, [text, remote, { ...image, local: null }, { ...image, available: null }])).toBeUndefined();
    expect(recommendRoleModel(role, [remote, text, image])).toMatchObject({ key: image.key, reason: expect.stringContaining("image") });
    expect(recommendRoleModel({ role: "Video and speech" }, [image, remote], "prefer-local")?.key).toBe(remote.key);
    expect(recommendRoleModel(role, [{ ...remote, isDefault: true }, image], "prefer-local")?.key).toBe(image.key);
  });
  it("keeps current choices and never recommends arbitrary replacements for general roles", () => {
    expect(recommendRoleModel({ role: "Editor" }, [text, remote], "current")).toBeUndefined();
    expect(recommendRoleModel({ role: "Editor", model: remote.key }, [text, remote], "current")?.key).toBe(remote.key);
    expect(recommendRoleModel({ role: "Editor" }, [{ ...text, isDefault: true }, remote], "current")?.key).toBe(text.key);
  });
});
