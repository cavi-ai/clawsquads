import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { hostFixture } from "../helpers/host-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function setup(config: Record<string, unknown> = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-cli-library-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  await fs.mkdir(path.join(squadsDir, "garden"), { recursive: true });
  await fs.writeFile(
    path.join(squadsDir, "garden", "squad.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "garden",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "lead" },
      specialists: [{ id: "builder" }],
    }),
  );
  const run: ClawCommandRunner = async (args) => {
    if (args[0] === "config" && args[1] === "get") {
      let cursor: unknown = config;
      for (const segment of args[2]!.split(".")) cursor = (cursor as Record<string, unknown> | undefined)?.[segment];
      return cursor === undefined
        ? { code: 1, stdout: JSON.stringify({ ok: false, error: { message: "valid but unset" } }), stderr: "" }
        : { code: 0, stdout: JSON.stringify(cursor), stderr: "" };
    }
    if (args[0] === "gateway") return { code: 0, stdout: JSON.stringify({ shutdownBudget: { activeWork: {} } }), stderr: "" };
    if (args[0] === "workboard" && args[1] === "list") return { code: 1, stdout: "", stderr: "board offline" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const written: Record<string, unknown> = {};
  const out: unknown[] = [];
  const cli = cliHarness(
    { writeJson: (value) => out.push(value), runClawCommand: run, mutateConfig: (async ({ mutate }: { mutate: (d: Record<string, unknown>) => void }) => mutate(written)) as never },
    { squadsDir },
  );
  return { cli, out, written, root };
}

describe("clawsquads library", () => {
  it("plan prints the changes and writes nothing", async () => {
    const { cli, out, written } = await setup();
    await cli.run("clawsquads library plan", { squad: "garden", mode: "team", json: true });
    expect(out[0]).toMatchObject({ storeKey: "squad-garden", members: ["lead", "builder"], refusals: [] });
    expect(written).toEqual({});
  });

  it("plan rejects a missing mode", async () => {
    const { cli } = await setup();
    await expect(cli.run("clawsquads library plan", { squad: "garden" })).rejects.toThrow(/--mode team/);
  });

  it("setup writes the config and LIBRARY.md; --no-ping creates no cards", async () => {
    const { cli, out, written, root } = await setup();
    await cli.run("clawsquads library setup", { squad: "garden", mode: "team", ping: false, json: true });
    expect(written).toMatchObject({ plugins: { slots: { memory: "knowledge" } } });
    expect(out[0]).toMatchObject({ file: { state: "written" } });
    expect(out[0]).not.toHaveProperty("cards");
    await expect(fs.stat(path.join(root, "shared", "LIBRARY.md"))).resolves.toBeTruthy();
  });

  it("setup throws on a refusal after reporting it", async () => {
    const { cli, out, written } = await setup({ plugins: { slots: { memory: "memory-core" } } });
    await expect(cli.run("clawsquads library setup", { squad: "garden", mode: "own", json: true })).rejects.toThrow(/memory-core/);
    expect(out[0]).toMatchObject({ refusals: [{ code: "memory-slot-taken" }] });
    expect(written).toEqual({});
  });

  it("reports partial setup and fails the command when the guide cards could not be assigned", async () => {
    const { cli, out } = await setup();
    await expect(cli.run("clawsquads library setup", { squad: "garden", mode: "team", json: true })).rejects.toThrow(/board offline/);
    expect(out[0]).toMatchObject({ file: { state: "written" }, cards: { failed: [{ member: "lead" }, { member: "builder" }] } });
  });

  it("status reports a missing member", async () => {
    const { cli, out } = await setup({
      plugins: { slots: { memory: "knowledge" }, entries: { knowledge: { config: { stores: { "squad-garden": { agents: ["lead"] } } } } } },
    });
    await cli.run("clawsquads library status", { squad: "garden", json: true });
    expect(out[0]).toMatchObject({ knowledgeEnabled: true, missingMembers: ["builder"] });
  });

  it("setup observes live readHostConfig updates made after CLI registration", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-cli-library-live-")));
    roots.push(root);
    const squadsDir = path.join(root, "squads");
    await fs.mkdir(path.join(squadsDir, "garden"), { recursive: true });
    await fs.writeFile(
      path.join(squadsDir, "garden", "squad.json"),
      JSON.stringify({
        schemaVersion: 1,
        id: "garden",
        sharedDir: path.join(root, "shared"),
        privateRoot: path.join(root, "private"),
        coordinator: { id: "lead" },
        specialists: [{ id: "builder" }],
      }),
    );
    const host = hostFixture({ agents: { list: [{ id: "lead" }, { id: "builder" }] } });
    const startupSnapshot = structuredClone(host.config);
    const out: unknown[] = [];
    const cli = cliHarness(
      {
        writeJson: (value) => out.push(value),
        runClawCommand: host.run,
        mutateConfig: host.mutateConfig as never,
        readHostConfig: () => host.config,
      },
      { squadsDir },
      startupSnapshot,
    );

    host.config.agents = { list: [{ id: "lead" }] };

    await expect(cli.run("clawsquads library setup", { squad: "garden", mode: "team", json: true })).rejects.toThrow(/builder/);
    expect(out[0]).toMatchObject({
      cards: {
        created: [{ member: "lead" }],
        failed: [{ member: "builder", error: expect.stringContaining("no longer configured in OpenClaw") }],
      },
    });
  });
});
