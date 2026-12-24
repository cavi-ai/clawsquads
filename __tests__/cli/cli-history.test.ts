import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { formatManifest, writeManifestAtomic } from "../../src/manifest/manifest-write.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { host } from "../helpers/cli-fixtures.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

/** A squads home whose `career` squad was created from the CLI and renamed in the tab. */
async function home() {
  const squadsDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-history-cli-")));
  roots.push(squadsDir);
  const manifestFor = (id: string, over: Record<string, unknown> = {}): SquadManifest => {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id,
      sharedDir: path.join(squadsDir, id, "shared"),
      privateRoot: path.join(squadsDir, id, "private"),
      coordinator: { id: `${id}-lead`, role: "coordinator" },
      specialists: [{ id: `${id}-scout`, domain: "search" }],
      ...over,
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    return parsed.manifest;
  };
  const pathFor = (id: string) => path.join(squadsDir, id, "squad.json");
  await fs.mkdir(path.join(squadsDir, "career"), { recursive: true });
  await writeManifestAtomic(pathFor("career"), manifestFor("career"), { actor: "cli" });
  await writeManifestAtomic(pathFor("career"), manifestFor("career", { name: "Career crew" }), { actor: "tab" });
  const out: unknown[] = [];
  const cli = cliHarness({ writeJson: (value) => out.push(value), runClawCommand: host }, { squadsDir });
  return { squadsDir, manifestPath: pathFor("career"), manifestFor, pathFor, out, cli };
}

const DIGEST = expect.stringMatching(/^[0-9a-f]{64}$/);

describe("clawsquads history", () => {
  it("lists the current revision and the kept ones, newest first", async () => {
    const { cli, out, manifestPath } = await home();
    await cli.run("clawsquads history list", { squad: "career", json: true });
    expect(out).toEqual([
      {
        manifestPath,
        current: { rev: 2, digest: DIGEST, at: expect.any(String), actor: "tab", summary: "name" },
        revisions: [{ rev: 1, digest: DIGEST, at: expect.any(String), actor: "cli", summary: "created" }],
      },
    ]);

    await cli.run("clawsquads history list", {});
    expect(cli.logs).toHaveLength(3);
    expect(cli.logs[0]).toBe(`${manifestPath}: revision 2, 1 earlier kept`);
    expect(cli.logs[1]).toMatch(/^\* {4}2 {2}\S+ {2}tab {9}[0-9a-f]{12} {2}name$/);
    expect(cli.logs[2]).toMatch(/^ {5}1 {2}\S+ {2}cli {9}[0-9a-f]{12} {2}created$/);
  });

  it("shows what changed from one revision to another", async () => {
    const { cli, out, manifestPath } = await home();
    await cli.run("clawsquads history diff", { squad: "career", from: "1" });
    expect(cli.logs.slice(0, 2)).toEqual(["--- revision 1", "+++ revision 2"]);
    expect(cli.logs.filter((line) => /^[+-](?![+-])/.test(line))).toEqual(['+  "name": "Career crew",']);

    await cli.run("clawsquads history diff", { squad: "career", from: "1", to: "1", json: true });
    expect(out).toEqual([{ manifestPath, from: 1, to: 1, changed: false, diff: [] }]);
    await cli.run("clawsquads history diff", { squad: "career", from: "2", to: "2" });
    expect(cli.logs.at(-1)).toBe("revision 2 and revision 2 are identical");

    await expect(cli.run("clawsquads history diff", { squad: "career", from: "9" })).rejects.toThrow("revision 9 is not kept");
    await expect(cli.run("clawsquads history diff", { squad: "career", from: "one" })).rejects.toThrow('--from must be a revision number, got "one"');
  });

  it("restores a revision and undoes the restore", async () => {
    const { cli, out, manifestPath, manifestFor } = await home();
    await cli.run("clawsquads history restore", { squad: "career", rev: "1", json: true });
    expect(await fs.readFile(manifestPath, "utf8")).toBe(formatManifest(manifestFor("career")));
    expect(out).toMatchObject([{ ok: true, manifestPath, restored: 1, current: { rev: 3, actor: "cli", summary: "restored revision 1" } }]);

    await cli.run("clawsquads history undo", { squad: "career" });
    expect(cli.logs.at(-1)).toBe("restored revision 2 as revision 4");
    expect((JSON.parse(await fs.readFile(manifestPath, "utf8")) as { name?: string }).name).toBe("Career crew");

    await expect(cli.run("clawsquads history restore", { squad: "career", rev: "0" })).rejects.toThrow('--rev must be a revision number, got "0"');
    await expect(cli.run("clawsquads history restore", { squad: "career", rev: "9" })).rejects.toThrow("revision 9 is not kept");
  });

  it("raises one part of the squad's version", async () => {
    const { cli, out, manifestPath } = await home();
    await cli.run("clawsquads history bump", { squad: "career", part: "minor", json: true });
    expect(out).toEqual([
      {
        ok: true,
        manifestPath,
        from: "0.1.0",
        to: "0.2.0",
        current: { rev: 3, digest: DIGEST, at: expect.any(String), actor: "cli", summary: "version 0.1.0 to 0.2.0" },
      },
    ]);
    expect(JSON.parse(await fs.readFile(manifestPath, "utf8"))).toMatchObject({ schemaVersion: 1, version: "0.2.0", name: "Career crew" });

    await cli.run("clawsquads history bump", { squad: "career", part: "patch" });
    expect(cli.logs.at(-1)).toBe("version 0.2.0 to 0.2.1 as revision 4");
    await expect(cli.run("clawsquads history bump", { squad: "career", part: "build" })).rejects.toThrow('--part must be major, minor or patch, got "build"');
  });

  it("says when there is no manifest or no earlier revision", async () => {
    const { cli, squadsDir, manifestFor, pathFor } = await home();
    await fs.mkdir(path.join(squadsDir, "solo"), { recursive: true });
    await writeManifestAtomic(pathFor("solo"), manifestFor("solo"), { actor: "cli" });
    await expect(cli.run("clawsquads history undo", { manifest: pathFor("solo") })).rejects.toThrow("no earlier revision is kept");
    await expect(cli.run("clawsquads history list", { manifest: pathFor("none") })).rejects.toThrow(`Squad manifest not found: ${pathFor("none")}`);
  });

  it("init records who created the manifest", async () => {
    const { cli, out, squadsDir, pathFor } = await home();
    await cli.run("clawsquads init", {
      id: "fresh",
      shared: path.join(squadsDir, "fresh", "shared"),
      private: path.join(squadsDir, "fresh", "private"),
      coordinator: "fresh-lead",
      specialist: ["fresh-scout"],
      manifest: pathFor("fresh"),
      force: true,
      json: true,
    });
    await cli.run("clawsquads history list", { manifest: pathFor("fresh"), json: true });
    expect(out.at(-1)).toMatchObject({ current: { rev: 1, actor: "cli", summary: "created" }, revisions: [] });
  });
});
