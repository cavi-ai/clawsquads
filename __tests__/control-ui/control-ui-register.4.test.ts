import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PANEL_ACTION_PATH, PANEL_MANIFEST_PATH, PANEL_PATH, syncDoctorFields } from "../../src/control-ui/register.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { listEphemeralBackings } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { doctorHostStub, harness, fakeRes, fakeReq, req } from "../helpers/panel-route-harness.js";

describe("registerControlUiPanel: create-squad action", () => {
  const roots: string[] = [];
  async function tempRoot(): Promise<string> {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-register-create-")));
    roots.push(root);
    return root;
  }
  afterEach(async () => {
    while (roots.length) {
      const root = roots.pop();
      if (root) await fs.rm(root, { recursive: true, force: true });
    }
  });
  const hostRunner: ClawCommandRunner = async (args) => {
    if (args[0] === "agents") return { code: 0, stdout: JSON.stringify([]), stderr: "" };
    if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
    if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
    if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };

  it("GET with an empty registry renders the CREATE shell with presets and a nonce", async () => {
    const { routes } = harness(createStaticRegistry([]));
    const { res, io } = fakeRes();
    await routes[0]!.handler(fakeReq(PANEL_PATH), io);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('id="view-create"');
    expect(res.body).toContain('"presets":[');
    const snapshot = JSON.parse(res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!);
    expect(typeof snapshot.nonce).toBe("string");
  });

  it("creates a squad from a preset over a temp squadsDir, then 422s a repeat id naming squad-id-taken", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const { routes } = harness(registry, { run: hostRunner });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;

    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;

    const created = fakeRes();
    await post.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "create-squad", args: { preset: "knowledge-lab", id: "lab" } })),
      created.io,
    );
    expect(created.res.statusCode).toBe(200);
    const createdBody = JSON.parse(created.res.body);
    expect(createdBody.ok).toBe(true);
    expect(createdBody.snapshot.squad.id).toBe("lab");

    const repeat = fakeRes();
    await post.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce: createdBody.nonce, action: "create-squad", args: { preset: "knowledge-lab", id: "lab" } })),
      repeat.io,
    );
    expect(repeat.res.statusCode).toBe(422);
    const refusal = JSON.parse(repeat.res.body);
    expect(refusal.ok).toBe(false);
    const namesTaken =
      (refusal.findings ?? []).map((f: { code: string }) => f.code).includes("squad-id-taken") ||
      String(refusal.errors ?? []).includes("already exists");
    expect(namesTaken).toBe(true);
  });

  it("records a created squad as the pick: the next load with no ?squad= opens on it", async () => {
    const root = await tempRoot();
    const lastSquadPath = path.join(root, "panel-last-squad.json");
    const registry = createSquadRegistry({ squadsDir: path.join(root, "squads") });
    const { routes } = harness(registry, { run: hostRunner, lastSquadPath });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;
    const first = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "create-squad", args: { preset: "knowledge-lab", id: "lab" } })), first.io);
    expect(first.res.statusCode).toBe(200);
    const second = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce: JSON.parse(first.res.body).nonce, action: "create-squad", args: { preset: "knowledge-lab", id: "zlab" } })), second.io);
    expect(second.res.statusCode).toBe(200);
    expect(JSON.parse(await fs.readFile(lastSquadPath, "utf8")).squad).toBe("zlab");
    const reload = fakeRes();
    await get.handler(req("GET", PANEL_PATH), reload.io);
    expect(JSON.parse(reload.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).squad.id).toBe("zlab");
  });

  it("forwards args.members to createSquad: the action route builds an all-host squad from the roster", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const rosterRunner: ClawCommandRunner = async (args) => {
      if (args[0] === "agents") {
        return {
          code: 0,
          stdout: JSON.stringify([
            { id: "atlas", workspace: "/teams/marketing/workspace-marketing", identityName: "Atlas" },
            { id: "vale", workspace: "/teams/support-desk", identityEmoji: "🔨" },
          ]),
          stderr: "",
        };
      }
      if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "acme/one", available: true }] }), stderr: "" };
      if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
      if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
      return { code: 1, stdout: "", stderr: "unexpected" };
    };
    const { routes } = harness(registry, { run: rosterRunner });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;

    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;

    const created = fakeRes();
    await post.handler(
      req(
        "POST",
        PANEL_ACTION_PATH,
        JSON.stringify({
          nonce,
          action: "create-squad",
          args: { id: "roster-squad", members: [{ id: "atlas", coordinator: true }, { id: "vale" }] },
        }),
      ),
      created.io,
    );
    expect(created.res.statusCode).toBe(200);
    const body = JSON.parse(created.res.body);
    expect(body.ok).toBe(true);
    // An all-host squad's coordinator allowlist is the host's; the action reports it, never writes it.
    expect(body.findings.map((f: { code: string }) => f.code)).toEqual(["coordinator-undelegated"]);
    expect(body.snapshot.squad.id).toBe("roster-squad");
    expect(registry.get("roster-squad")?.manifest).toMatchObject({
      coordinator: { id: "atlas", source: "host", role: "planner" },
      specialists: [{ id: "vale", source: "host", role: "member", domain: "support-desk" }],
      sandbox: { enabled: false },
    });
  });

  it("returns a fresh nonce when create-squad throws unexpectedly", async () => {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const baseRegistry = createSquadRegistry({ squadsDir });
    let shouldThrow = false;
    const registry = {
      ...baseRegistry,
      get: (id: string) => {
        if (shouldThrow) throw new Error("registry read failed");
        return baseRegistry.get(id);
      },
      list: () => {
        if (shouldThrow) throw new Error("registry read failed");
        return baseRegistry.list();
      },
    };
    const { routes } = harness(registry, { run: hostRunner });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;

    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;

    shouldThrow = true;
    const failed = fakeRes();
    await post.handler(
      req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, action: "create-squad", args: { id: "boom-squad", preset: "knowledge-lab" } })),
      failed.io,
    );
    expect(failed.res.statusCode).toBe(500);
    const body = JSON.parse(failed.res.body);
    expect(body.ok).toBe(false);
    expect(typeof body.nonce).toBe("string");
    expect(body.nonce.length).toBeGreaterThanOrEqual(43);
  });
});

describe("registerControlUiPanel: skin draft save (panel/manifest route)", () => {
  const roots: string[] = [];
  afterEach(async () => {
    while (roots.length) {
      const root = roots.pop();
      if (root) await fs.rm(root, { recursive: true, force: true });
    }
  });

  /** A manifest with a real (temp) privateRoot, since the skin draft is written to
   * resolveSkinsUserDir(manifest) on real disk — a fictional "/srv/..." path (this file's usual
   * fixtures) cannot be written to or listed back from. */
  async function tempManifest(): Promise<SquadManifest> {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-register-skin-")));
    roots.push(root);
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "member-one", role: "planner" },
      specialists: [{ id: "member-two", domain: "delivery" }],
      ephemerals: [{ id: "scout", purpose: "read-only survey" }],
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    return result.manifest;
  }

  const validDraft = {
    id: "sunset",
    label: "Sunset",
    tokens: {
      bg: "#101010", bg2: "#181818", ink: "#eeeeee", dim: "#888888", gold: "#ffcc00", hot: "#ff3366",
      cyan: "#33ccff", lime: "#88ff88", red: "#ff4444", orange: "#ff9944", shadow: "#000000", tile: "#202020", tile2: "#282828",
    },
  };

  it("syncs explicit model edits from a shared member's home squad and preserves fallbacks", async () => {
    const m = await tempManifest();
    const squadsDir = path.join(path.dirname(m.privateRoot), "squads");
    const manifestPath = path.join(squadsDir, m.id, "squad.json");
    const workspace = path.join(m.privateRoot, m.coordinator.id);
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    await fs.mkdir(workspace, { recursive: true });
    m.coordinator.model = "acme/one";
    m.coordinator.sharedWith = ["consumer"];
    await fs.writeFile(manifestPath, JSON.stringify(m));
    const consumer = {
      ...m, id: "consumer", coordinator: { id: "consumer-lead" }, specialists: [], ephemerals: [],
      sharedMembers: [{ id: m.coordinator.id, homeSquad: m.id }],
    };
    const consumerPath = path.join(squadsDir, consumer.id, "squad.json");
    await fs.mkdir(path.dirname(consumerPath), { recursive: true });
    await fs.writeFile(consumerPath, JSON.stringify(consumer));
    const agent = { workspace, model: { primary: "acme/two", fallbacks: ["acme/backup"] } };
    const host = { agents: { entries: { "member-one": agent } } };
    const { routes } = harness(createSquadRegistry({ squadsDir }), {
      readHostConfig: () => host,
      mutateConfig: async ({ mutate }) => { await mutate(host); return {} as never; },
      run: async (args) => args[0] === "models"
        ? { code: 0, stdout: JSON.stringify({ models: ["acme/one", "acme/two", "acme/three"].map(key => ({ key, available: true })) }), stderr: "" }
        : doctorHostStub(args),
    });
    const get = routes.find(route => route.path === PANEL_PATH)!;
    const post = routes.find(route => route.path === PANEL_MANIFEST_PATH)!;
    const openSquad = async (id: string) => {
      const response = fakeRes();
      await get.handler(req("GET", `${PANEL_PATH}?squad=${id}`), response.io);
      return JSON.parse(response.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!);
    };
    const consumerSnapshot = await openSquad(consumer.id);
    expect(consumerSnapshot.authorizedSharedMembers).toEqual([m.coordinator.id]);
    const rejected = fakeRes();
    await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({
      nonce: consumerSnapshot.nonce, baseDigest: consumerSnapshot.manifestDigest, squad: consumer.id,
      manifest: consumer, editMember: m.coordinator.id, editModel: "acme/three",
    })), rejected.io);
    expect(rejected.res.statusCode).toBe(422);
    expect(agent.model.primary).toBe("acme/two");
    let snapshot = await openSquad(m.id);
    const save = async (model: string, editModel?: string) => {
      const response = fakeRes();
      const manifest = { ...m, coordinator: { ...m.coordinator, role: "updated", model } };
      await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({
        nonce: snapshot.nonce, baseDigest: snapshot.manifestDigest, squad: m.id, manifest, editMember: m.coordinator.id, editModel,
      })), response.io);
      const result = JSON.parse(response.res.body);
      expect(result).toMatchObject({ ok: true });
      snapshot = result.snapshot;
    };
    await save("acme/one");
    expect(agent.model.primary).toBe("acme/two");
    await save("acme/one", "acme/one");
    expect(agent.model.primary).toBe("acme/one");
    await save("acme/three", "acme/three");
    expect(agent.model).toEqual({ primary: "acme/three", fallbacks: ["acme/backup"] });
    expect(JSON.parse(await fs.readFile(manifestPath, "utf8")).coordinator.model).toBe("acme/three");
    expect(JSON.parse(await fs.readFile(consumerPath, "utf8"))).toEqual(consumer);
  });

  it("reports a partial identity save and retries the same value against the registered agent", async () => {
    const m = await tempManifest();
    const root = path.dirname(m.privateRoot);
    const squadsDir = path.join(root, "squads");
    const manifestPath = path.join(squadsDir, m.id, "squad.json");
    const workspace = path.join(m.privateRoot, m.coordinator.id);
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    await fs.mkdir(workspace, { recursive: true });
    await fs.writeFile(manifestPath, JSON.stringify(m));
    const registry = createSquadRegistry({ squadsDir });
    let attempts = 0;
    let name = "Original";
    const { routes } = harness(registry, {
      readHostConfig: () => ({ agents: { entries: { [m.coordinator.id]: { workspace, identity: { name } } } } }),
      run: async (args) => {
        if (args[0] !== "agents" || args[1] !== "set-identity") return doctorHostStub(args);
        attempts++;
        if (attempts === 1) return { code: 1, stdout: "", stderr: "host write refused" };
        name = args[args.indexOf("--name") + 1]!;
        return { code: 0, stdout: "{}", stderr: "" };
      },
    });
    const get = routes.find((route) => route.path === PANEL_PATH)!;
    const post = routes.find((route) => route.path === PANEL_MANIFEST_PATH)!;
    const initial = fakeRes();
    await get.handler(req("GET", PANEL_PATH), initial.io);
    const snapshot = JSON.parse(initial.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!);
    const manifest = { ...m, coordinator: { ...m.coordinator, identity: { name: "Atlas" } } };
    const save = async (nonce: string, baseDigest: string) => {
      const response = fakeRes();
      await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({
        nonce, baseDigest, squad: m.id, manifest, editMember: m.coordinator.id,
      })), response.io);
      return { status: response.res.statusCode, body: JSON.parse(response.res.body) };
    };
    const failed = await save(snapshot.nonce, snapshot.manifestDigest);
    expect(failed).toMatchObject({ status: 502, body: { ok: false, code: "identity-sync" } });
    expect(failed.body.errors).toContain("OpenClaw did not update member-one: host write refused");
    expect(JSON.parse(await fs.readFile(manifestPath, "utf8")).coordinator.identity.name).toBe("Atlas");
    expect(name).toBe("Original");
    const retry = await save(failed.body.nonce, failed.body.snapshot.manifestDigest);
    expect(retry).toMatchObject({ status: 200, body: { ok: true } });
    expect(attempts).toBe(2);
    expect(name).toBe("Atlas");
  });

  it("reports a backed profile identity failure and syncs it on the same save retry", async () => {
    const profile = { id: "probe", purpose: "Review drafts", isolation: "backing" as const, tools: { allow: ["read"] }, identity: { name: "Original" } };
    const m = { ...await tempManifest(), ephemerals: [profile] };
    const squadsDir = path.join(path.dirname(m.privateRoot), "squads");
    const manifestPath = path.join(squadsDir, m.id, "squad.json");
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    await fs.writeFile(manifestPath, JSON.stringify(m));
    const [backing] = listEphemeralBackings(m);
    const agent = { workspace: backing!.workspace, identity: { name: "Original" } };
    const host = { agents: { entries: { [backing!.agentId]: agent } } };
    let attempts = 0;
    const { routes } = harness(createSquadRegistry({ squadsDir }), {
      readHostConfig: () => host,
      mutateConfig: async ({ mutate }) => {
        if (++attempts === 1) throw new Error("host write refused");
        await mutate(host);
        return {} as never;
      },
      run: doctorHostStub,
    });
    const get = routes.find((route) => route.path === PANEL_PATH)!;
    const post = routes.find((route) => route.path === PANEL_MANIFEST_PATH)!;
    const initial = fakeRes();
    await get.handler(req("GET", PANEL_PATH), initial.io);
    const snapshot = JSON.parse(initial.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!);
    const manifest = { ...m, ephemerals: [{ ...profile, identity: { name: "Atlas" } }] };
    const save = async (nonce: string, baseDigest: string) => {
      const response = fakeRes();
      await post.handler(req("POST", PANEL_MANIFEST_PATH, JSON.stringify({
        nonce, baseDigest, squad: m.id, manifest, editMember: profile.id,
      })), response.io);
      return { status: response.res.statusCode, body: JSON.parse(response.res.body) };
    };

    const failed = await save(snapshot.nonce, snapshot.manifestDigest);
    expect(failed).toMatchObject({ status: 502, body: { ok: false, code: "identity-sync", errors: expect.arrayContaining([expect.stringContaining("host write refused")]) } });
    expect(JSON.parse(await fs.readFile(manifestPath, "utf8")).ephemerals[0].identity.name).toBe("Atlas");
    expect(agent.identity.name).toBe("Original");
    expect(await save(failed.body.nonce, failed.body.snapshot.manifestDigest)).toMatchObject({ status: 200, body: { ok: true } });
    expect(agent.identity.name).toBe("Atlas");
  });

  it("writes a valid skinDraft to resolveSkinsUserDir and accepts a ui.skin referencing it in the same request", async () => {
    const m = await tempManifest();
    const registry = createStaticRegistry([{ id: "squad-alpha", path: path.join(m.privateRoot, "squad.json"), manifest: m }]);
    const { routes } = harness(registry, { writeManifest: async () => {} });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;

    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;

    const proposed = { ...m, ui: { skin: "sunset" } };
    const b = fakeRes();
    await post.handler(
      req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "squad-alpha", manifest: proposed, skinDraft: validDraft })),
      b.io,
    );
    expect(b.res.statusCode).toBe(200);
    const body = JSON.parse(b.res.body);
    expect(body.ok).toBe(true);
    // The saved manifest's ui.skin resolves to the just-written skin, proving listSkinsForManifest
    // saw it in this same request (the skin file round-tripped through real disk).
    expect(body.snapshot.skin).toMatchObject({ id: "sunset", label: "Sunset" });
    expect(JSON.parse(await fs.readFile(path.join(m.privateRoot, ".clawsquads", "skins", "sunset.json"), "utf8"))).toMatchObject({
      id: "sunset",
      label: "Sunset",
    });
  });

  it("rejects an invalid skinDraft with 422, writing neither the skin file nor the manifest", async () => {
    const m = await tempManifest();
    const registry = createStaticRegistry([{ id: "squad-alpha", path: path.join(m.privateRoot, "squad.json"), manifest: m }]);
    let manifestWritten = false;
    const { routes } = harness(registry, {
      writeManifest: async () => {
        manifestWritten = true;
      },
    });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;

    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;

    const b = fakeRes();
    await post.handler(
      req(
        "POST",
        PANEL_MANIFEST_PATH,
        JSON.stringify({ nonce, squad: "squad-alpha", manifest: m, skinDraft: { id: "Bad Id!", label: "x", tokens: {} } }),
      ),
      b.io,
    );
    expect(b.res.statusCode).toBe(422);
    const refusal = JSON.parse(b.res.body);
    expect(refusal.ok).toBe(false);
    expect(refusal.errors.length).toBeGreaterThan(0);
    expect(typeof refusal.nonce).toBe("string");
    expect(manifestWritten).toBe(false);
    // The skins directory was never even created.
    await expect(fs.readdir(path.join(m.privateRoot, ".clawsquads", "skins"))).rejects.toThrow();
  });

  it("F6: leaves no skin file when a valid draft's manifest edit is refused", async () => {
    const m = await tempManifest();
    const registry = createStaticRegistry([{ id: "squad-alpha", path: path.join(m.privateRoot, "squad.json"), manifest: m }]);
    let manifestWritten = false;
    const { routes } = harness(registry, {
      writeManifest: async () => {
        manifestWritten = true;
      },
    });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;

    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;

    // sharedDir cannot be changed from the tab — applyManifestEdit refuses this edit structurally,
    // independent of the skin draft, which is itself perfectly valid on its own.
    const proposed = { ...m, sharedDir: path.join(m.privateRoot, "not-shared"), ui: { skin: "sunset" } };
    const b = fakeRes();
    await post.handler(
      req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "squad-alpha", manifest: proposed, skinDraft: validDraft })),
      b.io,
    );
    expect(b.res.statusCode).toBe(422);
    const refusal = JSON.parse(b.res.body);
    expect(refusal.ok).toBe(false);
    expect(refusal.errors.some((e: string) => e.includes("sharedDir"))).toBe(true);
    expect(manifestWritten).toBe(false);
    // THE TRAP the old code fell into: it wrote the skin file before the manifest edit was
    // validated at all, so this exact refusal used to leave an orphaned sunset.json on disk behind
    // a response that claims nothing was written.
    await expect(fs.readdir(path.join(m.privateRoot, ".clawsquads", "skins"))).rejects.toThrow();
  });

  it("restores the existing skin when saving the manifest fails", async () => {
    const m = await tempManifest();
    const skinsDir = path.join(m.privateRoot, ".clawsquads", "skins");
    await fs.mkdir(skinsDir, { recursive: true });
    const skinPath = path.join(skinsDir, "sunset.json");
    const original = JSON.stringify({ ...validDraft, label: "Original sunset" });
    await fs.writeFile(skinPath, original);
    const registry = createStaticRegistry([{ id: m.id, path: path.join(m.privateRoot, "squad.json"), manifest: m }]);
    const { routes } = harness(registry, {
      writeManifest: async () => { throw new Error("manifest write failed"); },
    });
    const get = routes.find((route) => route.path === PANEL_PATH)!;
    const page = fakeRes();
    await get.handler(req("GET", PANEL_PATH), page.io);
    const nonce = JSON.parse(page.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;
    const post = routes.find((route) => route.path === PANEL_MANIFEST_PATH)!;
    const response = fakeRes();
    await post.handler(
      req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: m.id, manifest: { ...m, ui: { skin: "sunset" } }, skinDraft: validDraft })),
      response.io,
    );
    expect(response.res.statusCode).toBe(500);
    expect(await fs.readFile(skinPath, "utf8")).toBe(original);
  });

  it("F6: a writeSkin that throws returns a 500 rather than rejecting the request", async () => {
    const m = await tempManifest();
    const registry = createStaticRegistry([{ id: "squad-alpha", path: path.join(m.privateRoot, "squad.json"), manifest: m }]);
    const { routes } = harness(registry, {
      writeManifest: async () => {},
      writeSkin: async () => {
        throw new Error("EACCES: permission denied");
      },
    });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;

    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;

    const proposed = { ...m, ui: { skin: "sunset" } };
    const b = fakeRes();
    // Old code awaited writeSkin outside its only try/catch, so a throw here rejected the route
    // instead of answering with an error — this must resolve (with a 500 body), never reject.
    await expect(
      post.handler(
        req("POST", PANEL_MANIFEST_PATH, JSON.stringify({ nonce, squad: "squad-alpha", manifest: proposed, skinDraft: validDraft })),
        b.io,
      ),
    ).resolves.toBe(true);
    expect(b.res.statusCode).toBe(500);
    const body = JSON.parse(b.res.body);
    expect(body.ok).toBe(false);
    expect(typeof body.nonce).toBe("string");
  });
});

describe("registerControlUiPanel: reconcile action wires memoryDir and the real mkdir default", () => {
  const roots: string[] = [];
  afterEach(async () => {
    while (roots.length) {
      const root = roots.pop();
      if (root) await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("creates each current member's memory-scope directory on real disk", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-register-reconcile-")));
    roots.push(root);
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "member-one", role: "planner" },
      specialists: [{ id: "member-two", domain: "delivery" }],
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    const m = result.manifest;
    const registry = createStaticRegistry([{ id: "squad-alpha", path: path.join(m.privateRoot, "squad.json"), manifest: m }]);
    const upsertBoard = vi.fn(async () => ({ ok: true as const, board: { id: "squad-alpha", name: "squad-alpha" } }));
    const { routes } = harness(registry, { archetypes: async () => [], upsertBoard });
    const get = routes.find((r) => r.path === PANEL_PATH)!;
    const post = routes.find((r) => r.path === PANEL_ACTION_PATH)!;

    const a = fakeRes();
    await get.handler(req("GET", PANEL_PATH), a.io);
    const nonce = JSON.parse(a.res.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!).nonce as string;

    const b = fakeRes();
    await post.handler(req("POST", PANEL_ACTION_PATH, JSON.stringify({ nonce, squad: "squad-alpha", action: "reconcile", args: {} })), b.io);
    expect(b.res.statusCode).toBe(200);
    const body = JSON.parse(b.res.body);
    expect(body.ok).toBe(true);
    expect(upsertBoard).toHaveBeenCalled();
    expect((await fs.stat(path.join(m.privateRoot, ".memory", "members"))).isDirectory()).toBe(true);
    expect((await fs.stat(path.join(m.privateRoot, ".memory", "domains", "delivery", "members"))).isDirectory()).toBe(true);
  });
});

describe("syncDoctorFields", () => {
  it("forwards board once it exists, named or not", () => {
    const withName = { board: { exists: true, name: "Alpha Squad", cardAssignees: ["member-one"] } };
    expect(syncDoctorFields(withName)).toEqual(withName);
    // F3/F5: a board Workboard created implicitly (a card named it) but never got a name upserted
    // is still "exists" — forwarded so an orphan assignee still surfaces, never dropped as if it
    // were the same as no board at all.
    const noNameYet = { board: { exists: true, cardAssignees: [] } };
    expect(syncDoctorFields(noNameYet)).toEqual(noNameYet);
  });

  it("F5: drops board when it does not exist yet — the same 'nothing to sync yet' treatment memory-sync already gets, not board-sync's old actionable warning", () => {
    expect(syncDoctorFields({ board: { exists: false, cardAssignees: [] } })).toEqual({});
  });

  it("drops board when the fetch failed (absent), so board-sync skips instead of claiming no board exists", () => {
    expect(syncDoctorFields({ hostErrors: ["workboard: boom"] })).toEqual({});
  });

  it("forwards memoryTree once the directory exists, orphan scope included", () => {
    const tree = { memoryTree: { dirExists: true, memberIdsOnDisk: ["ghost"] } };
    expect(syncDoctorFields(tree)).toEqual(tree);
  });

  it("THE TRAP: drops memoryTree when the directory does not exist yet — a brand-new squad reads as nothing to sync, not a warning", () => {
    expect(syncDoctorFields({ memoryTree: { dirExists: false, memberIdsOnDisk: [] } })).toEqual({});
  });

  it("never forwards hostErrors — a failed sync fetch must not be mistaken for the roster/model rules being skipped", () => {
    expect(
      syncDoctorFields({
        board: { exists: true, name: "Alpha Squad", cardAssignees: [] },
        memoryTree: { dirExists: true, memberIdsOnDisk: [] },
        hostErrors: ["memory tree: boom"],
      }),
    ).toEqual({ board: { exists: true, name: "Alpha Squad", cardAssignees: [] }, memoryTree: { dirExists: true, memberIdsOnDisk: [] } });
  });
});
