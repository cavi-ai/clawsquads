// Exports a squad's Template packages to a fixed path so `openclaw templates validate` can check them
// against the real schema. Opt-in: set CLAWSQUADS_EMIT_DIR to run it.
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseSquadManifest } from "../src/manifest/squad-manifest.js";
import { exportSquadTemplates } from "../src/templates/template-export.js";

const emitDir = process.env.CLAWSQUADS_EMIT_DIR?.trim();

describe.skipIf(!emitDir)("emit packages for templates validate", () => {
  it("writes a squad's Template packages to CLAWSQUADS_EMIT_DIR/packages", async () => {
    const root = path.resolve(emitDir as string);
    await fs.mkdir(root, { recursive: true });
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      name: "Alpha Squad",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: {
        id: "member-one",
        role: "planner",
        identity: { name: "Ada", avatar: "data:image/png;base64,aGVsbG8=" },
      },
      specialists: [{ id: "member-two", role: "builder", domain: "delivery" }],
      ephemerals: [{ id: "scout", purpose: "read-only survey" }],
    });
    if (!result.ok) {
      throw new Error(result.errors.join("; "));
    }
    const exported = await exportSquadTemplates(result.manifest, { manifestDir: root, outDir: path.join(root, "packages") });
    expect(exported.members).toHaveLength(2);
  });
});
