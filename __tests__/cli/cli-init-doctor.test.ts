import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { hostWithAgents as host } from "../helpers/cli-fixtures.js";

const roots: string[] = [];
async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-init-")));
  roots.push(root);
  return root;
}
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

describe("clawsquads init + doctor", () => {
  it("refuses to write when a preset member id collides with a host agent, unless --force", async () => {
    const root = await tempRoot();
    const manifest = path.join(root, "squad.json");
    const base = { id: "squad-alpha", shared: path.join(root, "shared"), private: path.join(root, "private"), preset: "media-production", manifest };
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host(["squad-alpha-lead"]) });
    await expect(cli.run("clawsquads init", base)).rejects.toThrow(/init refused: 1 error\(s\)/);
    await expect(fs.stat(manifest)).rejects.toThrow();
    await cli.run("clawsquads init", { ...base, force: true });
    expect(JSON.parse(await fs.readFile(manifest, "utf8")).id).toBe("squad-alpha");
  });

  it("--json reports the path and the findings of a written manifest", async () => {
    const root = await tempRoot();
    const manifest = path.join(root, "squad.json");
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: host([]) });
    await cli.run("clawsquads init", { id: "squad-alpha", shared: path.join(root, "shared"), private: path.join(root, "private"), manifest, json: true });
    const doc = out[0] as { manifestPath: string; preset?: string; findings: { severity: string }[] };
    expect(doc.manifestPath).toBe(manifest);
    expect(doc.preset).toBe("starter-squad");
    expect(doc.findings.every((f) => f.severity === "warn")).toBe(true);
  });

  it("a --coordinator manifest with no roles is refused by coordinator-role", async () => {
    const root = await tempRoot();
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host([]) });
    await expect(cli.run("clawsquads init", { id: "squad-alpha", shared: path.join(root, "shared"), private: path.join(root, "private"), coordinator: "atlas", manifest: path.join(root, "squad.json") })).rejects.toThrow(/coordinator-role/);
  });

  it("init defaults --private to <squadsDir>/<id>/private even when agents.defaults.workspace is set; --private still wins", async () => {
    const root = await tempRoot();
    const run: ClawCommandRunner = async (args) =>
      args[0] === "config" && args[1] === "get" && args[2] === "agents.defaults.workspace"
        ? { code: 0, stdout: JSON.stringify(path.join(root, "host-agents")), stderr: "" }
        : host([])(args);
    const squadsDir = path.join(root, "squads");
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: run }, { squadsDir });
    const inferred = path.join(root, "a.json");
    await cli.run("clawsquads init", { id: "squad-alpha", shared: path.join(root, "shared"), manifest: inferred });
    expect(JSON.parse(await fs.readFile(inferred, "utf8")).privateRoot).toBe(path.join(squadsDir, "squad-alpha", "private"));
    const explicit = path.join(root, "b.json");
    await cli.run("clawsquads init", { id: "squad-beta", shared: path.join(root, "shared2"), private: path.join(root, "p"), manifest: explicit });
    expect(JSON.parse(await fs.readFile(explicit, "utf8")).privateRoot).toBe(path.join(root, "p"));
  });
});
