import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { materializeRoleTemplate, parseRoleRef, resolveHostRolesDir } from "../../src/manifest/role-source.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { createTemplatesAddRunner } from "../../src/templates/templates-add-runner.js";

const PACKAGE_ROOT = path.resolve(__dirname, "..", "..", "node_modules", "openclaw");
const OPENCLAW_ENTRY = path.join(PACKAGE_ROOT, "openclaw.mjs");
const OPENCLAW_BIN = path.resolve(__dirname, "..", "..", "node_modules", ".bin", "openclaw");
const roots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-role-test-")));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function hostValidate(project: string, root: string): Promise<{ ok?: boolean; diagnostics?: { code?: string }[] }> {
  const stateDir = path.join(root, "state");
  await fs.mkdir(stateDir, { recursive: true });
  // The host CLI writes no output under a test runner's environment, so the child gets a plain one.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== "NODE_ENV" && !key.startsWith("VITEST")),
  );
  const { stdout } = await promisify(execFile)(OPENCLAW_BIN, ["templates", "validate", project, "--json"], {
    env: { ...env, OPENCLAW_STATE_DIR: stateDir, OPENCLAW_CONFIG_PATH: path.join(stateDir, "openclaw.json") },
  }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
  return JSON.parse(stdout.slice(stdout.indexOf("{")));
}

describe("role refs", () => {
  it("names only the host's four roles", () => {
    expect(parseRoleRef("role:researcher")).toBe("researcher");
    expect(parseRoleRef("role:janitor")).toBeUndefined();
    expect(parseRoleRef("@publisher/researcher")).toBeUndefined();
  });

  it("finds the role catalog beside the running CLI entry", async () => {
    const rolesDir = await resolveHostRolesDir(OPENCLAW_ENTRY);
    expect(rolesDir).toBe(path.join(await fs.realpath(PACKAGE_ROOT), "docs", "reference", "templates", "roles"));
    expect(await resolveHostRolesDir(path.join(os.tmpdir(), "no-such-cli.mjs"))).toBeUndefined();
  });

  it("a bare role directory is refused by the host; the materialized project passes templates validate", async () => {
    const root = await tempRoot();
    const rolesDir = (await resolveHostRolesDir(OPENCLAW_ENTRY)) as string;
    const bare = await hostValidate(path.join(rolesDir, "researcher"), root);
    expect(bare.ok).toBe(false);
    expect(bare.diagnostics?.[0]?.code).toBe("project_not_found");

    const project = await materializeRoleTemplate("researcher", rolesDir, root);
    expect(await hostValidate(project, root)).toMatchObject({ ok: true });
    expect(await fs.readFile(path.join(project, "workspace", "AGENTS.md"), "utf8")).toBe(
      await fs.readFile(path.join(rolesDir, "researcher", "workspace", "AGENTS.md"), "utf8"),
    );
  }, 120_000);
});

describe("templates add of a role member", () => {
  it("adds the role as a Template project and removes the scratch copy afterwards", async () => {
    let seen: { project: string; claw: boolean; pkg: unknown } | undefined;
    const run = async (args: string[]): Promise<ClawCommandResult> => {
      const project = args[2]!;
      seen = {
        project,
        claw: await fs.stat(path.join(project, "CLAW.md")).then(() => true, () => false),
        pkg: JSON.parse(await fs.readFile(path.join(project, "package.json"), "utf8")),
      };
      return { code: 0, stdout: JSON.stringify({ status: "complete", agentId: "alpha-researcher" }), stderr: "" };
    };
    const rolesDir = await resolveHostRolesDir(OPENCLAW_ENTRY);
    const outcome = await createTemplatesAddRunner(run, { resolveRolesDir: async () => rolesDir })({
      id: "alpha-researcher",
      source: "role:researcher",
    });
    expect(outcome).toEqual({ ok: true });
    expect(seen?.claw).toBe(true);
    expect(seen?.pkg).toMatchObject({ openclaw: { template: "CLAW.md" } });
    expect(path.basename(seen!.project)).toBe("researcher");
    expect(await fs.stat(seen!.project).then(() => true, () => false)).toBe(false);
  });

  it("refuses an unknown role or a host without roles before running anything", async () => {
    const calls: string[][] = [];
    const run = async (args: string[]): Promise<ClawCommandResult> => {
      calls.push(args);
      return { code: 0, stdout: "{}", stderr: "" };
    };
    const unknown = await createTemplatesAddRunner(run)({ id: "m", source: "role:janitor" });
    expect(unknown.ok).toBe(false);
    const noRoles = await createTemplatesAddRunner(run, { resolveRolesDir: async () => undefined })({
      id: "m",
      source: "role:writer",
    });
    expect(noRoles).toEqual({ ok: false, errors: ['member "m": this OpenClaw install ships no role Templates'] });
    expect(calls).toEqual([]);
  });
});

describe("squad manifest role refs", () => {
  const base = {
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha",
    sharedDir: "/tmp/alpha/shared",
    privateRoot: "/tmp/alpha/private",
    coordinator: { id: "alpha-coordinator", role: "planner", source: "template", template: "role:coordinator" },
  };

  it("accepts a known role and refuses an unknown one", () => {
    expect(parseSquadManifest(base).ok).toBe(true);
    const bad = parseSquadManifest({ ...base, coordinator: { ...base.coordinator, template: "role:janitor" } });
    expect(bad.ok).toBe(false);
    expect(bad.ok ? [] : bad.errors.join("; ")).toContain("unknown role");
  });
});
