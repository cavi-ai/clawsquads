// A squad export as one archive: what the writer packs, what the reader accepts and refuses.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

import { archiveEntries, packSquadArchive, readSquadArchive, sha256Hex, writeArchiveFiles, type ArchiveFile } from "../../src/templates/squad-archive.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});
async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-archive-")));
  roots.push(root);
  return root;
}

const file = (name: string, text: string): ArchiveFile => ({ path: name, contents: Buffer.from(text) });
const FILES = [file("squad-export.json", '{"goal":"ship"}\n'), file("member-one/package.json", '{"name":"member-one"}'), file("member-one/skills/plan/SKILL.md", "# Plan\n".repeat(200))];

/** The archive of `files` with its first header changed by `patch` and its checksum made valid again. */
function patched(files: ArchiveFile[], patch: (tar: Buffer) => void, seal = true): Buffer {
  const tar = Buffer.from(gunzipSync(packSquadArchive(files).bytes));
  patch(tar);
  if (seal) {
    tar.fill(" ", 148, 156);
    let sum = 0;
    for (let index = 0; index < 512; index += 1) sum += tar[index]!;
    tar.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  }
  return gzipSync(tar);
}
const rename = (name: string) => (tar: Buffer) => {
  tar.fill(0, 0, 100);
  tar.write(name, 0, 100, "utf8");
};
const refusal = (bytes: Buffer): string => {
  const read = readSquadArchive(bytes);
  return read.ok ? "accepted" : read.errors.join("; ");
};

describe("a squad archive", () => {
  it("gives back the files it was given, in path order, with their bytes", () => {
    const packed = packSquadArchive(FILES);
    const read = readSquadArchive(packed.bytes);
    if (!read.ok) throw new Error(read.errors.join("; "));
    expect(read.files.map((entry) => entry.path)).toEqual(["member-one/package.json", "member-one/skills/plan/SKILL.md", "squad-export.json"]);
    expect(read.files.map((entry) => entry.contents.toString())).toEqual([FILES[1]!.contents.toString(), FILES[2]!.contents.toString(), FILES[0]!.contents.toString()]);
    expect(read.sha256).toBe(sha256Hex(packed.bytes));
    expect(archiveEntries(read.files)[2]).toEqual({ path: "squad-export.json", bytes: 16, sha256: sha256Hex('{"goal":"ship"}\n') });
  });

  it("has the same digest for the same files in any order, and another for one changed byte", () => {
    const first = packSquadArchive(FILES).sha256;
    expect(packSquadArchive([...FILES].reverse()).sha256).toBe(first);
    expect(packSquadArchive([file("squad-export.json", '{"goal":"shop"}\n'), FILES[1]!, FILES[2]!]).sha256).not.toBe(first);
  });

  it("carries an empty file, a file of exactly one block and a path longer than 100 bytes", () => {
    const long = `member-one/${"deep/".repeat(22)}notes.md`;
    expect(Buffer.byteLength(long)).toBeGreaterThan(100);
    const files = [file("empty.txt", ""), file("block.bin", "x".repeat(512)), file(long, "deep")];
    const read = readSquadArchive(packSquadArchive(files).bytes);
    if (!read.ok) throw new Error(read.errors.join("; "));
    expect(Object.fromEntries(read.files.map((entry) => [entry.path, entry.contents.length]))).toEqual({ "block.bin": 512, "empty.txt": 0, [long]: 4 });
  });

  it("refuses to pack an unsafe path, a duplicate and a path no header can hold", () => {
    expect(() => packSquadArchive([file("../up.txt", "x")])).toThrow('unsafe path "../up.txt"');
    expect(() => packSquadArchive([file("/etc/passwd", "x")])).toThrow("unsafe path");
    expect(() => packSquadArchive([file("a\\b.txt", "x")])).toThrow("unsafe path");
    expect(() => packSquadArchive([file("a/./b.txt", "x")])).toThrow("unsafe path");
    expect(() => packSquadArchive([file("a.txt", "x"), file("A.txt", "y")])).toThrow('duplicate path "a.txt"');
    expect(() => packSquadArchive([file("a", "x"), file("a/b", "y")])).toThrow('"a" is a file and a folder in the same archive');
    expect(() => packSquadArchive([file("n".repeat(120), "x")])).toThrow("path too long for the archive");
  });

  it("does not pack more files than the reader accepts", () => {
    const files = Array.from({ length: 2001 }, (_, index) => file(`${index}.txt`, ""));
    expect(() => packSquadArchive(files)).toThrow(/at most|between 1 and 2000/);
  });

  it("is a tar the system tar lists", async () => {
    const root = await tempRoot();
    const target = path.join(root, "squad.tgz");
    await fs.writeFile(target, packSquadArchive(FILES).bytes);
    const { stdout } = await promisify(execFile)("tar", ["-tzf", target]);
    expect(stdout.trim().split("\n")).toEqual(["member-one/package.json", "member-one/skills/plan/SKILL.md", "squad-export.json"]);
  });

  it("refuses an archive the system tar made of a directory, which holds more than plain files", async () => {
    const root = await tempRoot();
    await fs.mkdir(path.join(root, "export", "member-one"), { recursive: true });
    await fs.writeFile(path.join(root, "export", "member-one", "package.json"), "{}");
    const target = path.join(root, "made-by-tar.tgz");
    await promisify(execFile)("tar", ["-czf", target, "-C", path.join(root, "export"), "."]);
    expect(refusal(await fs.readFile(target))).toMatch(/a squad archive holds plain files only|unsafe path/);
  });

  it("refuses a link, a directory entry and a path that leaves the folder", () => {
    const one = [file("member-one/package.json", "{}")];
    expect(refusal(patched(one, (tar) => tar.write("2", 156, 1, "ascii")))).toBe('"member-one/package.json": a squad archive holds plain files only');
    expect(refusal(patched(one, (tar) => tar.write("5", 156, 1, "ascii")))).toBe('"member-one/package.json": a squad archive holds plain files only');
    expect(refusal(patched(one, rename("../../outside.txt")))).toBe('unsafe path "../../outside.txt"');
    expect(refusal(patched(one, rename("/etc/cron.d/job")))).toBe('unsafe path "/etc/cron.d/job"');
    expect(refusal(patched(one, rename("member-one/../../x")))).toBe('unsafe path "member-one/../../x"');
    expect(refusal(patched(one, rename("C:\\x")))).toBe('unsafe path "C:\\\\x"');
  });

  it("refuses a changed header, a cut-off file, a second file of the same name and bytes that are no archive", () => {
    expect(refusal(patched(FILES, (tar) => tar.write("9", 0, 1, "ascii"), false))).toBe("not a squad archive: bad header at byte 0");
    const whole = Buffer.from(gunzipSync(packSquadArchive(FILES).bytes));
    expect(refusal(gzipSync(whole.subarray(0, 520)))).toBe('"member-one/package.json": the archive ends before the file does');
    expect(refusal(gzipSync(whole.subarray(0, 1024)))).toBe("the archive is cut off before its end");
    const twice = Buffer.concat([whole.subarray(0, 1024), whole]);
    expect(refusal(gzipSync(twice))).toBe('duplicate path "member-one/package.json"');
    expect(refusal(Buffer.from("not an archive"))).toMatch(/^not a squad archive: /);
    expect(refusal(gzipSync(Buffer.alloc(1024)))).toBe("the archive holds no file");
  });

  it("refuses a size that is not an octal number", () => {
    const one = [file("a", "hello")];
    const resize = (text: string) => (tar: Buffer) => {
      tar.fill(0, 124, 136);
      tar.write(text, 124, 12, "ascii");
    };
    for (const size of ["00000000005z", "5junk", "+5", "-5", ""]) {
      expect(refusal(patched(one, resize(size)))).toBe('"a": the size field is not a number');
    }
    expect(refusal(patched(one, resize("5 ")))).toBe("accepted");
  });

  it("refuses names that would land on one another: a file under a file, and one name in two Unicode forms", () => {
    const tarOf = (files: ArchiveFile[]) => Buffer.from(gunzipSync(packSquadArchive(files).bytes));
    const both = (first: ArchiveFile, second: ArchiveFile) => gzipSync(Buffer.concat([tarOf([first]).subarray(0, 1024), tarOf([second])]));
    expect(refusal(both(file("a", "x"), file("a/b", "y")))).toBe('"a" is a file and a folder in the same archive');
    expect(refusal(both(file("a/b", "y"), file("a", "x")))).toBe('"a" is a file and a folder in the same archive');
    const composed = "café".normalize("NFC");
    const split = "café".normalize("NFD");
    expect(composed).not.toBe(split);
    expect(refusal(both(file(composed, "x"), file(split, "y")))).toBe(`duplicate path ${JSON.stringify(split)}`);
  });

  it("writes its files under one folder and never over a file that is there", async () => {
    const root = await tempRoot();
    await writeArchiveFiles(FILES, path.join(root, "out"));
    expect(await fs.readFile(path.join(root, "out", "member-one", "skills", "plan", "SKILL.md"), "utf8")).toBe(FILES[2]!.contents.toString());
    await expect(writeArchiveFiles([FILES[0]!], path.join(root, "out"))).rejects.toThrow(/EEXIST/);
  });
});
