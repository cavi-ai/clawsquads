import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// The stamp itself is written last. Include copied browser chunks and declarations too.
export function runtimeDigest(dist) {
  const hash = createHash("sha256");
  for (const name of readdirSync(dist, { recursive: true }).sort()) {
    const file = path.join(dist, name);
    if (name === "build-info.json" || !statSync(file).isFile()) continue;
    const bytes = readFileSync(file);
    hash.update(JSON.stringify([name, bytes.length])).update(bytes);
  }
  return hash.digest("hex");
}

export function verifyBuild(pkg, stamp, head, dirty, dist) {
  if (dirty || stamp.dirty !== false || stamp.commit !== head || stamp.version !== pkg.version ||
      stamp.name !== pkg.name || stamp.runtimeDigest !== runtimeDigest(dist)) {
    throw new Error("Stale or modified plugin build. Run pnpm build on the clean release commit before packing.");
  }
}

export function verifyEntries(pkg, manifest, included, surface = null) {
  if (manifest.version !== pkg.version) {
    throw new Error(`Version mismatch: openclaw.plugin.json (${manifest.version}) !== package.json (${pkg.version}).`);
  }
  const { entry, styles, panelIcon, navigationIcon } = manifest.controlUi;
  const required = ["openclaw.plugin.json", "dist/build-info.json", pkg.main, pkg.types,
    ...pkg.openclaw.extensions, entry, ...styles, ...(panelIcon ? [panelIcon] : []),
    ...(navigationIcon ? [navigationIcon] : [])];
  for (const name of new Set(required)) {
    if (!included(name.replace(/^\.\//, ""))) throw new Error(`Missing plugin file: ${name}. Run pnpm build before packing.`);
  }
  if (surface) {
    const declared = new Set((pkg.files ?? []).map((f) => String(f).replace(/\/$/, "")));
    for (const entryName of [...surface.dirs, ...surface.files]) {
      if (!declared.has(entryName)) throw new Error(`Runtime surface entry "${entryName}" missing from package.json "files".`);
    }
    for (const file of surface.files) {
      if (!included(file)) throw new Error(`Missing runtime surface file: ${file}.`);
    }
    for (const icon of [panelIcon, navigationIcon].filter(Boolean)) {
      if (!icon.startsWith("assets/")) throw new Error(`controlUi icon "${icon}" must live under assets/.`);
    }
  }
}

if (import.meta.main) {
  const json = file => JSON.parse(readFileSync(file, "utf8"));
  const pkg = json("package.json");
  const manifest = json("openclaw.plugin.json");
  const surface = json("scripts/runtime-surface.json");
  if (process.argv[2]) {
    // CI supplies the actual npm file list after the prepack check.
    const [archive] = json(process.argv[2]);
    const files = new Set(archive.files.map(file => file.path));
    verifyEntries(pkg, manifest, name => files.has(name), surface);
  } else {
    verifyEntries(pkg, manifest, name => statSync(name, { throwIfNoEntry: false })?.isFile(), surface);
    const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
    verifyBuild(pkg, json("dist/build-info.json"), git("rev-parse", "--short=8", "HEAD"),
      git("status", "--porcelain", "--untracked-files=all"), "dist");
  }
}
