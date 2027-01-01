import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { type ClawsquadsCliDeps } from "../../src/cli.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { buildCli, roots, tempRoot, writeManifest } from "../helpers/cli-fixtures.js";

afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

describe("cli registration", () => {
  it("registers every documented subcommand", () => {
    expect([...buildCli().actions.keys()].sort()).toEqual([
      "clawsquads adopt",
      "clawsquads apply",
      "clawsquads assign",
      "clawsquads brief",
      "clawsquads dashboard seed",
      "clawsquads disband",
      "clawsquads doctor",
      "clawsquads export",
      "clawsquads history bump",
      "clawsquads history diff",
      "clawsquads history list",
      "clawsquads history restore",
      "clawsquads history undo",
      "clawsquads identity set",
      "clawsquads import",
      "clawsquads init",
      "clawsquads ledger backfill",
      "clawsquads ledger compare",
      "clawsquads ledger export",
      "clawsquads ledger record",
      "clawsquads ledger report",
      "clawsquads ledger stamp",
      "clawsquads library plan",
      "clawsquads library setup",
      "clawsquads library status",
      "clawsquads list",
      "clawsquads memory adapters",
      "clawsquads openshell-policy",
      "clawsquads openshell-status",
      "clawsquads openshell-verify",
      "clawsquads plan",
      "clawsquads presets",
      "clawsquads profile adapters",
      "clawsquads profile export",
      "clawsquads profile import",
      "clawsquads profile-mcp",
      "clawsquads remove",
      "clawsquads setup system-agent",
      "clawsquads status", "clawsquads swarm export", "clawsquads swarm status", "clawsquads swarm sync",
      "clawsquads up",
      "clawsquads version",
      "clawsquads voice recover",
      "clawsquads workflow compare",
      "clawsquads workflow engines",
      "clawsquads workflow export",
      "clawsquads workflow grade",
      "clawsquads workflow grades",
      "clawsquads workflow import-graph",
      "clawsquads workflow list",
      "clawsquads workflow pending",
      "clawsquads workflow propose",
      "clawsquads workflow rate",
      "clawsquads workflow remove",
      "clawsquads workflow resume",
      "clawsquads workflow run", "clawsquads workflow schedule", "clawsquads workflow unschedule",
      "clawsquads workflow validate",
      "clawsquads workflow withdraw",
      "clawsquads workshop apply",
      "clawsquads workshop discard",
      "clawsquads workshop draft",
      "clawsquads workshop list",
      "clawsquads workshop show",
    ]);
  });
});

describe("clawsquads dashboard seed", () => {
  it("rejects a blank --session before invoking gateway", async () => {
    const manifest = await writeManifest(await tempRoot());
    const runClawCommand = vi.fn(async () => ({ code: 0, stdout: '{"tabs":[],"widgets":[]}', stderr: "" }));
    const cli = buildCli({}, { runClawCommand });

    await expect(cli.run("clawsquads dashboard seed", { manifest, session: " " })).rejects.toThrow("Invalid dashboard sessionKey");
    expect(runClawCommand).not.toHaveBeenCalled();
  });
});

describe("clawsquads init", () => {
  it("writes a manifest that the other commands can read back", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    const cli = buildCli();
    await cli.run("clawsquads init", {
      id: "squad-alpha",
      shared: path.join(root, "shared"),
      private: path.join(root, "private"),
      coordinator: "member-one",
      specialist: ["member-two"],
      manifest: manifestPath,
      force: true,
    });

    const written = JSON.parse(await fs.readFile(manifestPath, "utf8")) as Record<string, unknown>;
    expect(written.id).toBe("squad-alpha");
    expect(cli.output()).toContain(manifestPath);
  });

  it("writes the squad's display name when --name is given", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    const cli = buildCli();
    await cli.run("clawsquads init", {
      id: "squad-alpha",
      shared: path.join(root, "shared"),
      private: path.join(root, "private"),
      coordinator: "member-one",
      name: "Alpha Squad",
      manifest: manifestPath,
      force: true,
    });
    const written = JSON.parse(await fs.readFile(manifestPath, "utf8")) as Record<string, unknown>;
    expect(written.name).toBe("Alpha Squad");
  });

  it("writes a valid manifest from a preset", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    const cli = buildCli();
    await cli.run("clawsquads init", {
      id: "squad-alpha",
      shared: path.join(root, "shared"),
      private: path.join(root, "private"),
      preset: "marketing-growth",
      name: "Alpha Squad",
      memberName: ["lead=Campaign Lead"],
      skin: "campfire",
      manifest: manifestPath,
    });
    const written = JSON.parse(await fs.readFile(manifestPath, "utf8")) as {
      id: string;
      name?: string;
      coordinator: { id: string; identity?: { name?: string } };
      specialists: { id: string; domain?: string }[];
      ui?: { skin?: string };
    };
    expect(written.id).toBe("squad-alpha");
    expect(written.name).toBe("Alpha Squad");
    expect(written.coordinator.id).toBe("squad-alpha-lead");
    expect(written.coordinator.identity?.name).toBe("Campaign Lead");
    expect(written.ui?.skin).toBe("campfire");
    expect(written.specialists.map((specialist) => specialist.domain)).toEqual(["strategy", "copy", "analytics"]);
    expect(cli.output()).toContain("from preset marketing-growth");
  });

  it("puts an agent the host already has in charge of a preset's squad", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    const cliWithRoster = (ids: string[]) => buildCli({}, {
      runClawCommand: async (args) =>
        args[0] === "agents" && args[1] === "list"
          ? { code: 0, stdout: JSON.stringify(ids.map((id) => ({ id }))), stderr: "" }
          : { code: 1, stdout: "", stderr: "stub" },
    });
    const opts = {
      id: "squad-alpha",
      shared: path.join(root, "shared"),
      private: path.join(root, "private"),
      preset: "media-production",
      coordinator: "vale",
      manifest: manifestPath,
    };
    await expect(cliWithRoster(["main"]).run("clawsquads init", opts)).rejects.toThrow(/init refused: 1 error\(s\)[\s\S]*host-member-missing/);
    await expect(fs.stat(manifestPath)).rejects.toThrow();

    await cliWithRoster(["main", "vale"]).run("clawsquads init", opts);
    const written = JSON.parse(await fs.readFile(manifestPath, "utf8")) as {
      coordinator: Record<string, unknown>;
      ephemerals: { id: string }[];
      workflows: { steps: { runner: string; ephemeral?: string }[] }[];
    };
    expect(written.coordinator).toEqual({ id: "vale", source: "host", role: "media lead" });
    expect(written.ephemerals.map((ephemeral) => ephemeral.id)).toEqual([
      "squad-alpha-music", "squad-alpha-voice", "squad-alpha-visuals", "squad-alpha-captions", "squad-alpha-release",
    ]);
    const steps = written.workflows[0]!.steps;
    expect(steps.map((step) => step.runner)).toEqual(["vale", "vale", "vale", "vale", "vale", "vale"]);
    expect(steps.flatMap((step) => step.ephemeral ?? [])).toEqual([
      "squad-alpha-music", "squad-alpha-visuals", "squad-alpha-captions", "squad-alpha-release",
    ]);
  });

  it("allows combining a preset with a specialist flag (hybrid mode)", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    const cli = buildCli();
    await cli.run("clawsquads init", {
      id: "squad-alpha",
      shared: path.join(root, "shared"),
      private: path.join(root, "private"),
      preset: "media-production",
      specialist: ["member-two"],
      manifest: manifestPath,
    });
    const parsed = parseSquadManifest(JSON.parse(await fs.readFile(manifestPath, "utf8")));
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.manifest.specialists.some((s) => s.id === "member-two")).toBe(true);
  });

  it("defaults to Starter Squad when neither --coordinator nor --preset is given", async () => {
    // Task 8: `init --id` alone must succeed — the whole point of the squads-home default.
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    const cli = buildCli();
    await cli.run("clawsquads init", {
      id: "squad-alpha",
      shared: path.join(root, "shared"),
      private: path.join(root, "private"),
      manifest: manifestPath,
    });
    const written = JSON.parse(await fs.readFile(manifestPath, "utf8")) as { coordinator: { id: string } };
    expect(written.coordinator.id).toBe("squad-alpha-atlas");
    expect(cli.output()).toContain("from preset starter-squad");
  });

  it("rejects an unknown preset", async () => {
    const root = await tempRoot();
    const cli = buildCli();
    await expect(
      cli.run("clawsquads init", {
        id: "squad-alpha",
        shared: path.join(root, "shared"),
        private: path.join(root, "private"),
        preset: "nope",
        manifest: path.join(root, "squad.json"),
      }),
    ).rejects.toThrow(/Unknown preset/);
  });

  it("refuses to overwrite a manifest that already exists", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await expect(
      buildCli().run("clawsquads init", {
        id: "squad-alpha",
        shared: path.join(root, "shared"),
        private: path.join(root, "private"),
        coordinator: "member-one",
        manifest: manifestPath,
      }),
    ).rejects.toThrow(/already exists/);
  });

  it("init --up writes the manifest then creates every member as a host agent in one shot", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    const privateRoot = path.join(root, "private");
    const added: string[] = [];
    let agentsListCalls = 0;
    const run = vi.fn(async (args: string[]): Promise<ClawCommandResult> => {
      if (args[0] === "agents" && args[1] === "list") {
        agentsListCalls++;
        if (agentsListCalls === 1) return { code: 0, stdout: "[]", stderr: "" };
        return { code: 0, stdout: JSON.stringify([{ id: "squad-alpha-lead" }, { id: "squad-alpha-strategist" }, { id: "squad-alpha-copywriter" }, { id: "squad-alpha-analyst" }]), stderr: "" };
      }
      if (args[0] === "agents" && args[1] === "add") {
        const workspace = args[args.indexOf("--workspace") + 1]!;
        added.push(args[2]!);
        await fs.mkdir(workspace, { recursive: true });
        return { code: 0, stdout: JSON.stringify({ agentId: args[2], workspace }), stderr: "" };
      }
      if (args[0] === "agents" && args[1] === "set-identity") return { code: 0, stdout: "{}", stderr: "" };
      if (args[0] === "config" && args[1] === "get") return { code: 0, stdout: '{"id":"x"}', stderr: "" };
      return { code: 1, stdout: "", stderr: "unhandled" };
    });
    const ledger = await openLedger(path.join(root, "ledger.sqlite"));
    const cli = buildCli({}, {
      runClawCommand: run,
      ledger,
      mutateConfig: async (params) => {
        const draft = {};
        await params.mutate(draft, {} as never);
        return { persistedSourceConfig: draft } as never;
      },
    });
    await cli.run("clawsquads init", {
      id: "squad-alpha",
      shared: path.join(root, "shared"),
      private: privateRoot,
      preset: "marketing-growth",
      manifest: manifestPath,
      backend: "docker",
      up: true,
      json: true,
    });
    const written = JSON.parse(await fs.readFile(manifestPath, "utf8")) as { coordinator: { id: string } };
    expect(written.coordinator.id).toBe("squad-alpha-lead");
    expect(added.sort()).toEqual(["squad-alpha-analyst", "squad-alpha-copywriter", "squad-alpha-lead", "squad-alpha-strategist"]);
    const result = JSON.parse(cli.stdout[0]!) as { up: { installed: string[]; installedComplete: boolean } };
    expect(result.up.installed.sort()).toEqual(["squad-alpha-analyst", "squad-alpha-copywriter", "squad-alpha-lead", "squad-alpha-strategist"]);
    expect(result.up.installedComplete).toBe(true);
    await expect(fs.readFile(path.join(privateRoot, "squad-alpha-lead", "SOUL.md"), "utf8")).resolves.toContain("# squad-alpha-lead");
    ledger.close();
  });
});

describe("clawsquads presets", () => {
  it("lists presets with descriptions in human mode", async () => {
    const cli = buildCli();
    await cli.run("clawsquads presets", {});
    expect(cli.output()).toContain("media-production");
    expect(cli.output()).not.toContain("research-pod");
    expect(cli.output()).toContain("Advanced short-form and music-video workflows");
  });

  it("outputs PresetSummary[] in JSON mode", async () => {
    const cli = buildCli();
    await cli.run("clawsquads presets", { json: true });
    const parsed = JSON.parse(cli.stdout[0]!) as { name: string; description?: string }[];
    expect(parsed.map((p) => p.name).sort()).toEqual(["engineering-studio", "guarded-crew", "knowledge-lab", "librarian", "marketing-growth", "media-production", "media-studio", "starter-squad"]);
    for (const p of parsed) {
      expect(p.description).toBeTruthy();
    }
  });
});

describe("manifest resolution", () => {
  it("fails with an actionable message when no manifest is configured", async () => {
    await expect(buildCli().run("clawsquads plan", {})).rejects.toThrow(
      /No squad found in .*Run `openclaw clawsquads init --id/,
    );
  });

  it("reports schema problems instead of throwing a raw parse error", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(manifestPath, JSON.stringify({ schemaVersion: 1, id: "squad-alpha" }));
    await expect(buildCli().run("clawsquads plan", { manifest: manifestPath })).rejects.toThrow(
      /invalid/i,
    );
  });

  it("uses the configured manifest path when the flag is absent", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    const cli = buildCli({ manifestPath });
    await cli.run("clawsquads plan", {});
    expect(cli.output()).toContain("member-one");
  });
});

describe("clawsquads plan", () => {
  it("plans each member as a host agent that up creates", async () => {
    const root = await tempRoot();
    const cli = buildCli();
    await cli.run("clawsquads plan", { manifest: await writeManifest(root) });
    const output = cli.output();
    expect(output).toContain("agent      member-one [coordinator]");
    expect(output).toContain("Role | Model | Isolation | Memory | Tool policy | Delegation");
    expect(output).toContain("Create member-one, member-two as host agents: openclaw clawsquads up");
    expect(output).not.toContain("claws add");
  });

  it("emits one JSON document on stdout when asked, and nothing on the logger", async () => {
    const root = await tempRoot();
    const cli = buildCli();
    await cli.run("clawsquads plan", { manifest: await writeManifest(root), json: true });
    expect(cli.stdout).toHaveLength(1);
    expect(JSON.parse(cli.stdout[0]!).readiness.rows.map((row: { id: string }) => row.id)).toEqual(["member-one", "member-two"]);
    expect(cli.logged).toHaveLength(0);
  });

  it("lists ephemeral profiles and how to spawn one", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root, {
      ephemerals: [{ id: "scout", purpose: "read-only survey", model: "anthropic/sonnet-4.6" }],
    });
    const cli = buildCli();
    await cli.run("clawsquads plan", { manifest: manifestPath });
    const output = cli.output();
    expect(output).toContain("scout");
    expect(output).toContain("eph:");
    // The removed ephemeral config patch must not come back: no host reads that key.
    expect(output).not.toContain("subagents.profiles");
  });
});

describe("clawsquads remove", () => {
  it("declares the config shrink intended, since unwriting the grants halves a small config", async () => {
    // The host refuses a write that shrinks a >=512-byte config below half its size
    // (upstream src/config/io.write-safety.ts) unless the writer passes allowConfigSizeDrop. Two tool grants per member are most of a small profile, so
    // without it `remove` fails with "Config write rejected (size-drop)" and leaves the grants behind.
    const root = await tempRoot();
    const calls: Parameters<NonNullable<ClawsquadsCliDeps["mutateConfig"]>>[0][] = [];
    const cli = buildCli(
      {},
      {
        mutateConfig: async (params) => {
          calls.push(params);
          await params.mutate({}, {} as never);
          return { changed: true } as never;
        },
      },
    );
    await cli.run("clawsquads remove", { manifest: await writeManifest(root), json: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.writeOptions?.allowConfigSizeDrop).toBe(true);
    expect(JSON.parse(cli.stdout[0]!)).toEqual({ removed: ["member-one", "member-two"], detached: [] });
  });

  it("names a host-source member under detached, never removed, and unwrites its config the same way", async () => {
    const root = await tempRoot();
    const calls: Parameters<NonNullable<ClawsquadsCliDeps["mutateConfig"]>>[0][] = [];
    const cli = buildCli(
      {},
      {
        mutateConfig: async (params) => {
          calls.push(params);
          await params.mutate({}, {} as never);
          return { changed: true } as never;
        },
      },
    );
    const manifestPath = await writeManifest(root, {
      specialists: [{ id: "member-two", source: "host" }],
    });
    await cli.run("clawsquads remove", { manifest: manifestPath, json: true });
    expect(JSON.parse(cli.stdout[0]!)).toEqual({ removed: ["member-one"], detached: ["member-two"] });
    // Unwriting is the same removeMemberConfigPatch call for both.
    expect(calls).toHaveLength(1);
  });
});

describe("clawsquads apply", () => {
  it("rejects conflicting claims before creating even the local seed files", async () => {
    const root = await tempRoot();
    const manifest = await writeManifest(root);
    await fs.mkdir(path.join(root, "other"));
    await writeManifest(path.join(root, "other"), { id: "other" });
    await expect(buildCli({ squadsDir: root }).run("clawsquads apply", { manifest })).rejects.toThrow(/already claimed/);
    await expect(fs.stat(path.join(root, "shared"))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("creates the squad directories and reports what it wrote", async () => {
    const root = await tempRoot();
    const cli = buildCli();
    await cli.run("clawsquads apply", { manifest: await writeManifest(root) });

    expect(await fs.stat(path.join(root, "shared"))).toBeTruthy();
    expect(cli.output()).toContain("created");
    expect(cli.output()).toContain("Create member-one, member-two as host agents: openclaw clawsquads up");
  });

  it("is idempotent: a second apply creates nothing new", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await buildCli().run("clawsquads apply", { manifest: manifestPath });

    const second = buildCli();
    await second.run("clawsquads apply", { manifest: manifestPath });
    expect(second.output()).toContain("existing");
    expect(second.output()).not.toContain("created ");
  });

  it("emits a single JSON document on stdout with --json, and nothing on the logger", async () => {
    const root = await tempRoot();
    const cli = buildCli();
    await cli.run("clawsquads apply", { manifest: await writeManifest(root), json: true });
    expect(cli.stdout).toHaveLength(1);
    const parsed = JSON.parse(cli.stdout[0]!) as Record<string, unknown>;
    expect(parsed).toHaveProperty("agents");
    expect(parsed).toHaveProperty("templates");
    expect(parsed).not.toHaveProperty("profilePatch");
    expect(cli.logged).toHaveLength(0);
  });

  it("reports served:false for a manifest outside squadsDir, served:true for one under it", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);

    const outside = buildCli();
    await outside.run("clawsquads apply", { manifest: manifestPath, json: true });
    expect((JSON.parse(outside.stdout[0]!) as { served: boolean }).served).toBe(false);

    const under = buildCli({ squadsDir: root });
    await under.run("clawsquads apply", { manifest: manifestPath, json: true });
    expect((JSON.parse(under.stdout[0]!) as { served: boolean }).served).toBe(true);
  });
});

describe("clawsquads apply --write and the bind allowlist", () => {
  type Draft = { agents?: { entries?: Record<string, { sandbox?: { docker?: Record<string, unknown> } }> } };
  const write: ClawsquadsCliDeps["mutateConfig"] = async (params) => {
    const draft = {};
    await params.mutate(draft, {} as never);
    return { persistedSourceConfig: draft } as never;
  };

  /** Drives apply --write on a sandboxed squad with an injected host answer; returns the written draft. */
  async function applyWrite(root: string, hostAccepts: () => Promise<boolean>) {
    const draft: Draft = {};
    const cli = buildCli(
      {},
      {
        hostAcceptsBindAllowlist: hostAccepts,
        mutateConfig: async (params) => {
          await params.mutate(draft as never, {} as never);
          return { persistedSourceConfig: draft } as never;
        },
      },
    );
    const manifest = await writeManifest(root, { sandbox: { enabled: true } });
    await cli.run("clawsquads apply", { manifest, write: true, json: true });
    return { cli, draft, parsed: JSON.parse(cli.stdout[0]!) as Record<string, unknown> };
  }

  it("writes allowedBindSources when the host schema lists it (openclaw#116175 hosts)", async () => {
    const root = await tempRoot();
    const { draft, parsed } = await applyWrite(root, async () => true);
    const docker = draft.agents?.entries?.["member-one"]?.sandbox?.docker;
    expect(docker?.binds).toEqual([`${path.join(root, "shared")}:/squad:rw`]);
    expect(docker?.allowedBindSources).toEqual([path.join(root, "shared")]);
    expect(parsed.bindAllowlistWritten).toBe(true);
  });

  it("writes the binds only, and says so, when the host schema has no bind allowlist", async () => {
    const root = await tempRoot();
    const { draft, parsed } = await applyWrite(root, async () => false);
    const docker = draft.agents?.entries?.["member-one"]?.sandbox?.docker;
    expect(docker?.binds).toHaveLength(1);
    expect(docker).not.toHaveProperty("allowedBindSources");
    expect(parsed.bindAllowlistWritten).toBe(false);
  });

  it("never asks the host about the allowlist for an unsandboxed squad", async () => {
    const root = await tempRoot();
    let asked = 0;
    const cli = buildCli(
      {},
      {
        hostAcceptsBindAllowlist: async () => {
          asked += 1;
          return true;
        },
        mutateConfig: write,
      },
    );
    const manifest = await writeManifest(root, { sandbox: { enabled: false } });
    await cli.run("clawsquads apply", { manifest, write: true, json: true });
    expect(asked).toBe(0);
    expect((JSON.parse(cli.stdout[0]!) as Record<string, unknown>).bindAllowlistWritten).toBe(false);
  });

  it("prints the pending note only on a host without the field", async () => {
    const root = await tempRoot();
    const manifest = await writeManifest(root, { sandbox: { enabled: true } });
    const without = buildCli({}, { hostAcceptsBindAllowlist: async () => false });
    await without.run("clawsquads apply", { manifest });
    expect(without.output()).toContain("no agents.entries.<id>.sandbox.docker.allowedBindSources");

    const withField = buildCli({}, { hostAcceptsBindAllowlist: async () => true });
    await withField.run("clawsquads apply", { manifest });
    expect(withField.output()).not.toContain("openclaw#116175");
    expect(withField.output()).toContain("allowedBindSources");
  });

  it("prints the not-served note after a --write whose manifest is outside squadsDir", async () => {
    const root = await tempRoot();
    const manifest = await writeManifest(root, { sandbox: { enabled: false } });
    const cli = buildCli(
      {},
      { mutateConfig: write },
    );
    await cli.run("clawsquads apply", { manifest, write: true });
    expect(cli.output()).toContain("not served by the gateway: move it under");
    expect(cli.output()).toContain("plugins.entries.clawsquads.config.manifestPath");
  });

  it("never prints the not-served note when the manifest is under squadsDir", async () => {
    const root = await tempRoot();
    const manifest = await writeManifest(root, { sandbox: { enabled: false } });
    const cli = buildCli(
      { squadsDir: root },
      { mutateConfig: write },
    );
    await cli.run("clawsquads apply", { manifest, write: true });
    expect(cli.output()).not.toContain("not served by the gateway");
  });
});

