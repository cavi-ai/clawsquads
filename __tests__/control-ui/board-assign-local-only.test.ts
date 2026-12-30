// Local-only squads verify the coordinator's model route before any design or clip card reaches Workboard.
// skin-design, avatar-pack-design and clip-create all assign through runAssign, so all three share the gate.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { harness, ok } from "../helpers/panel-actions-harness.js";

const LOCAL = "ollama/llama3";
const CLOUD = "openai/gpt-5";
const tempRoots: string[] = [];

afterEach(async () => {
  while (tempRoots.length) await fs.rm(tempRoots.pop()!, { recursive: true, force: true });
});

async function localSquad(model = LOCAL): Promise<SquadManifest> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "assign-local-only-"));
  tempRoots.push(root);
  const sharedDir = path.join(root, "shared");
  await fs.mkdir(sharedDir);
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-local",
    modelRouting: "local-only",
    sharedDir,
    privateRoot: path.join(root, "private"),
    coordinator: { id: "local-lead", model },
    specialists: [{ id: "local-writer", domain: "copy", model }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

type Catalog = Array<{ key: string; local: boolean; available: boolean }>;

/** The host's agent routes plus a CLI that answers the roster, the model catalog and Workboard. */
function host(route: Record<string, unknown>, catalog: Catalog) {
  const hostConfig = { agents: { entries: { "local-lead": { ...route }, "local-writer": { ...route } } } };
  const run = vi.fn(async (args: string[]): Promise<ClawCommandResult> => {
    if (args[0] === "agents") return ok(JSON.stringify([{ id: "local-lead" }, { id: "local-writer" }]));
    if (args[0] === "models") return ok(JSON.stringify({ models: catalog }));
    return ok(JSON.stringify({ id: "card-1" }));
  });
  return { hostConfig, run };
}

const localRoute = { model: LOCAL, utilityModel: LOCAL, modelPolicy: { allow: [LOCAL] } };
const localCatalog: Catalog = [{ key: LOCAL, local: true, available: true }];

const designActions: Array<[string, Record<string, unknown>, string]> = [
  ["skin-design", { vibe: "warm paper and ink" }, "restyle"],
  ["avatar-pack-design", {}, "avatars"],
];

const clipArgs = { url: "https://example.com/notes", title: "Release notes", markdown: "# Notes\n\nShip on Friday." };

describe("local-only routing gate on assigned design and clip cards", () => {
  it.each(designActions)("%s refuses a coordinator whose model the catalog does not confirm local", async (action, args) => {
    const squad = await localSquad(CLOUD);
    const { hostConfig, run } = host({ ...localRoute, model: CLOUD, modelPolicy: { allow: [CLOUD] } },
      [{ key: CLOUD, local: false, available: true }]);
    const h = harness({ run, readHostConfig: () => hostConfig }, squad);

    const result = await runPanelAction(h.deps, action, args);

    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors.join(" ")).toMatch(/openai\/gpt-5 is not confirmed local and available/);
    expect(h.createCard).not.toHaveBeenCalled();
    expect(run.mock.calls.map(([argv]) => argv[0])).not.toContain("workboard");
  });

  it.each(designActions)("%s refuses a local model whose host route can fall back to the cloud", async (action, args) => {
    const squad = await localSquad();
    const { hostConfig, run } = host({ ...localRoute, utilityModel: CLOUD, modelPolicy: { allow: [LOCAL, CLOUD] } }, localCatalog);
    const h = harness({ run, readHostConfig: () => hostConfig }, squad);

    const result = await runPanelAction(h.deps, action, args);

    expect(result).toEqual({
      ok: false,
      errors: ["local-lead: the host's model, utility, spawn or override settings do not guarantee local-only routing. Use a managed member."],
    });
    expect(h.createCard).not.toHaveBeenCalled();
  });

  it.each(designActions)("%s assigns its card to the coordinator over a verified local route", async (action, args, label) => {
    const squad = await localSquad();
    const { hostConfig, run } = host(localRoute, localCatalog);
    const h = harness({ run, readHostConfig: () => hostConfig }, squad);

    const result = await runPanelAction(h.deps, action, args);

    expect(result).toMatchObject({ ok: true, cardId: "card-1", coordinatorId: "local-lead" });
    expect(h.createCard).toHaveBeenCalledOnce();
    expect(vi.mocked(h.createCard).mock.calls[0]![0]).toMatchObject({ agentId: "local-lead", labels: expect.arrayContaining([label]) });
  });

  it("clip-create keeps the clip but creates no ingest card when the route is not local", async () => {
    const squad = await localSquad(CLOUD);
    const { hostConfig, run } = host({ ...localRoute, model: CLOUD, modelPolicy: { allow: [CLOUD] } },
      [{ key: CLOUD, local: false, available: true }]);
    const h = harness({ run, readHostConfig: () => hostConfig }, squad);

    const result = await runPanelAction(h.deps, "clip-create", clipArgs) as { ok: boolean; relPath: string; card: unknown; cardReason?: string };

    expect(result.ok).toBe(true);
    expect(result.card).toBeNull();
    expect(result.cardReason).toMatch(/openai\/gpt-5 is not confirmed local and available/);
    expect(h.createCard).not.toHaveBeenCalled();
    await expect(fs.readFile(path.join(squad.sharedDir, result.relPath), "utf8")).resolves.toContain("Ship on Friday.");
  });

  it("clip-create hands the ingest card to the coordinator over a verified local route", async () => {
    const squad = await localSquad();
    const { hostConfig, run } = host(localRoute, localCatalog);
    const h = harness({ run, readHostConfig: () => hostConfig }, squad);

    const result = await runPanelAction(h.deps, "clip-create", clipArgs) as { ok: boolean; card: unknown; cardReason?: string };

    expect(result).toMatchObject({ ok: true, card: { id: "card-1", member: "local-lead" } });
    expect(result.cardReason).toBeUndefined();
    expect(vi.mocked(h.createCard).mock.calls[0]![0]).toMatchObject({ agentId: "local-lead", labels: expect.arrayContaining(["clip"]) });
  });

  it("a squad without local-only routing assigns a cloud-routed design card without reading the catalog", async () => {
    const squad = { ...(await localSquad(CLOUD)), modelRouting: undefined };
    const { hostConfig, run } = host({ model: CLOUD }, [{ key: CLOUD, local: false, available: true }]);
    const h = harness({ run, readHostConfig: () => hostConfig }, squad);

    expect(await runPanelAction(h.deps, "skin-design", { vibe: "warm paper and ink" })).toMatchObject({ ok: true, cardId: "card-1" });
    expect(run.mock.calls.map(([argv]) => argv[0])).not.toContain("models");
  });
});
