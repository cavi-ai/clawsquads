import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { listDirectories } from "../../../src/host/dir-listing.js";

let root: string;

beforeAll(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-dirlist-")));
  await fs.mkdir(path.join(root, "beta"));
  await fs.mkdir(path.join(root, "alpha"));
  await fs.mkdir(path.join(root, ".hidden"));
  await fs.writeFile(path.join(root, "file.txt"), "x");
  await fs.mkdir(path.join(root, "real-target"));
  await fs.symlink(path.join(root, "real-target"), path.join(root, "link-to-dir"));
  await fs.symlink(path.join(root, "file.txt"), path.join(root, "link-to-file"));
  await fs.symlink(path.join(root, "gone"), path.join(root, "dangling"));
});

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("listDirectories", () => {
  it("lists folders only, visible ones first by name then hidden ones, following folder symlinks", async () => {
    const listing = await listDirectories(root);
    expect(listing.path).toBe(root);
    expect(listing.parent).toBe(path.dirname(root));
    expect(listing.home).toBe(os.homedir());
    expect(listing.entries.map((e) => e.name)).toEqual(["alpha", "beta", "link-to-dir", "real-target", ".hidden"]);
    expect(listing.entries.find((e) => e.name === ".hidden")).toEqual({ name: ".hidden", path: path.join(root, ".hidden"), hidden: true });
    expect(listing.entries[0]).toEqual({ name: "alpha", path: path.join(root, "alpha") });
  });

  it("an empty path lists the home folder", async () => {
    expect((await listDirectories("")).path).toBe(path.resolve(os.homedir()));
  });

  it("the filesystem root has no parent", async () => {
    expect((await listDirectories("/")).parent).toBeUndefined();
  });

  it("rejects ENOENT for a missing folder and ENOTDIR for a file", async () => {
    await expect(listDirectories(path.join(root, "nope"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(listDirectories(path.join(root, "file.txt"))).rejects.toMatchObject({ code: "ENOTDIR" });
  });
});
