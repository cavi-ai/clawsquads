// Copies the tab's runtime chunks (browser JavaScript the server reads as text) from src/ to the
// same path under dist/src, beside the compiled modules that read them.
// Usage: node scripts/copy-tab-runtime.mjs [distDir]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "src");
const outDir = path.join(path.resolve(process.argv[2] ?? path.join(root, "dist")), "src");

let count = 0;
for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
  const from = path.join(entry.parentPath, entry.name);
  const to = path.join(outDir, path.relative(srcDir, from));
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  count += 1;
}
if (count === 0) {
  console.error("copy-tab-runtime: found no .js chunk under src/");
  process.exit(1);
}
console.log(`tab-runtime: copied ${count} chunks to ${path.relative(root, outDir) || outDir}`);
