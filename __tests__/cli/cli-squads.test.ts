import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { cliHarness } from "../helpers/cli-harness.js";
import { hostWithAgents as host } from "../helpers/cli-fixtures.js";

const roots: string[] = [];
async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-cli-squads-")));
  roots.push(root);
  return root;
}
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

describe("init --id alone", () => {
  it("writes <squadsDir>/<id>/squad.json from Starter Squad with the layout's directories", async () => {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: host([]) }, { squadsDir });
    await cli.run("clawsquads init", { id: "squad-alpha", json: true });
    const file = path.join(squadsDir, "squad-alpha", "squad.json");
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    expect(manifest.sharedDir).toBe(path.join(squadsDir, "squad-alpha", "shared"));
    expect(manifest.privateRoot).toBe(path.join(squadsDir, "squad-alpha", "private"));
    expect(manifest.coordinator.id).toBe("squad-alpha-atlas");
    expect(out[0]).toMatchObject({ manifestPath: file, preset: "starter-squad" });
  });

  it("two preset squads never collide on member ids thanks to squad-prefixed ids", async () => {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host([]) }, { squadsDir });
    await cli.run("clawsquads init", { id: "squad-alpha" });
    await cli.run("clawsquads init", { id: "squad-beta" });
    const alpha = JSON.parse(await fs.readFile(path.join(squadsDir, "squad-alpha", "squad.json"), "utf8"));
    const beta = JSON.parse(await fs.readFile(path.join(squadsDir, "squad-beta", "squad.json"), "utf8"));
    expect(alpha.coordinator.id).toBe("squad-alpha-atlas");
    expect(beta.coordinator.id).toBe("squad-beta-atlas");
  });

  it("refuses an id already registered at an external manifestPath, writing nothing under the home", async () => {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const external = path.join(root, "elsewhere", "squad.json");
    const cli0 = cliHarness({ writeJson: () => {}, runClawCommand: host([]) }, { squadsDir });
    await cli0.run("clawsquads init", { id: "squad-external", manifest: external, shared: path.join(root, "s"), private: path.join(root, "p") });
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host([]) }, { squadsDir, manifestPath: external });
    await expect(cli.run("clawsquads init", { id: "squad-external" })).rejects.toThrow(/squad-external.*already exists/);
    await expect(fs.stat(path.join(squadsDir, "squad-external", "squad.json"))).rejects.toThrow();
  });

  it("--coordinator still works and keeps --shared/--private when given", async () => {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host([]) }, { squadsDir });
    await cli.run("clawsquads init", { id: "squad-alpha", coordinator: "atlas", shared: path.join(root, "s"), private: path.join(root, "p"), force: true });
    const manifest = JSON.parse(await fs.readFile(path.join(squadsDir, "squad-alpha", "squad.json"), "utf8"));
    expect(manifest.sharedDir).toBe(path.join(root, "s"));
    expect(manifest.coordinator).toEqual({ id: "atlas" });
  });
});

describe("selecting a squad", () => {
  async function twoSquads() {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host([]) }, { squadsDir });
    await cli.run("clawsquads init", { id: "squad-alpha" });
    return { root, squadsDir };
  }

  it("with one squad, commands need no --squad", async () => {
    const { squadsDir } = await twoSquads();
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: host([]) }, { squadsDir });
    await cli.run("clawsquads status", { json: true });
    expect(out[0]).toMatchObject({ squadId: "squad-alpha" });
  });

  it("with several, --squad picks one and its absence lists them", async () => {
    const { squadsDir } = await twoSquads();
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: host([]) }, { squadsDir });
    await cli.run("clawsquads init", { id: "squad-beta", preset: "knowledge-lab", force: true });
    await expect(cli.run("clawsquads status", { json: true })).rejects.toThrow(/Several squads: squad-alpha, squad-beta/);
    await cli.run("clawsquads status", { squad: "squad-beta", json: true });
    expect(out[0]).toMatchObject({ squadId: "squad-beta" });
    await expect(cli.run("clawsquads status", { squad: "nope", json: true })).rejects.toThrow(/No squad "nope"/);
  });

  it("with none, the error says to run init", async () => {
    const root = await tempRoot();
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host([]) }, { squadsDir: path.join(root, "empty") });
    await expect(cli.run("clawsquads status", { json: true })).rejects.toThrow(/clawsquads init --id/);
  });

  it("a config manifestPath outside the home counts as a squad", async () => {
    const root = await tempRoot();
    const external = path.join(root, "elsewhere", "squad.json");
    const cli0 = cliHarness({ writeJson: () => {}, runClawCommand: host([]) }, { squadsDir: path.join(root, "squads") });
    await cli0.run("clawsquads init", { id: "squad-external", manifest: external, shared: path.join(root, "s"), private: path.join(root, "p") });
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: host([]) }, { squadsDir: path.join(root, "squads"), manifestPath: external });
    await cli.run("clawsquads status", { json: true });
    expect(out[0]).toMatchObject({ squadId: "squad-external" });
  });
});

describe("list", () => {
  it("reports every squad with its members, install state, and parse errors", async () => {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: host([]) }, { squadsDir });
    await cli.run("clawsquads init", { id: "squad-alpha", preset: "marketing-growth" });
    await fs.mkdir(path.join(squadsDir, "broken"));
    await fs.writeFile(path.join(squadsDir, "broken", "squad.json"), "{");
    await cli.run("clawsquads list", { json: true });
    const doc = out[0] as { squadsDir: string; squads: Record<string, unknown>[] };
    expect(doc.squadsDir).toBe(squadsDir);
    expect(doc.squads.map((s) => s.id)).toEqual(["broken", "squad-alpha"]);
    expect(doc.squads[0]).toMatchObject({ parseError: expect.stringContaining("not valid JSON") });
    expect(doc.squads[1]).toMatchObject({ members: ["squad-alpha-lead", "squad-alpha-strategist", "squad-alpha-copywriter", "squad-alpha-analyst"], installed: false, orphaned: [], external: false });
  });
});
