import { describe, expect, it } from "vitest";
import { ggufCandidates, searchGguf } from "../../src/host/catalog/gguf-discovery.js";
import { availableLocalModel, hostModelFallbacks, parseHostCatalog, strictHostRoute } from "../../src/host/catalog/model-catalog.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { enforceLocalRoutes, localSpawnTarget, setupModelIssue, verifyBoardDispatch, withSetupRouting } from "../../src/squad/routing/model-routing.js";
import type { WorkboardPort } from "../../src/host/host-port.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { instantiatePreset, loadPreset } from "../../src/templates/presets.js";
import { langGraphEngineAdapter, lobsterEngineAdapter } from "../../src/workflow/adapters/index.js";

const key = "llama-cpp/tool-model";
const local = { key, local: true, available: true };
const remote = { key: "provider/remote", local: false, available: true };
const team = {
  schemaVersion: 1,
  id: "writers",
  sharedDir: "/srv/writers/shared",
  privateRoot: "/srv/writers/private",
  coordinator: { id: "editor", role: "lead" },
  specialists: [{ id: "reviewer", source: "host", role: "reviewer", domain: "style" }],
  ephemerals: [
    { id: "read", purpose: "Review prose", isolation: "backing", tools: { allow: ["read"] } },
    { id: "report", purpose: "Summarize" },
  ],
};

function strictTeam() {
  const result = parseSquadManifest(withSetupRouting(team, "local-only", key));
  if (!result.ok) throw new Error(result.errors.join(", "));
  return result.manifest;
}

describe("squad inference routing", () => {
  it("assigns a preset role even when the attached coordinator has its short ID", async () => {
    const raw = instantiatePreset(await loadPreset("engineering-studio"), {
      squadId: "studio", coordinator: "builder", sharedDir: "/srv/studio/shared", privateRoot: "/srv/studio/private",
    });
    const result = parseSquadManifest(withSetupRouting(raw, "prefer-local", key, {
      roleModels: { builder: "local/code" },
    }));
    if (!result.ok) throw new Error(result.errors.join(", "));
    expect(result.manifest.coordinator).toMatchObject({ id: "builder", source: "host" });
    expect(result.manifest.coordinator.model).toBeUndefined();
    expect(result.manifest.specialists.find((role) => role.id === "studio-builder")?.model).toBe("local/code");
    expect(result.manifest.specialists.find((role) => role.id === "studio-reviewer")?.model).toBe(key);
    expect(() => withSetupRouting(raw, "current", undefined, { coordinatorModel: key })).toThrow(/Attached agent/);
    expect(() => withSetupRouting(raw, "current", undefined, { roleModels: { lead: key } })).toThrow(/Unknown preset role/);
  });

  it("permits offline LangGraph export, blocks remote dispatch and resume, and requires a verified Lobster route", async () => {
    const manifest = strictTeam();
    const workflow = { id: "draft", steps: [{ id: "write", title: "Write", runner: "editor" }] };
    const ctx = { manifest, workflow, env: { LANGGRAPH_API_URL: "https://example.invalid" } };
    expect(await langGraphEngineAdapter.run({ ...ctx, args: { dryRun: true } })).toMatchObject({ ok: true, status: "exported" });
    expect(await langGraphEngineAdapter.run(ctx)).toMatchObject({ ok: false, errors: [expect.stringContaining("Local-only")] });
    expect(await langGraphEngineAdapter.resume!({ ...ctx, approved: true })).toMatchObject({ ok: false, errors: [expect.stringContaining("Local-only")] });
    expect(await lobsterEngineAdapter.run(ctx)).toMatchObject({ ok: false, errors: [expect.stringContaining("native OpenClaw route verification")] });
  });

  it("projects Gateway model details like the CLI and drops stale provider readiness", () => {
    expect(parseHostCatalog([
      { provider: "Router", id: "family/model", input: ["text", "image"], tags: ["configured"], alias: "vision", local: false, available: true, contextWindow: 8192 },
      { provider: "local", id: "worker", input: [], local: true, available: false },
    ], [{ provider: "ROUTER", status: "unavailable" }])).toEqual([
      { key: "router/family/model", input: "text+image", tags: ["configured", "alias:vision"], local: false, available: null, contextWindow: 8192 },
      { key: "local/worker", tags: [], local: true, available: false },
    ]);
  });

  it("preserves nested keys and unknown facts while refusing stale discovery results", () => {
    const rows = parseHostCatalog([
      { key: "router/family/model", available: null, local: null },
      local, remote,
    ], [{ provider: "llama-cpp", status: "unavailable" }]);
    expect(rows[0]).toMatchObject({ key: "router/family/model", available: null, local: null });
    expect(rows[1]).toMatchObject({ key, local: true, available: null });
    expect(rows[2]).toMatchObject(remote);
    expect(rows.filter(availableLocalModel)).toEqual([]);
  });
  it("keeps current assignments by default, and accepts only verified local setup keys", () => {
    expect(withSetupRouting(team, "current", remote.key)).toBe(team);
    const manifest = strictTeam();
    expect(manifest.coordinator.model).toBe(key);
    expect(manifest.ephemerals.map((m) => m.model)).toEqual([key, key]);
    expect(manifest.specialists[0]?.model).toBeUndefined();
    expect(setupModelIssue(manifest, key, [local])).toBeUndefined();
    expect(setupModelIssue({ ...manifest, modelRouting: "prefer-local" }, remote.key, [remote])).toMatch(/available local/);
    expect(availableLocalModel({ ...local, available: null })).toBe(false);
    expect(availableLocalModel({ ...local, local: null })).toBe(false);
    expect(availableLocalModel({ ...local, key: "llama-cpp/*" })).toBe(false);
  });

  it("closes primary, utility, spawn and override paths without modifying the adopted agent", () => {
    const entries = {
      editor: { subagents: { allowAgents: ["reviewer"] } },
      "writers-eph-read": {},
      reviewer: { model: { primary: key, fallbacks: [remote.key] } },
    };
    const config = { agents: { entries, defaults: { model: remote.key, utilityModel: remote.key } } };
    enforceLocalRoutes(config, strictTeam());
    expect(entries.editor).toMatchObject({
      model: { primary: key, fallbacks: [] }, utilityModel: { primary: key, fallbacks: [] },
      modelPolicy: { allow: [key] }, subagents: { allowAgents: ["reviewer"], model: key },
    });
    const approved = new Set([key]);
    expect(strictHostRoute(config, "editor", approved)).toBe(true);
    expect(strictHostRoute(config, "writers-eph-read", approved)).toBe(true);
    expect(entries.reviewer).toEqual({ model: { primary: key, fallbacks: [remote.key] } });
    expect(hostModelFallbacks(config, "reviewer")).toEqual([remote.key]);
    expect(hostModelFallbacks(config, "editor")).toEqual([]);
    expect(strictHostRoute(config, "reviewer", approved)).toBe(false);
    for (const change of [
      { model: { primary: key, fallbacks: [remote.key] } },
      { utilityModel: remote.key }, { subagents: { model: remote.key } },
      { modelPolicy: { allow: [] } }, { modelPolicy: { allow: ["llama-cpp/*"] } },
    ]) {
      const editor = { ...entries.editor, ...change };
      expect(strictHostRoute({ agents: { entries: { editor } } }, "editor", approved)).toBe(false);
    }
  });

  it("preserves explicit role models, including per-owner profile overrides in native policy", () => {
    const special = "llama-cpp/writer";
    const roles = { ...team, ephemerals: [
      { ...team.ephemerals[0], model: key }, { ...team.ephemerals[1], model: special, owner: "editor" },
    ] };
    const parsed = parseSquadManifest(withSetupRouting(roles, "local-only", key));
    if (!parsed.ok) throw new Error(parsed.errors.join(", "));
    expect(parsed.manifest.ephemerals[1]?.model).toBe(special);
    const entries = { editor: {}, "writers-eph-read": {} };
    const config = { agents: { entries } };
    enforceLocalRoutes(config, parsed.manifest);
    expect(entries.editor).toMatchObject({ modelPolicy: { allow: [key, special] } });
    expect(entries["writers-eph-read"]).toMatchObject({ modelPolicy: { allow: [key] } });
    expect(strictHostRoute(config, "editor", new Set([key, special]), [special])).toBe(true);
    expect(strictHostRoute(config, "writers-eph-read", new Set([key, special]), [special])).toBe(false);
  });

  it("pins the primary when a same-agent child could inherit a live session override", () => {
    const manifest = strictTeam();
    const defaults = { model: key };
    const host = { agents: { defaults, entries: { editor: {} } } };
    expect(localSpawnTarget(manifest, "editor", {}, host).model).toBe(key);
    const child = { agents: { defaults, entries: { editor: { subagents: { model: "llama-cpp/child" } } } } };
    expect(localSpawnTarget(manifest, "editor", {}, child).model).toBeUndefined();
    expect(localSpawnTarget(manifest, "editor", { model: key }, child).model).toBe(key);
  });

  it("checks an inherited child primary when the target only specifies child fallbacks", () => {
    const editor = { model: key, utilityModel: key, subagents: { model: { fallbacks: [] } }, modelPolicy: { allow: [key] } };
    const config = { agents: { entries: { editor }, defaults: { subagents: { model: remote.key } } } };
    expect(strictHostRoute(config, "editor", new Set([key]))).toBe(false);
    expect(strictHostRoute({ agents: { entries: { editor: { ...editor, runtime: { type: "acp" } } } } }, "editor", new Set([key]))).toBe(false);
  });

  it("blocks a proposed override on an attached host and unresolved local-only primaries", () => {
    const manifest = strictTeam();
    manifest.specialists[0]!.model = key;
    const { findings } = runSquadDoctor(manifest, {
      hostAgents: [{ id: "reviewer", model: remote.key }],
      modelsFull: [{ ...local, available: null }, remote],
    });
    expect(findings).toContainEqual(expect.objectContaining({ path: "specialists.0.model", message: expect.stringContaining("would not be applied") }));
    expect(findings).toContainEqual(expect.objectContaining({ code: "local-routing", path: "coordinator.model" }));
  });

  it("restricts a local spawn to a native member or its backing on the same Gateway", () => {
    const manifest = strictTeam();
    expect(localSpawnTarget(manifest, "editor", {})).toMatchObject({ agentId: "editor" });
    expect(localSpawnTarget(manifest, "editor", { agentId: "writers-eph-read", model: key })).toEqual({ agentId: "writers-eph-read", model: key });
    expect(() => localSpawnTarget(manifest, "editor", { agentId: "outside" })).toThrow(/in this squad/);
    expect(() => localSpawnTarget(manifest, "editor", { runtime: "acp" })).toThrow(/native subagent/);
    expect(() => localSpawnTarget(manifest, "editor", { placement: { kind: "cloud" } })).toThrow(/native subagent/);
  });

  it("verifyBoardDispatch checks todo and backlog cards alongside ready cards", async () => {
    const manifest = strictTeam();
    const run = async () => ({ code: 0, stdout: JSON.stringify({ models: [local] }), stderr: "" });
    const config = { agents: { entries: { editor: { model: { primary: key, fallbacks: [] }, utilityModel: key, subagents: { model: key }, modelPolicy: { allow: [key] } } } } };
    for (const status of ["ready", "todo", "backlog"]) {
      const port = {
        listCards: async () => ({ ok: true as const, value: [{ id: `card-${status}`, status, agentId: "outsider", metadata: {} }] }),
      } as unknown as WorkboardPort;
      await expect(verifyBoardDispatch(manifest, port, run, config)).rejects.toThrow(`card-${status}`);
    }
    const donePort = {
      listCards: async () => ({ ok: true as const, value: [{ id: "card-done", status: "done", agentId: "outsider", metadata: {} }] }),
    } as unknown as WorkboardPort;
    await expect(verifyBoardDispatch(manifest, donePort, run, config)).rejects.toThrow(/reviewer/);
    // When archived, todo/backlog/ready cards are ignored.
    const archivedPort = {
      listCards: async () => ({ ok: true as const, value: [{ id: "card-archived", status: "todo", agentId: "outsider", metadata: { archivedAt: 123 } }] }),
    } as unknown as WorkboardPort;
    await expect(verifyBoardDispatch(manifest, archivedPort, run, config)).rejects.toThrow(/reviewer/);
  });
});

describe("GGUF discovery", () => {
  it("keeps bounded GGUF metadata separate from approved host keys", async () => {
    const candidates = ggufCandidates([
      { id: "invalid/<name>", tags: ["gguf"] },
      { id: "sample/model", tags: ["other"] },
      { id: "sample/model-GGUF", tags: ["gguf", "text-generation", "license:apache-2.0"],
        siblings: [{ rfilename: "model-Q4_K_M.gguf" }], gguf: { totalFileSize: 42 } },
    ]);
    expect(candidates).toEqual([expect.objectContaining({
      url: "https://huggingface.co/sample/model-GGUF", quantization: "Q4_K_M", license: "apache-2.0", reportedBytes: 42,
    })]);
    expect(setupModelIssue(strictTeam(), candidates[0]?.id, [local])).toMatch(/available local/);
    await expect(searchGguf("private query")).rejects.toThrow("Choose a supported GGUF family");
  });
});
