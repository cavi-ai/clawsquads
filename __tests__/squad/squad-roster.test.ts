import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveClawsquadsPluginConfig } from "../../src/config.js";
import { readSquadManifestSync } from "../../src/manifest/squad-manifest-file-sync.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { buildSquadRoster, formatSquadRoster } from "../../src/squad/squad-roster.js";

const roots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-roster-")));
  roots.push(root);
  return root;
}

function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha Squad",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" },
    specialists: [{ id: "member-two", role: "builder" }],
  });
  if (!result.ok) {
    throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  }
  return result.manifest;
}

afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

describe("squad roster", () => {
  it("marks the caller and lists every teammate", () => {
    const roster = buildSquadRoster(manifest(), "member-two");
    expect(roster.self).toBe("member-two");
    expect(roster.members.map((member) => member.id)).toEqual(["member-one", "member-two"]);
    expect(roster.members.find((member) => member.id === "member-two")?.isSelf).toBe(true);
    expect(roster.members.find((member) => member.id === "member-one")?.isSelf).toBe(false);
  });

  it("omits self when the caller is not a squad member", () => {
    const roster = buildSquadRoster(manifest(), "stranger");
    expect(roster.self).toBeUndefined();
    expect(roster.members.every((member) => !member.isSelf)).toBe(true);
  });

  it("tells the model where shared work goes", () => {
    const hostText = formatSquadRoster(buildSquadRoster(manifest(), "member-one"));
    expect(hostText).toContain("shared directory");
    expect(hostText).toContain("member-one (you)");
    expect(hostText).toContain("builder");

    const sandboxed = { ...manifest(), sandbox: { enabled: true } };
    const sandboxText = formatSquadRoster(buildSquadRoster(sandboxed, "member-one"));
    expect(sandboxText).toContain("/squad");
  });
});

describe("sync manifest read", () => {
  it("returns null and warns when the manifest is absent", async () => {
    const root = await tempRoot();
    const warnings: string[] = [];
    const result = readSquadManifestSync(path.join(root, "absent.json"), {
      warn: (message) => warnings.push(message),
    });
    expect(result).toBeNull();
    expect(warnings.join(" ")).toContain("not found");
  });

  it("returns null and warns on invalid JSON instead of throwing", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(manifestPath, '"local-only-marker" unfinished');
    const warnings: string[] = [];
    expect(readSquadManifestSync(manifestPath, { warn: (m) => warnings.push(m) })).toBeNull();
    expect(warnings.join(" ")).toContain("not valid JSON");
    expect(warnings.join(" ")).not.toContain("local-only-marker");
  });

  it("distinguishes an unreadable squad file from malformed JSON", async () => {
    const root = await tempRoot();
    const findings: unknown[] = [];
    expect(readSquadManifestSync(root, { warn: (_, problem) => findings.push(problem) })).toBeNull();
    expect(findings).toEqual([expect.objectContaining({ kind: "unreadable" })]);
  });

  it("returns null and warns on a schema violation", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(manifestPath, JSON.stringify({ schemaVersion: 1, id: "squad-alpha" }));
    const warnings: string[] = [];
    expect(readSquadManifestSync(manifestPath, { warn: (m) => warnings.push(m) })).toBeNull();
    expect(warnings.join(" ")).toContain("invalid");
  });

  it("reads a valid manifest", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        id: "squad-alpha",
        sharedDir: path.join(root, "shared"),
        privateRoot: path.join(root, "private"),
        coordinator: { id: "member-one" },
      }),
    );
    expect(readSquadManifestSync(manifestPath)?.id).toBe("squad-alpha");
  });
});

describe("plugin config", () => {
  it("keeps a configured manifest path", () => {
    expect(resolveClawsquadsPluginConfig({ manifestPath: " /srv/squad.json " })).toEqual({
      manifestPath: "/srv/squad.json",
    });
  });

  it("keeps a configured ledger path", () => {
    expect(resolveClawsquadsPluginConfig({ ledgerPath: " /srv/ledger.sqlite " })).toEqual({
      ledgerPath: "/srv/ledger.sqlite",
    });
  });

  it("ignores empty and non-object input", () => {
    expect(resolveClawsquadsPluginConfig({ manifestPath: "  " })).toEqual({});
    expect(resolveClawsquadsPluginConfig(null)).toEqual({});
    expect(resolveClawsquadsPluginConfig([])).toEqual({});
  });
});
