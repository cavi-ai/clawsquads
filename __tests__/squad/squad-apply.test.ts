import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applySquadPlan } from "../../src/squad/lifecycle/squad-apply.js";
import {
  buildMemberConfigPatch,
  isEmptyMemberConfigPatch,
} from "../../src/squad/squad-config-patch.js";
import {
  buildSquadManifestTemplate,
  readSquadManifest,
  resolveSquadManifestPath,
  SQUAD_MANIFEST_ENV_KEY,
  SquadManifestError,
} from "../../src/manifest/squad-manifest-file.js";
import { MEMBER_GRANTED_TOOLS } from "../../src/squad/squad-tools.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { readSquadStatus } from "../../src/squad/health/squad-status.js";
import { manifestFor } from "../helpers/rooted-manifest.js";

const roots: string[] = [];

async function tempRoot(): Promise<string> {
  // Canonicalize: macOS os.tmpdir() is a /var -> /private/var symlink, and the plan resolves
  // absolute paths, so raw mkdtemp paths would not match the planned targets.
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-")));
  roots.push(root);
  return root;
}

afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

describe("apply squad plan", () => {
  it("creates the shared directory and charter, and hands every standing member to up", async () => {
    const root = await tempRoot();
    const result = await applySquadPlan(buildSquadPlan(manifestFor(root)));

    await expect(fs.stat(path.join(root, "shared", "SQUAD.md"))).resolves.toBeDefined();
    expect(result.agents.map((action) => action.agentId)).toEqual(["member-one", "member-two"]);
    expect(result.templates).toEqual([]);
  });

  it("never creates member workspaces, because up creates the agents", async () => {
    const root = await tempRoot();
    await applySquadPlan(buildSquadPlan(manifestFor(root)));
    await expect(fs.stat(path.join(root, "private", "member-one"))).rejects.toThrow();
    await expect(fs.stat(path.join(root, "private", "member-two"))).rejects.toThrow();
  });

  it("is idempotent and reports a second run as existing", async () => {
    const root = await tempRoot();
    const plan = buildSquadPlan(manifestFor(root));
    await applySquadPlan(plan);
    const second = await applySquadPlan(plan);
    expect(second.directories.every((entry) => entry.state === "existing")).toBe(true);
    expect(second.files.every((entry) => entry.state === "existing")).toBe(true);
  });

  it("never overwrites an operator-edited seed file", async () => {
    const root = await tempRoot();
    const plan = buildSquadPlan(manifestFor(root));
    await applySquadPlan(plan);
    const charter = path.join(root, "shared", "SQUAD.md");
    await fs.writeFile(charter, "operator wrote this\n");
    await applySquadPlan(plan);
    await expect(fs.readFile(charter, "utf8")).resolves.toBe("operator wrote this\n");
  });

  it("fails when a squad path is occupied by a file", async () => {
    const root = await tempRoot();
    await fs.writeFile(path.join(root, "shared"), "not a directory\n");
    await expect(applySquadPlan(buildSquadPlan(manifestFor(root)))).rejects.toThrow(
      /not a directory/,
    );
  });
});

describe("member identity and avatar", () => {
  it("throws a plan error naming the member and path for a missing avatar file", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root, {
      coordinator: { id: "member-one", identity: { avatar: "missing.png" } },
    });
    expect(() => buildSquadPlan(manifest, { manifestDir: root })).toThrow(/member-one/);
    expect(() => buildSquadPlan(manifest, { manifestDir: root })).toThrow(/missing\.png/);
  });

  it("refuses an avatar file with an unsupported extension", async () => {
    const root = await tempRoot();
    const badFile = path.join(root, "ada.txt");
    await fs.writeFile(badFile, "not an image");
    const manifest = manifestFor(root, {
      coordinator: { id: "member-one", identity: { avatar: badFile } },
    });
    expect(() => buildSquadPlan(manifest, { manifestDir: root })).toThrow(/unsupported extension/);
  });

  it("refuses an avatar file larger than 2 MiB", async () => {
    const root = await tempRoot();
    const bigFile = path.join(root, "ada.png");
    // Sparse: proves the size gate without allocating 2 MiB.
    await fs.writeFile(bigFile, "");
    await fs.truncate(bigFile, 2 * 1024 * 1024 + 1);
    const manifest = manifestFor(root, {
      coordinator: { id: "member-one", identity: { avatar: bigFile } },
    });
    expect(() => buildSquadPlan(manifest, { manifestDir: root })).toThrow(/larger than/);
  });
});

describe("shared mount patch", () => {
  it("emits binds and allowlisted roots per member", async () => {
    const root = await tempRoot();
    const result = await applySquadPlan(buildSquadPlan(manifestFor(root, { sandbox: { enabled: true } })));
    const patch = buildMemberConfigPatch(result.agents);
    expect(Object.keys(patch.agents.entries)).toEqual(["member-one", "member-two"]);
    expect(patch.agents.entries["member-one"]?.sandbox?.docker.binds).toEqual([
      `${path.join(root, "shared")}:/squad:rw`,
    ]);
    expect(patch.agents.entries["member-one"]?.sandbox?.docker.allowedBindSources).toEqual([
      path.join(root, "shared"),
    ]);
  });

  it("carries only the tool grant, no mount, for an unsandboxed squad", async () => {
    // No sandbox means no bind to write, but the Workboard worker tools are optional plugin tools:
    // the agent-level grant is still needed or a member can never finish a dispatched card.
    const root = await tempRoot();
    const result = await applySquadPlan(
      buildSquadPlan(manifestFor(root, { sandbox: { enabled: false } })),
    );
    const patch = buildMemberConfigPatch(result.agents);
    expect(isEmptyMemberConfigPatch(patch)).toBe(false);
    expect(Object.keys(patch.agents.entries)).toEqual(["member-one", "member-two"]);
    for (const entry of Object.values(patch.agents.entries)) {
      expect(entry.sandbox).toBeUndefined();
    }
    // member-one is the coordinator (spec slice 5): unset `lobster` defaults to on for it, off for
    // the specialist member-two.
    expect(patch.agents.entries["member-one"]?.tools.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS, "lobster", "dashboard"]);
    expect(patch.agents.entries["member-two"]?.tools.alsoAllow).toEqual([...MEMBER_GRANTED_TOOLS]);
  });
});

describe("squad status", () => {
  it("is not installed after apply alone: up has not created the agents", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    await applySquadPlan(buildSquadPlan(manifest));

    const status = await readSquadStatus(manifest);
    expect(status.installed).toBe(false);
    expect(status.members.every((member) => member.workspaceState === "missing")).toBe(true);
  });

  it("reports installed once the workspaces exist", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    await applySquadPlan(buildSquadPlan(manifest));
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    await fs.mkdir(path.join(root, "private", "member-two"), { recursive: true });
    const status = await readSquadStatus(manifest);
    expect(status.installed).toBe(true);
  });

  it("flags a path occupied by a file instead of claiming it is present", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    await fs.mkdir(path.join(root, "private"), { recursive: true });
    await fs.writeFile(path.join(root, "private", "member-one"), "file\n");
    const status = await readSquadStatus(manifest);
    expect(status.members.find((member) => member.id === "member-one")?.workspaceState).toBe(
      "not-a-directory",
    );
  });
});

describe("apply squad plan: host-source member", () => {
  it("writes no directory or file for a host-source member, and reports it under attached", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root, { specialists: [{ id: "member-two", source: "host" }] });
    const result = await applySquadPlan(buildSquadPlan(manifest));
    expect(result.attached.map((action) => action.agentId)).toEqual(["member-two"]);
    expect(result.agents.map((action) => action.agentId)).toEqual(["member-one"]);
    await expect(fs.stat(path.join(root, "private", "member-two"))).rejects.toThrow();
  });
});

describe("manifest file", () => {
  it("prefers an explicit path over config and env", () => {
    expect(
      resolveSquadManifestPath({
        manifestPath: "/srv/explicit.json",
        configManifestPath: "/srv/config.json",
        env: { [SQUAD_MANIFEST_ENV_KEY]: "/srv/env.json" },
      }),
    ).toBe(path.resolve("/srv/explicit.json"));
  });

  it("falls back to config then env", () => {
    expect(
      resolveSquadManifestPath({
        configManifestPath: "/srv/config.json",
        env: { [SQUAD_MANIFEST_ENV_KEY]: "/srv/env.json" },
      }),
    ).toBe(path.resolve("/srv/config.json"));
    expect(resolveSquadManifestPath({ env: { [SQUAD_MANIFEST_ENV_KEY]: "/srv/env.json" } })).toBe(
      path.resolve("/srv/env.json"),
    );
    expect(resolveSquadManifestPath({ env: {} })).toBeUndefined();
  });

  it("round-trips the init template through the parser", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(
      manifestPath,
      buildSquadManifestTemplate({
        squadId: "squad-alpha",
        sharedDir: path.join(root, "shared"),
        privateRoot: path.join(root, "private"),
        coordinatorId: "member-one",
        specialistIds: ["member-two"],
      }),
    );
    const manifest = await readSquadManifest(manifestPath);
    expect(manifest.id).toBe("squad-alpha");
    expect(manifest.coordinator.id).toBe("member-one");
    expect(manifest.specialists.map((specialist) => specialist.id)).toEqual(["member-two"]);
    expect(manifest.ephemerals).toEqual([]);
  });

  it("reports every schema problem in one error", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(
      manifestPath,
      JSON.stringify({ schemaVersion: 1, id: "Squad Alpha", sharedDir: "", privateRoot: "" }),
    );
    await readSquadManifest(manifestPath).then(
      () => {
        throw new Error("expected the invalid manifest to be rejected");
      },
      (error: unknown) => {
        expect(error).toBeInstanceOf(SquadManifestError);
        if (error instanceof SquadManifestError) {
          expect(error.errors.length).toBeGreaterThan(1);
        }
      },
    );
  });

  it("names the file when the manifest is missing", async () => {
    const root = await tempRoot();
    await expect(readSquadManifest(path.join(root, "absent.json"))).rejects.toThrow(/not found/);
  });
});
