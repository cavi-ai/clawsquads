import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClawCommandResult } from "../../../src/runners/claws-add-runner.js";
import { createDefaultReadSkillFile } from "../../../src/control-ui/data/catalog.js";
import { scanAgentEphemerals, scanAllWorkspaceEphemerals, type EphemeralScanDeps } from "../../../src/control-ui/data/ephemeral-scan.js";
import type { SquadManifest } from "../../../src/manifest/squad-manifest.js";

const TOOL_SKILL = `---
name: my-tool
description: A procedure skill for testing.
---

# My Tool

## Trigger

Use when testing.

## Workflow

1. Do the thing.

## Output

Done.
`;

const AGENT_SKILL = `---
name: my-agent
description: A persona skill for testing.
---

# My Agent

## Identity

**My Agent** — a named specialist persona.
`;

const tempDirs: string[] = [];

async function mkTempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-ephemeral-scan-")));
  tempDirs.push(dir);
  return dir;
}

async function writeSkill(dir: string, name: string, content: string): Promise<void> {
  const skillDir = path.join(dir, "skills", name);
  await fs.mkdir(skillDir, { recursive: true });
  await fs.writeFile(path.join(skillDir, "SKILL.md"), content);
}

function baseManifest(root: string): SquadManifest {
  return {
    schemaVersion: 1,
    id: "test-squad",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    sharedMount: "/squad",
    coordinator: { id: "coord-id", source: "agent" as const },
    specialists: [{ id: "spec-one", source: "agent" as const }],
    ephemerals: [],
    sandbox: { enabled: true },
  } as SquadManifest;
}

/** No host CLI: a claw-only manifest never calls it, so any call is a test failure. */
const noRun = async (args: string[]): Promise<ClawCommandResult> => {
  throw new Error(`unexpected CLI call: ${args.join(" ")}`);
};

function deps(run: EphemeralScanDeps["run"] = noRun): EphemeralScanDeps {
  return { run, readFile: createDefaultReadSkillFile() };
}

/** `skills list --agent <id> --json` as the host prints it: per-skill `source` plus the agent's
 * `workspaceDir`. Agents not in `workspaces` fail the way the host does for an unknown agent. */
function skillsListRunner(workspaces: Record<string, { workspaceDir: string; skills: { name: string; description?: string }[] }>) {
  const calls: string[][] = [];
  const run = async (args: string[]): Promise<ClawCommandResult> => {
    calls.push(args);
    if (args[0] !== "skills" || args[1] !== "list") throw new Error(`unexpected CLI call: ${args.join(" ")}`);
    const agent = args[args.indexOf("--agent") + 1];
    const ws = workspaces[agent];
    if (!ws) return { code: 1, stdout: "", stderr: JSON.stringify({ error: { message: `unknown agent id "${agent}"` } }) };
    return {
      code: 0,
      stdout: JSON.stringify({
        workspaceDir: ws.workspaceDir,
        skills: ws.skills.map((sk) => ({ ...sk, eligible: true, source: "openclaw-workspace" })),
      }),
      stderr: "",
    };
  };
  return { calls, run };
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("scanAllWorkspaceEphemerals", () => {
  it("finds candidates in shared and private workspaces", async () => {
    const root = await mkTempDir();
    const manifest = baseManifest(root);
    await writeSkill(manifest.sharedDir, "my-tool", TOOL_SKILL);
    await writeSkill(path.join(manifest.privateRoot, "coord-id"), "my-agent", AGENT_SKILL);

    const result = (await scanAllWorkspaceEphemerals(manifest, deps())).candidates;

    const tool = result.find((c) => c.name === "my-tool");
    expect(tool).toBeDefined();
    expect(tool?.source).toEqual({ shared: true });
    expect(tool?.shape).toBe("tool");

    const agent = result.find((c) => c.name === "my-agent");
    expect(agent).toBeDefined();
    expect(agent?.source).toEqual({ memberId: "coord-id" });
    expect(agent?.shape).toBe("agent");
  });

  it("excludes already-declared ephemerals", async () => {
    const root = await mkTempDir();
    const manifest = baseManifest(root);
    manifest.ephemerals.push({ id: "declared", purpose: "already declared", skills: ["my-tool"] });
    await writeSkill(manifest.sharedDir, "my-tool", TOOL_SKILL);

    const result = (await scanAllWorkspaceEphemerals(manifest, deps())).candidates;

    expect(result.find((c) => c.name === "my-tool")).toBeUndefined();
  });

  it("excludes first-class member names", async () => {
    const root = await mkTempDir();
    const manifest = baseManifest(root);
    await writeSkill(manifest.sharedDir, "coord-id", TOOL_SKILL);

    const result = (await scanAllWorkspaceEphemerals(manifest, deps())).candidates;

    expect(result.find((c) => c.name === "coord-id")).toBeUndefined();
  });

  it("refuses path traversal", async () => {
    // A directory entry literally named ".." cannot exist on a real filesystem (the OS reserves it
    // for the parent reference and fs.readdir never reports it), so the traversal attempt is
    // simulated the only way it can occur: a name string containing a ".." segment, exactly as
    // hasParentSegment guards against.
    const root = await mkTempDir();
    const manifest = baseManifest(root);
    await fs.mkdir(path.join(manifest.sharedDir, "skills"), { recursive: true });

    const readdirSpy = vi.spyOn(fs, "readdir").mockImplementation(async (dir, opts) => {
      if (dir === path.join(manifest.sharedDir, "skills") && (opts as { withFileTypes?: boolean } | undefined)?.withFileTypes) {
        return [{ name: "../evil", isDirectory: () => true }] as unknown as Awaited<ReturnType<typeof fs.readdir>>;
      }
      return [];
    });

    try {
      const result = (await scanAllWorkspaceEphemerals(manifest, deps())).candidates;
      expect(result.find((c) => c.name === "../evil")).toBeUndefined();
      expect(result).toEqual([]);
    } finally {
      readdirSpy.mockRestore();
    }
  });

  it("handles a missing skills directory gracefully", async () => {
    const root = await mkTempDir();
    const manifest = baseManifest(root);
    await fs.mkdir(path.join(manifest.privateRoot, "spec-one"), { recursive: true });

    const result = (await scanAllWorkspaceEphemerals(manifest, deps())).candidates;

    expect(result).toEqual([]);
  });

  it("names a candidate by its declared frontmatter name and classifies it when the directory differs", async () => {
    const root = await mkTempDir();
    const manifest = baseManifest(root);
    await writeSkill(path.join(manifest.privateRoot, "spec-one"), "release", AGENT_SKILL.replace("name: my-agent", "name: git-grandmaster"));

    const { candidates } = await scanAllWorkspaceEphemerals(manifest, deps());

    expect(candidates).toHaveLength(1);
    expect(candidates[0].name).toBe("git-grandmaster");
    expect(candidates[0].source).toEqual({ memberId: "spec-one" });
    expect(candidates[0].shape).toBe("agent");
    expect(candidates[0].proposedEphemeral.skills).toEqual(["git-grandmaster"]);
  });

  it("scans a host member's workspace through the host's skills list", async () => {
    const root = await mkTempDir();
    const manifest = baseManifest(root);
    manifest.specialists.push({ id: "host-lead", source: "host" } as SquadManifest["specialists"][number]);
    const hostWs = path.join(root, "host-lead-ws");
    await writeSkill(hostWs, "my-agent", AGENT_SKILL);
    const r = skillsListRunner({ "host-lead": { workspaceDir: hostWs, skills: [{ name: "my-agent", description: "A persona skill for testing." }] } });

    const { candidates, unscanned } = await scanAllWorkspaceEphemerals(manifest, deps(r.run));

    expect(unscanned).toEqual([]);
    const found = candidates.find((c) => c.name === "my-agent");
    expect(found?.source).toEqual({ memberId: "host-lead" });
    expect(found?.shape).toBe("agent");
    expect(r.calls).toEqual([["skills", "list", "--agent", "host-lead", "--json"]]);
  });

  it("scans a template member's host-picked workspace through the host's skills list", async () => {
    const root = await mkTempDir();
    const manifest = baseManifest(root);
    manifest.specialists.push({ id: "tpl-lead", source: "template", template: "@publisher/lead" } as SquadManifest["specialists"][number]);
    const hostWs = path.join(root, "workspace-tpl-lead");
    await writeSkill(hostWs, "my-agent", AGENT_SKILL);
    const r = skillsListRunner({ "tpl-lead": { workspaceDir: hostWs, skills: [{ name: "my-agent", description: "A persona skill for testing." }] } });

    const { candidates, unscanned } = await scanAllWorkspaceEphemerals(manifest, deps(r.run));

    expect(unscanned).toEqual([]);
    expect(candidates.find((c) => c.name === "my-agent")?.source).toEqual({ memberId: "tpl-lead" });
    expect(r.calls).toEqual([["skills", "list", "--agent", "tpl-lead", "--json"]]);
  });

  it("reports a host member it cannot scan and still scans the rest", async () => {
    const root = await mkTempDir();
    const manifest = baseManifest(root);
    manifest.specialists.push({ id: "gone-lead", source: "host" } as SquadManifest["specialists"][number]);
    await writeSkill(manifest.sharedDir, "my-tool", TOOL_SKILL);
    const r = skillsListRunner({});

    const { candidates, unscanned } = await scanAllWorkspaceEphemerals(manifest, deps(r.run));

    expect(candidates.map((c) => c.name)).toEqual(["my-tool"]);
    expect(unscanned).toHaveLength(1);
    expect(unscanned[0].memberId).toBe("gone-lead");
    expect(unscanned[0].reason).toContain("unknown agent id");
  });
});

describe("scanAllWorkspaceEphemerals progress and timeouts", () => {
  function hostManifest(root: string, ids: string[]): SquadManifest {
    const manifest = baseManifest(root);
    for (const id of ids) manifest.specialists.push({ id, source: "host" } as SquadManifest["specialists"][number]);
    return manifest;
  }

  it("reports workspaces scanned out of the total, ending at total/total", async () => {
    const root = await mkTempDir();
    const manifest = hostManifest(root, ["h-one", "h-two"]);
    const ws = { workspaceDir: path.join(root, "ws"), skills: [] };
    const r = skillsListRunner({ "h-one": ws, "h-two": ws });
    const seen: Array<[number, number]> = [];

    await scanAllWorkspaceEphemerals(manifest, { ...deps(r.run), progress: (done, total) => seen.push([done, total]) });

    // shared dir + coordinator + one claw specialist + two host specialists
    const total = seen[0]![1];
    expect(total).toBe(5);
    expect(seen[0]).toEqual([0, total]);
    expect(seen[seen.length - 1]).toEqual([total, total]);
    expect(seen.map(([done]) => done)).toEqual([...seen.map(([done]) => done)].sort((a, b) => a - b));
  });

  it("times a hung workspace out per workspace, names it unscanned, and still returns the others", async () => {
    const root = await mkTempDir();
    const manifest = hostManifest(root, ["h-hung", "h-ok"]);
    await writeSkill(manifest.sharedDir, "my-tool", TOOL_SKILL);
    const run = async (args: string[]): Promise<ClawCommandResult> => {
      const agent = args[args.indexOf("--agent") + 1];
      if (agent === "h-hung") return new Promise(() => {});
      return { code: 0, stdout: JSON.stringify({ workspaceDir: path.join(root, "ws"), skills: [] }), stderr: "" };
    };

    const { candidates, unscanned } = await scanAllWorkspaceEphemerals(manifest, { ...deps(run), workspaceTimeoutMs: 30 });

    expect(candidates.map((c) => c.name)).toEqual(["my-tool"]);
    expect(unscanned).toEqual([{ memberId: "h-hung", reason: "h-hung: scan timed out after 0s" }]);
  });

  it("asks at most three host workspaces at once", async () => {
    const root = await mkTempDir();
    const ids = ["h1", "h2", "h3", "h4", "h5", "h6"];
    const manifest = hostManifest(root, ids);
    let active = 0;
    let peak = 0;
    const run = async (): Promise<ClawCommandResult> => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return { code: 0, stdout: JSON.stringify({ workspaceDir: path.join(root, "ws"), skills: [] }), stderr: "" };
    };

    await scanAllWorkspaceEphemerals(manifest, deps(run));

    expect(peak).toBe(3);
  });
});

describe("scanAgentEphemerals", () => {
  it("scans one host agent that is not in the squad yet", async () => {
    const root = await mkTempDir();
    const manifest = baseManifest(root);
    manifest.ephemerals.push({ id: "declared", purpose: "already declared", skills: ["my-tool"] });
    const ws = path.join(root, "new-lead-ws");
    await writeSkill(ws, "my-agent", AGENT_SKILL);
    await writeSkill(ws, "my-tool", TOOL_SKILL);
    const r = skillsListRunner({ "new-lead": { workspaceDir: ws, skills: [{ name: "my-agent" }, { name: "my-tool" }] } });

    const { candidates, unscanned } = await scanAgentEphemerals(manifest, "new-lead", deps(r.run));

    expect(unscanned).toEqual([]);
    expect(candidates.map((c) => c.name)).toEqual(["my-agent"]);
    expect(candidates[0].source).toEqual({ memberId: "new-lead" });
  });

  it("refuses an agent that is already a first-class member", async () => {
    const root = await mkTempDir();
    const manifest = baseManifest(root);

    const { candidates, unscanned } = await scanAgentEphemerals(manifest, "spec-one", deps());

    expect(candidates).toEqual([]);
    expect(unscanned).toEqual([{ memberId: "spec-one", reason: "spec-one is already a member of test-squad" }]);
  });

  it("refuses an agent id with a parent segment", async () => {
    const root = await mkTempDir();
    const manifest = baseManifest(root);

    const { unscanned } = await scanAgentEphemerals(manifest, "../evil", deps());

    expect(unscanned).toEqual([{ memberId: "../evil", reason: "agent id would escape the workspace directory" }]);
  });
});
