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

export function verifyEntries(pkg, manifest, included) {
  const { entry, styles, panelIcon, navigationIcon } = manifest.controlUi;
  const required = ["openclaw.plugin.json", "dist/build-info.json", pkg.main, pkg.types,
    ...pkg.openclaw.extensions, entry, ...styles, ...(panelIcon ? [panelIcon] : []),
    ...(navigationIcon ? [navigationIcon] : [])];
  for (const name of new Set(required)) {
    if (!included(name.replace(/^\.\//, ""))) throw new Error(`Missing plugin file: ${name}. Run pnpm build before packing.`);
  }
}

if (import.meta.main) {
  const json = file => JSON.parse(readFileSync(file, "utf8"));
  const pkg = json("package.json");
  const manifest = json("openclaw.plugin.json");
  if (process.argv[2]) {
    // CI supplies the actual npm file list after the prepack check.
    const [archive] = json(process.argv[2]);
    const files = new Set(archive.files.map(file => file.path));
    verifyEntries(pkg, manifest, name => files.has(name));
  } else {
    verifyEntries(pkg, manifest, name => statSync(name, { throwIfNoEntry: false })?.isFile());
    const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
    verifyBuild(pkg, json("dist/build-info.json"), git("rev-parse", "--short=8", "HEAD"),
      git("status", "--porcelain", "--untracked-files=all"), "dist");
  }
}
