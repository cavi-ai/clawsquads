import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { HostAgent } from "../../src/host/host-roster.js";
import { type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { formatSquadStatus, readSquadStatus } from "../../src/squad/health/squad-status.js";
import { manifestFor } from "../helpers/rooted-manifest.js";

const roots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-status-")));
  roots.push(root);
  return root;
}

/** A minimal `agents list --json` entry: the shape `listHostAgentIds` fixtures return. */
function agent(id: string, workspace?: string): HostAgent {
  return workspace === undefined ? { id } : { id, workspace };
}

/** Both members' workspaces present on disk, as after a successful `agents add` for each. */
async function provisionWorkspaces(root: string): Promise<void> {
  await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
  await fs.mkdir(path.join(root, "private", "member-two"), { recursive: true });
}

afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

describe("readSquadStatus: host roster", () => {
  it("marks a member registered when the lister reports its id, missing otherwise", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    await provisionWorkspaces(root);
    const status = await readSquadStatus(manifest, {
      listHostAgentIds: async () => [agent("member-one")],
    });
    const one = status.members.find((m) => m.id === "member-one");
    const two = status.members.find((m) => m.id === "member-two");
    expect(one?.agentState).toBe("registered");
    expect(two?.agentState).toBe("missing");
    expect(status.rosterError).toBeUndefined();
  });

  it("names a present-workspace member missing from the roster as orphaned, and installed is false", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    await provisionWorkspaces(root);
    const status = await readSquadStatus(manifest, {
      listHostAgentIds: async () => [agent("member-one")],
    });
    expect(status.orphaned).toEqual(["member-two"]);
    expect(status.installed).toBe(false);
  });

  it("does not orphan a member with no workspace on disk yet: it is just not installed", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    // Neither workspace exists.
    const status = await readSquadStatus(manifest, {
      listHostAgentIds: async () => [],
    });
    expect(status.orphaned).toEqual([]);
    expect(status.installed).toBe(false);
  });

  it("reports installed true when every member has a workspace and a registered agent", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    await provisionWorkspaces(root);
    const status = await readSquadStatus(manifest, {
      listHostAgentIds: async () => [agent("member-one"), agent("member-two")],
    });
    expect(status.installed).toBe(true);
    expect(status.orphaned).toEqual([]);
  });

  it("marks every member unknown and sets rosterError when the lister throws", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    await provisionWorkspaces(root);
    const status = await readSquadStatus(manifest, {
      listHostAgentIds: async () => {
        throw new Error("agents list returned no JSON");
      },
    });
    expect(status.members.every((m) => m.agentState === "unknown")).toBe(true);
    expect(status.rosterError).toBe("agents list returned no JSON");
    // installed falls back to disk-only when the roster is unavailable.
    expect(status.installed).toBe(true);
  });

  it("marks every member unknown and sets no rosterError when no lister is given", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    const status = await readSquadStatus(manifest);
    expect(status.members.every((m) => m.agentState === "unknown")).toBe(true);
    expect(status.rosterError).toBeUndefined();
    expect(status.orphaned).toEqual([]);
  });
});

describe("readSquadStatus: host-source member", () => {
  function manifestWithHostSpecialist(root: string): SquadManifest {
    return manifestFor(root, { specialists: [{ id: "member-two", source: "host" }] });
  }

  it("reports the roster's own workspace for a host-source member", async () => {
    const root = await tempRoot();
    const manifest = manifestWithHostSpecialist(root);
    const hostWorkspace = path.join(root, "host-owned", "member-two");
    await fs.mkdir(hostWorkspace, { recursive: true });
    const status = await readSquadStatus(manifest, {
      listHostAgentIds: async () => [agent("member-one"), agent("member-two", hostWorkspace)],
    });
    const host = status.members.find((m) => m.id === "member-two");
    expect(host?.source).toBe("host");
    expect(host?.workspace).toBe(hostWorkspace);
    expect(host?.workspaceState).toBe("present");
    expect(host?.agentState).toBe("registered");
  });

  it("reports an empty workspace and workspaceState missing when the roster does not name one", async () => {
    const root = await tempRoot();
    const manifest = manifestWithHostSpecialist(root);
    const status = await readSquadStatus(manifest, {
      listHostAgentIds: async () => [agent("member-one"), agent("member-two")],
    });
    const host = status.members.find((m) => m.id === "member-two");
    expect(host?.workspace).toBe("");
    expect(host?.workspaceState).toBe("missing");
  });

  it("never lists a host member as orphaned even with no known workspace and a registered agent", async () => {
    const root = await tempRoot();
    const manifest = manifestWithHostSpecialist(root);
    const status = await readSquadStatus(manifest, {
      listHostAgentIds: async () => [agent("member-one"), agent("member-two")],
    });
    expect(status.orphaned).toEqual([]);
  });

  it("fails host-member-missing rather than orphaning it when the roster does not know the id", async () => {
    const root = await tempRoot();
    const manifest = manifestWithHostSpecialist(root);
    const status = await readSquadStatus(manifest, {
      listHostAgentIds: async () => [agent("member-one")],
    });
    const host = status.members.find((m) => m.id === "member-two");
    expect(host?.agentState).toBe("missing");
    expect(status.orphaned).toEqual([]);
  });
});

describe("readSquadStatus: template member", () => {
  function manifestWithTemplateSpecialist(root: string): SquadManifest {
    return manifestFor(root, {
      specialists: [{ id: "member-two", source: "template", template: "./templates/member-two" }],
    });
  }

  it("is not installed, with no workspace, until the host roster knows it", async () => {
    const root = await tempRoot();
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    const status = await readSquadStatus(manifestWithTemplateSpecialist(root), {
      listHostAgentIds: async () => [agent("member-one")],
      manifestDir: root,
    });
    const member = status.members.find((m) => m.id === "member-two");
    expect(member).toMatchObject({
      source: "template",
      templateSource: path.join(root, "templates", "member-two"),
      workspace: "",
      workspaceState: "missing",
      agentState: "missing",
    });
    expect(status.installed).toBe(false);
    expect(status.orphaned).toEqual([]);
    expect(formatSquadStatus(status)).toContain("    not installed yet: openclaw clawsquads up");
  });

  it("takes the workspace the host picked on Add from the roster", async () => {
    const root = await tempRoot();
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    const hostPicked = path.join(root, "workspace-member-two");
    await fs.mkdir(hostPicked, { recursive: true });
    const status = await readSquadStatus(manifestWithTemplateSpecialist(root), {
      listHostAgentIds: async () => [agent("member-one"), agent("member-two", hostPicked)],
      manifestDir: root,
    });
    expect(status.members.find((m) => m.id === "member-two")?.workspace).toBe(hostPicked);
    expect(status.installed).toBe(true);
  });
});

describe("formatSquadStatus: host roster lines", () => {
  it("prints the agent state suffix on the member line", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    await provisionWorkspaces(root);
    const status = await readSquadStatus(manifest, { listHostAgentIds: async () => [agent("member-one")] });
    const lines = formatSquadStatus(status);
    expect(lines).toContain(
      "  member-one [coordinator, agent]: workspace present, agent registered — planner",
    );
    expect(lines).toContain(
      "  member-two [specialist, agent]: workspace present, agent missing",
    );
  });

  it("adds the orphaned hint line under an orphaned member", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    await provisionWorkspaces(root);
    const status = await readSquadStatus(manifest, { listHostAgentIds: async () => [agent("member-one")] });
    const lines = formatSquadStatus(status);
    expect(lines).toContain(
      '    orphaned: workspace exists but the host has no agent "member-two" — clawsquads up adopts it',
    );
  });

  it("prints 'Host roster: checked' when every member is registered or missing", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    await provisionWorkspaces(root);
    const status = await readSquadStatus(manifest, { listHostAgentIds: async () => [agent("member-one")] });
    expect(formatSquadStatus(status)).toContain("Host roster: checked");
  });

  it("prints 'Host roster: unavailable (<reason>)' when the lister threw", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    const status = await readSquadStatus(manifest, {
      listHostAgentIds: async () => {
        throw new Error("boom");
      },
    });
    expect(formatSquadStatus(status)).toContain("Host roster: unavailable (boom)");
  });

  it("prints no Host roster line when nothing was checked", async () => {
    const root = await tempRoot();
    const manifest = manifestFor(root);
    const status = await readSquadStatus(manifest);
    expect(formatSquadStatus(status).some((line) => line.startsWith("Host roster:"))).toBe(false);
  });

  it("reports symlinks (including dangling) as not-a-directory and missing paths as missing", async () => {
    const root = await tempRoot();
    const realDir = path.join(root, "real-shared");
    await fs.mkdir(realDir, { recursive: true });
    const sharedLink = path.join(root, "shared-link");
    await fs.symlink(realDir, sharedLink);
    const danglingWs = path.join(root, "private", "member-one");
    await fs.mkdir(path.dirname(danglingWs), { recursive: true });
    await fs.symlink(path.join(root, "does-not-exist"), danglingWs);
    const manifest = manifestFor(root, { sharedDir: sharedLink });
    const status = await readSquadStatus(manifest);
    expect(status.sharedState).toBe("not-a-directory");
    expect(status.members.find((m) => m.id === "member-one")?.workspaceState).toBe("not-a-directory");
    expect(status.members.find((m) => m.id === "member-two")?.workspaceState).toBe("missing");
  });
});
