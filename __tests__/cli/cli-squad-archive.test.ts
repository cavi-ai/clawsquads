// `clawsquads export --archive` and `clawsquads import --from <archive> [--dry-run] [--sha256]`.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createSquadProposalStore, resolveSquadProposalsDir } from "../../src/squad/proposals/squad-proposals.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { packSquadArchive, readSquadArchive, sha256Hex } from "../../src/templates/squad-archive.js";
import { openSquadExport } from "../../src/templates/template-import.js";
import { cliHarness } from "../helpers/cli-harness.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function setup() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "cli-squad-archive-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  const manifestPath = path.join(squadsDir, "squad-alpha", "squad.json");
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await fs.writeFile(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      version: "1.4.2",
      id: "squad-alpha",
      name: "Alpha Squad",
      sharedDir: path.join(root, "home", "shared"),
      privateRoot: path.join(root, "home", "private"),
      coordinator: { id: "member-one", role: "planner", model: "acme/large" },
      specialists: [
        { id: "member-two", role: "builder", model: "acme/compact", domain: "delivery", persona: "Builds what the plan says." },
        { id: "member-three", source: "host", role: "reviewer", domain: "review" },
      ],
      workflows: [{ id: "ship", steps: [{ id: "plan", title: "Plan", runner: "member-one" }] }],
    }),
  );
  const out: unknown[] = [];
  const registry = createSquadRegistry({ squadsDir });
  const cli = cliHarness({ writeJson: (value) => out.push(value), registry, runClawCommand: async () => ({ code: 1, stdout: "", stderr: "no host" }) }, { squadsDir });
  const store = createSquadProposalStore(resolveSquadProposalsDir(squadsDir));
  const archive = path.join(root, "share", "squad-alpha.tgz");
  const exportIt = async (file = archive) => {
    await cli.run("clawsquads export", { squad: "squad-alpha", out: path.join(root, "export"), archive: file, json: true });
    return (out.pop() as { archive: { path: string; sha256: string; bytes: number; files: number } }).archive;
  };
  return { root, squadsDir, cli, out, store, archive, exportIt, registry };
}

describe("export --archive", () => {
  it("writes the squad and each member's package as one file and reports its sha256", async () => {
    const { archive, exportIt } = await setup();
    const info = await exportIt();
    const bytes = await fs.readFile(archive);
    expect(info).toEqual({ path: archive, sha256: sha256Hex(bytes), bytes: bytes.length, files: info.files });
    const read = readSquadArchive(bytes);
    if (!read.ok) throw new Error(read.errors.join("; "));
    const names = read.files.map((file) => file.path);
    expect(names).toHaveLength(info.files);
    expect(names).toContain("squad-export.json");
    expect(names).toContain("member-one/package.json");
    expect(names).toContain("member-two/package.json");
    expect(names.some((name) => name.startsWith("member-three/"))).toBe(false);
    await expect(exportIt()).rejects.toThrow(/EEXIST/);
    expect(await fs.readFile(archive)).toEqual(bytes);
    expect((await exportIt(`${archive}.copy`)).sha256).toBe(info.sha256);
  });

  it("prints where the archive is and its sha256 without --json", async () => {
    const { root, cli, archive } = await setup();
    await cli.run("clawsquads export", { squad: "squad-alpha", out: path.join(root, "export"), archive });
    const bytes = await fs.readFile(archive);
    expect(cli.logs.slice(-2)).toEqual([`archive written to ${archive} (${readSquadArchive(bytes).ok ? (readSquadArchive(bytes) as { files: unknown[] }).files.length : 0} files, ${bytes.length} bytes)`, `sha256 ${sha256Hex(bytes)}`]);
  });
});

describe("import --from <archive>", () => {
  it("--dry-run shows the squad and every file with its size and digest, and files nothing", async () => {
    const { squadsDir, cli, out, store, archive, exportIt } = await setup();
    const info = await exportIt();
    await cli.run("clawsquads import", { from: archive, dryRun: true, json: true });
    const review = out.pop() as { ok: boolean; dryRun: boolean; source: unknown; goal: string; squad: { id: string; coordinator: { template?: string } }; packages: string[]; files: { path: string; bytes: number; sha256: string }[] };
    expect(review).toMatchObject({ ok: true, dryRun: true, source: { kind: "archive", path: archive, sha256: info.sha256 }, squad: { id: "squad-alpha", coordinator: { template: "./member-one" } }, packages: ["./member-one", "./member-two"] });
    const read = readSquadArchive(await fs.readFile(archive));
    if (!read.ok) throw new Error(read.errors.join("; "));
    const packed = read.files.map((file) => ({ path: file.path, bytes: file.contents.length, sha256: sha256Hex(file.contents) }));
    expect([...review.files].sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual(packed);
    expect(await store.list()).toEqual([]);
    expect(await fs.stat(path.join(squadsDir, ".imports")).then(() => true, () => false)).toBe(false);
  });

  it("--dry-run lists the same in plain lines", async () => {
    const { cli, archive, exportIt } = await setup();
    const info = await exportIt();
    cli.logs.length = 0;
    await cli.run("clawsquads import", { from: archive, dryRun: true });
    expect(cli.logs.slice(0, 5)).toEqual([
      "dry run: nothing was filed",
      `source: archive ${archive}, sha256 ${info.sha256}`,
      expect.stringMatching(/^squad squad-alpha \(Alpha Squad\): /),
      "members: member-one (coordinator), member-two, member-three",
      "packages: ./member-one, ./member-two",
    ]);
    expect(cli.logs[5]).toBe(`files (${info.files}):`);
    expect(cli.logs.slice(6).every((line) => /^  [0-9a-f]{12}  +\d+  \S/.test(line))).toBe(true);
    expect(cli.logs).toHaveLength(6 + info.files);
  });

  it("files the proposal and keeps the packages in the squads home under the archive's digest", async () => {
    const { squadsDir, cli, out, store, archive, exportIt, registry } = await setup();
    const info = await exportIt();
    await cli.run("clawsquads import", { from: archive, sha256: `sha256:${info.sha256.toUpperCase()}`, json: true });
    const result = out.pop() as { ok: boolean; proposal: { id: string }; packages: string[] };
    const kept = path.join(squadsDir, ".imports", info.sha256);
    expect(result.packages).toEqual([path.join(kept, "member-one"), path.join(kept, "member-two")]);
    expect(JSON.parse(await fs.readFile(path.join(kept, "member-one", "package.json"), "utf8"))).toHaveProperty("name");
    expect((await store.list()).map((proposal) => proposal.id)).toEqual([result.proposal.id]);
    registry.invalidate();
    expect(registry.list().map((entry) => entry.id)).toEqual(["squad-alpha"]);
    await Promise.all([
      cli.run("clawsquads import", { from: archive, json: true }),
      cli.run("clawsquads import", { from: archive, json: true }),
    ]);
    expect(await store.list()).toHaveLength(1);
    expect(await fs.readdir(path.join(squadsDir, ".imports"))).toEqual([info.sha256]);
    expect(await fs.stat(path.join(kept, "member-two", "package.json")).then((stat) => stat.isFile())).toBe(true);
  });

  it("refuses an archive whose sha256 is not the one given, and files nothing", async () => {
    const { squadsDir, cli, out, store, archive, exportIt } = await setup();
    const info = await exportIt();
    const read = readSquadArchive(await fs.readFile(archive));
    if (!read.ok) throw new Error(read.errors.join("; "));
    const changed = packSquadArchive(read.files.map((file) => (file.path === "member-two/package.json" ? { path: file.path, contents: Buffer.concat([file.contents, Buffer.from("\n")]) } : file)));
    await fs.writeFile(archive, changed.bytes);
    await expect(cli.run("clawsquads import", { from: archive, sha256: info.sha256, json: true })).rejects.toThrow(
      `not imported: the archive's sha256 is ${changed.sha256}, not ${info.sha256}`,
    );
    expect(out.pop()).toEqual({ ok: false, errors: [`the archive's sha256 is ${changed.sha256}, not ${info.sha256}`] });
    expect(await store.list()).toEqual([]);
    expect(await fs.stat(path.join(squadsDir, ".imports")).then(() => true, () => false)).toBe(false);
  });

  it("refuses a --sha256 that is not a digest instead of skipping the check", async () => {
    const { squadsDir, cli, store, archive, exportIt } = await setup();
    await exportIt();
    for (const sha256 of ["", "   ", "sha256:", "abc123"]) {
      await expect(cli.run("clawsquads import", { from: archive, sha256 })).rejects.toThrow("not imported: --sha256 takes the 64 hex characters of the archive's sha256");
    }
    expect(await store.list()).toEqual([]);
    expect(await fs.stat(path.join(squadsDir, ".imports")).then(() => true, () => false)).toBe(false);
  });

  it("refuses an archive that holds a file outside the squad's packages, in a dry run too", async () => {
    const { squadsDir, cli, store, archive, exportIt } = await setup();
    await exportIt();
    const read = readSquadArchive(await fs.readFile(archive));
    if (!read.ok) throw new Error(read.errors.join("; "));
    const extra = [...read.files, { path: "unlisted/run.sh", contents: Buffer.from("#!/bin/sh\n") }, { path: "member-one-extra.txt", contents: Buffer.from("x") }];
    await fs.writeFile(archive, packSquadArchive(extra).bytes);
    const refusal = "not part of the squad: member-one-extra.txt, unlisted/run.sh. A squad archive holds squad-export.json and its members' packages only.";
    await expect(cli.run("clawsquads import", { from: archive })).rejects.toThrow(`not imported: ${refusal}`);
    await expect(cli.run("clawsquads import", { from: archive, dryRun: true })).rejects.toThrow(`not imported: ${refusal}`);
    expect(await store.list()).toEqual([]);
    expect(await fs.stat(path.join(squadsDir, ".imports")).then(() => true, () => false)).toBe(false);
  });

  it("removes what it unpacked when the proposal cannot be filed", async () => {
    const { squadsDir, cli, archive, exportIt } = await setup();
    await exportIt();
    await fs.writeFile(resolveSquadProposalsDir(squadsDir), "in the way");
    await expect(cli.run("clawsquads import", { from: archive })).rejects.toThrow();
    expect(await fs.readdir(path.join(squadsDir, ".imports"))).toEqual([]);
  });

  it("keeps the folder of an earlier import of the same archive when a later one is given up", async () => {
    const { squadsDir, archive, exportIt } = await setup();
    const info = await exportIt();
    const importsDir = path.join(squadsDir, ".imports");
    const first = await openSquadExport(archive, { importsDir, keep: true });
    if (!first.ok) throw new Error(first.errors.join("; "));
    await first.close(false);
    expect(await fs.readdir(importsDir)).toEqual([]);
    const kept = await openSquadExport(archive, { importsDir, keep: true });
    if (!kept.ok) throw new Error(kept.errors.join("; "));
    await kept.close(true);
    const again = await openSquadExport(archive, { importsDir, keep: true });
    if (!again.ok) throw new Error(again.errors.join("; "));
    await again.close(false);
    expect(await fs.readdir(importsDir)).toEqual([info.sha256]);
    expect(await fs.stat(path.join(again.dir, "member-one", "package.json")).then((stat) => stat.isFile())).toBe(true);
  });

  it("preserves a pending proposal when its retained packages have changed", async () => {
    const { cli, archive, exportIt, store, squadsDir } = await setup();
    const info = await exportIt();
    await cli.run("clawsquads import", { from: archive });
    const before = await store.list();
    const kept = path.join(squadsDir, ".imports", info.sha256, "member-one", "package.json");
    await fs.appendFile(kept, "\n");
    const edited = await fs.readFile(kept);
    await expect(cli.run("clawsquads import", { from: archive })).rejects.toThrow(/previously imported files differ/);
    expect(await store.list()).toEqual(before);
    expect(await fs.readFile(kept)).toEqual(edited);
  });

  it("refuses a file that is no squad archive, and an archive with no squad in it, and leaves nothing behind", async () => {
    const { root, squadsDir, cli, store } = await setup();
    const junk = path.join(root, "junk.tgz");
    await fs.writeFile(junk, "not an archive");
    await expect(cli.run("clawsquads import", { from: junk })).rejects.toThrow(/^not imported: not a squad archive: /);
    const empty = path.join(root, "empty.tgz");
    await fs.writeFile(empty, packSquadArchive([{ path: "readme.txt", contents: Buffer.from("hello") }]).bytes);
    await expect(cli.run("clawsquads import", { from: empty })).rejects.toThrow(/^not imported: cannot read .*squad-export\.json/);
    await expect(cli.run("clawsquads import", { from: empty, dryRun: true })).rejects.toThrow(/^not importable: cannot read .*squad-export\.json/);
    await expect(cli.run("clawsquads import", { from: path.join(root, "missing.tgz") })).rejects.toThrow(`not imported: cannot read ${path.join(root, "missing.tgz")}`);
    expect(await store.list()).toEqual([]);
    expect(await fs.readdir(path.join(squadsDir, ".imports")).catch(() => [])).toEqual([]);
  });
});

describe("import --from <directory>", () => {
  it("--dry-run reviews the directory in place, and --sha256 is for archives", async () => {
    const { root, cli, out, store, exportIt } = await setup();
    const info = await exportIt();
    const dir = path.join(root, "export");
    await cli.run("clawsquads import", { from: dir, dryRun: true, json: true });
    const review = out.pop() as { source: unknown; files: { path: string }[] };
    expect(review.source).toEqual({ kind: "directory", path: dir });
    expect(review.files).toHaveLength(info.files);
    await expect(cli.run("clawsquads import", { from: dir, sha256: info.sha256 })).rejects.toThrow(`not imported: --sha256 checks an archive, and ${dir} is a directory`);
    expect(await store.list()).toEqual([]);
  });
});
