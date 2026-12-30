import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { applyBackingConfig, listEphemeralBackings } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { findEphemeralProfile, formatEphemeralProfiles } from "../../src/profiles/ephemeral/ephemeral-profile.js";
import {
  decideSpawn,
  registerEphemeralSpawnHook,
  resolveProfileSpawnModel,
  SPAWN_TOOL_NAME,
} from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { evaluateProposal, parseSquadProposalInput, proposalManifestObject } from "../../src/squad/proposals/squad-proposals.js";
import { explainMemberModel } from "../../src/squad/routing/member-model.js";
import { enforceLocalRoutes, setupModelIssue, verifyModelRoutes } from "../../src/squad/routing/model-routing.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { buildProposedManifest, formForEphemeral } from "../../src/tab-rules/edit-model.js";
import { squadExportDocument } from "../../src/templates/template-export.js";

const dirs: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
});

function makeManifest(ephemerals: unknown[], extra: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "crew",
    sharedDir: "/srv/crew/shared",
    privateRoot: "/srv/crew/private",
    coordinator: { id: "lead", model: "local/coord" },
    specialists: [{ id: "builder", domain: "code", model: "local/coord" }],
    ephemerals,
    ...extra,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

type HookHandler = (
  event: { toolName: string; params: Record<string, unknown> },
  ctx?: { agentId?: string; sessionKey?: string },
) => Promise<{ params?: Record<string, unknown>; block?: boolean; blockReason?: string } | undefined> |
  { params?: Record<string, unknown>; block?: boolean; blockReason?: string } | undefined;

function hookHarness(
  squads: SquadManifest[],
  hostConfig: unknown,
  options: { reservedLaneModels?: string[]; run?: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }> } = {},
) {
  let handler: HookHandler | undefined;
  const api = {
    on(name: string, fn: HookHandler) {
      if (name === "before_tool_call") handler = fn;
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  registerEphemeralSpawnHook(api, {
    router: {
      squadFor: (agentId?: string) => squads.find((s) => s.coordinator.id === agentId || s.specialists.some((m) => m.id === agentId)) ?? null,
      squadIds: () => squads.map((s) => s.id),
    },
    listManifests: () => squads,
    squadsForProfile: (profileId: string) => squads.filter((s) => s.ephemerals.some((e) => e.id === profileId)),
    readHostConfig: () => hostConfig,
    ...(options.reservedLaneModels ? { reservedLaneModels: options.reservedLaneModels } : {}),
    ...(options.run ? { run: options.run } : {}),
  });
  return (toolName: string, params: Record<string, unknown>, ctx: { agentId?: string; sessionKey?: string } = { agentId: "lead" }) =>
    handler!({ toolName, params }, ctx);
}

describe("Bug C5: ephemeral allowedModels schema and profile resolution", () => {
  it("rejects duplicate allowedModels entries (including canonical laneModelKey duplicates) and blank entries", () => {
    const dup = parseSquadManifest({
      schemaVersion: 1, id: "crew", sharedDir: "/s/shared", privateRoot: "/s/private",
      coordinator: { id: "lead" },
      ephemerals: [{ id: "scout", purpose: "Survey", allowedModels: ["openai/gpt-5", "OpenAI/gpt-5"] }],
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.errors.join("\n")).toContain("Duplicate allowedModels");

    const blank = parseSquadManifest({
      schemaVersion: 1, id: "crew", sharedDir: "/s/shared", privateRoot: "/s/private",
      coordinator: { id: "lead" },
      ephemerals: [{ id: "scout", purpose: "Survey", allowedModels: ["   "] }],
    });
    expect(blank.ok).toBe(false);

    const withDefault = makeManifest([
      { id: "scout", purpose: "Survey", model: "openai/gpt-5-mini", allowedModels: ["openai/gpt-5-mini", "openai/gpt-5"] },
    ]);
    const resolved = findEphemeralProfile(withDefault, "scout");
    expect(resolved?.applied.model).toBe("openai/gpt-5-mini");
    expect(resolved?.allowedModels).toEqual(["openai/gpt-5-mini", "openai/gpt-5"]);
    expect(formatEphemeralProfiles([resolved!])).toContain("allowed models openai/gpt-5-mini, openai/gpt-5");
  });

  it("resolveProfileSpawnModel enforces allowlist, defaults to model ?? allowedModels[0], and preserves pinned behavior", () => {
    const allowlisted = { id: "scout", model: "anthropic/sonnet-4-6", allowedModels: ["anthropic/haiku-4-5", "anthropic/opus-4-6"] };
    expect(resolveProfileSpawnModel(allowlisted, undefined)).toEqual({ ok: true, model: "anthropic/sonnet-4-6", overridden: false });
    expect(resolveProfileSpawnModel(allowlisted, "anthropic/opus-4-6")).toEqual({ ok: true, model: "anthropic/opus-4-6", overridden: true });
    expect(resolveProfileSpawnModel(allowlisted, "Anthropic/haiku-4-5")).toEqual({ ok: true, model: "anthropic/haiku-4-5", overridden: true });
    const disallowed = resolveProfileSpawnModel(allowlisted, "openai/gpt-5");
    expect(disallowed).toMatchObject({ ok: false, reason: expect.stringContaining("anthropic/sonnet-4-6") });
    expect(resolveProfileSpawnModel(allowlisted, "   ")).toMatchObject({ ok: false });

    const firstDefault = { id: "scout", allowedModels: ["local/fast", "local/deep"] };
    expect(resolveProfileSpawnModel(firstDefault, undefined)).toEqual({ ok: true, model: "local/fast", overridden: false });
    expect(resolveProfileSpawnModel(firstDefault, "local/deep")).toEqual({ ok: true, model: "local/deep", overridden: true });

    const pinned = { id: "pinned", model: "anthropic/sonnet-4-6" };
    expect(resolveProfileSpawnModel(pinned, "openai/gpt-5")).toEqual({ ok: true, model: "anthropic/sonnet-4-6", overridden: false });
  });

  it("explainMemberModel reports allowed override vs profile default", () => {
    const squad = makeManifest([
      { id: "scout", purpose: "Survey", allowedModels: ["local/fast", "local/deep"] },
    ]);
    expect(explainMemberModel(squad, "scout", {})).toMatchObject({ model: "local/fast", source: "Profile allowed default" });
    expect(explainMemberModel(squad, "scout", {}, { override: "local/deep" })).toMatchObject({ model: "local/deep", source: "Profile allowed override" });
    expect(explainMemberModel(squad, "scout", {}, { override: "remote/other" })).toMatchObject({ model: "local/fast" });
  });
});

describe("Bug C5: spawn hook, reserved models, direct backing spawns, and local-only routing", () => {
  it("applies allowed override, blocks disallowed override, defaults omitted model, and enforces CLAWSQUADS_RESERVED_LANE_MODELS", async () => {
    const squad = makeManifest([
      { id: "scout", purpose: "Survey", model: "anthropic/sonnet-4-6", allowedModels: ["anthropic/sonnet-4-6", "anthropic/opus-4-6"] },
      { id: "pinned", purpose: "Pinned", model: "anthropic/haiku-4-5" },
    ]);
    const hostConfig = { agents: { entries: { lead: { model: "anthropic/sonnet-4-6" } } } };
    const invoke = hookHarness([squad], hostConfig, { reservedLaneModels: ["anthropic/opus-4-6"] });

    // Allowed non-reserved override succeeds.
    expect(await invoke(SPAWN_TOOL_NAME, { label: "eph:scout", task: "Check", model: "anthropic/sonnet-4-6" }))
      .toMatchObject({ params: { model: "anthropic/sonnet-4-6" } });
    // Omitted defaults to profile.model.
    expect(await invoke(SPAWN_TOOL_NAME, { label: "eph:scout", task: "Check" }))
      .toMatchObject({ params: { model: "anthropic/sonnet-4-6" } });
    // Disallowed override blocks naming allowed models.
    expect(await invoke(SPAWN_TOOL_NAME, { label: "eph:scout", task: "Check", model: "openai/gpt-5" }))
      .toMatchObject({ block: true, blockReason: expect.stringMatching(/not allowed.*anthropic\/sonnet-4-6/) });
    // Reserved model inside allowedModels is still blocked by checkLaneModelPolicy.
    expect(await invoke(SPAWN_TOOL_NAME, { label: "eph:scout", task: "Check", model: "anthropic/opus-4-6" }))
      .toMatchObject({ block: true, blockReason: expect.stringMatching(/reserved/) });
    // Un-allowlisted pinned profile still pins profile.model.
    const pinnedDecision = decideSpawn(squad, { label: "eph:pinned", task: "Check", model: "openai/gpt-5" }, "lead");
    expect(pinnedDecision).toMatchObject({ kind: "apply", params: { model: "anthropic/haiku-4-5" } });
  });

  it("enforces allowedModels on direct backing-agent spawns", async () => {
    const squad = makeManifest([
      {
        id: "coder",
        purpose: "Isolated helper",
        isolation: "backing",
        tools: { allow: ["read"] },
        allowedModels: ["anthropic/sonnet-4-6", "anthropic/opus-4-6"],
      },
    ]);
    const [backing] = listEphemeralBackings(squad);
    expect(backing?.allowedModels).toEqual(["anthropic/sonnet-4-6", "anthropic/opus-4-6"]);
    const hostConfig = {
      agents: { entries: { lead: {}, [backing!.agentId]: { workspace: backing!.workspace } } },
    };
    applyBackingConfig(hostConfig, [backing!], { sandbox: squad.sandbox, hostBoundary: "fully-managed" });
    expect((hostConfig.agents.entries[backing!.agentId] as { model?: unknown }).model).toBe("anthropic/sonnet-4-6");

    const invoke = hookHarness([squad], hostConfig);
    // Allowed explicit model passes through natively (undefined = permit unchanged).
    expect(await invoke(SPAWN_TOOL_NAME, { agentId: backing!.agentId, task: "Deep check", model: "anthropic/opus-4-6" }))
      .toBeUndefined();
    // Omitted model pins default when caller overrides agent or configured differs.
    expect(await invoke(SPAWN_TOOL_NAME, { agentId: backing!.agentId, task: "Default check" }, { agentId: backing!.agentId }))
      .toMatchObject({ params: { agentId: backing!.agentId, model: "anthropic/sonnet-4-6" } });
    // Disallowed model is blocked cleanly.
    expect(await invoke(SPAWN_TOOL_NAME, { agentId: backing!.agentId, task: "Disallowed", model: "openai/gpt-5" }))
      .toMatchObject({ block: true, blockReason: expect.stringMatching(/not allowed/) });
  });

  it("allows backed and unbacked allowedModels under local-only routing and rejects non-local entries in doctor/setup", async () => {
    const squad = makeManifest([
      { id: "fast", purpose: "Unbacked lane", owner: "lead", allowedModels: ["local/fast", "local/deep"] },
      { id: "iso", purpose: "Backed lane", isolation: "backing", tools: { allow: ["read"] }, allowedModels: ["local/fast", "local/deep"] },
    ], { modelRouting: "local-only" });

    const [backing] = listEphemeralBackings(squad);
    const hostConfig = {
      agents: {
        entries: {
          lead: { workspace: "/srv/crew/private/lead" },
          builder: { workspace: "/srv/crew/private/builder" },
          [backing!.agentId]: { workspace: backing!.workspace },
        },
      },
    };
    applyBackingConfig(hostConfig, [backing!], { sandbox: squad.sandbox, hostBoundary: "fully-managed" });
    enforceLocalRoutes(hostConfig, squad);

    expect((hostConfig.agents.entries.lead as { modelPolicy?: { allow?: string[] } }).modelPolicy?.allow)
      .toEqual(expect.arrayContaining(["local/coord", "local/fast", "local/deep"]));
    expect((hostConfig.agents.entries[backing!.agentId] as { modelPolicy?: { allow?: string[] } }).modelPolicy?.allow)
      .toEqual(expect.arrayContaining(["local/fast", "local/deep"]));

    const catalog = [
      { key: "local/coord", available: true, local: true },
      { key: "local/fast", available: true, local: true },
      { key: "local/deep", available: true, local: true },
      { key: "remote/cloud", available: true, local: false },
    ];
    const run = vi.fn(async () => ({ code: 0, stdout: JSON.stringify({ models: catalog }), stderr: "" }));
    await expect(verifyModelRoutes(squad, run, hostConfig, { agentId: "lead", model: "local/deep" })).resolves.toBeUndefined();
    await expect(verifyModelRoutes(squad, run, hostConfig, { agentId: backing!.agentId, model: "local/deep" })).resolves.toBeUndefined();
    await expect(verifyModelRoutes(squad, run, hostConfig, { agentId: backing!.agentId, model: "remote/cloud" })).rejects.toThrow();

    expect(setupModelIssue(squad, undefined, catalog)).toBeUndefined();
    const badLocal = makeManifest([
      { id: "fast", purpose: "Unbacked lane", allowedModels: ["local/fast", "remote/cloud"] },
    ], { modelRouting: "local-only" });
    expect(setupModelIssue(badLocal, "local/fast", catalog)).toMatch(/verified local model/);

    const doctor = runSquadDoctor(badLocal, {
      models: [
        { key: "local/coord", available: true },
        { key: "local/fast", available: false },
        { key: "remote/cloud", available: true },
      ],
      modelsFull: [
        { key: "local/coord", available: true, local: true },
        { key: "local/fast", available: false, local: true },
        { key: "remote/cloud", available: true, local: false },
      ],
    });
    expect(doctor.findings).toContainEqual(expect.objectContaining({ code: "model-unavailable", path: "ephemerals.0.allowedModels.0" }));
    expect(doctor.findings).toContainEqual(expect.objectContaining({ code: "local-routing", path: "ephemerals.0.allowedModels.1" }));
  });
});

describe("Bug C5: proposals, export, and tab-rules round-trip allowedModels", () => {
  it("validates allowedModels in proposals, flags reserved allowedModels, and round-trips through export and edit-model", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-c5-prop-"));
    dirs.push(dir);
    const registry = createSquadRegistry({ squadsDir: dir });

    const missingWhy = parseSquadProposalInput({
      goal: "Build a team",
      squad: {
        id: "alpha",
        name: "Alpha",
        coordinator: { id: "lead", name: "Lead", role: "lead", why: "Coordinates" },
        specialists: [],
        ephemerals: [{ id: "scout", purpose: "Survey", allowedModels: ["anthropic/sonnet-4-6", "anthropic/opus-4-6"] }],
      },
    });
    expect(missingWhy.ok).toBe(false);

    const validInput = {
      goal: "Build a team",
      squad: {
        id: "alpha",
        name: "Alpha",
        coordinator: { id: "lead", name: "Lead", role: "lead", why: "Coordinates" },
        specialists: [],
        ephemerals: [{
          id: "scout",
          purpose: "Survey",
          allowedModels: ["anthropic/sonnet-4-6", "anthropic/opus-4-6"],
          modelWhy: "Allow caller to escalate from Sonnet to Opus when needed.",
        }],
      },
    };
    const parsedInput = parseSquadProposalInput(validInput, { approval: true });
    expect(parsedInput.ok).toBe(true);
    if (!parsedInput.ok) return;

    const manifestObj = proposalManifestObject(parsedInput.squad, { sharedDir: "/s/shared", privateRoot: "/s/private" });
    const parsedManifest = parseSquadManifest(manifestObj);
    expect(parsedManifest.ok).toBe(true);
    if (!parsedManifest.ok) return;
    expect(parsedManifest.manifest.ephemerals[0]?.allowedModels).toEqual(["anthropic/sonnet-4-6", "anthropic/opus-4-6"]);

    vi.stubEnv("CLAWSQUADS_RESERVED_LANE_MODELS", "anthropic/opus-4-6");
    const evaluated = await evaluateProposal(parsedInput.squad, { registry });
    expect(evaluated.errors).toContainEqual(expect.objectContaining({ code: "reserved-lane-model", message: expect.stringContaining("anthropic/opus-4-6") }));

    const exported = squadExportDocument(parsedManifest.manifest, new Set());
    expect(exported.squad.ephemerals?.[0]?.allowedModels).toEqual(["anthropic/sonnet-4-6", "anthropic/opus-4-6"]);
    expect(parseSquadProposalInput(exported, { approval: true }).ok).toBe(true);

    const form = formForEphemeral({ manifest: parsedManifest.manifest }, "scout");
    expect(form.fields.allowedModels).toBe("anthropic/sonnet-4-6, anthropic/opus-4-6");
    form.fields.allowedModels = "anthropic/haiku-4-5, anthropic/sonnet-4-6";
    const built = buildProposedManifest({ manifest: parsedManifest.manifest }, form);
    expect("manifest" in built).toBe(true);
    if ("manifest" in built) {
      const updated = parseSquadManifest(built.manifest);
      expect(updated.ok && updated.manifest.ephemerals[0]?.allowedModels).toEqual(["anthropic/haiku-4-5", "anthropic/sonnet-4-6"]);
    }
  });
});
