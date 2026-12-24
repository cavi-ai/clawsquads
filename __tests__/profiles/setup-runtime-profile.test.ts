import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readSquadManifest } from "../../src/manifest/squad-manifest-file.js";
import type { PortableProfileBundle } from "../../src/profiles/profile-bundle.js";
import { buildCli, roots, tempRoot, writeManifest } from "../helpers/cli-fixtures.js";

afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await tempRoot();
  const file = path.join(root, "profile.json");
  const common = { model: "example/custom", skills: ["review"], tools: { allow: ["read"], deny: ["exec"] } };
  const manifest = await writeManifest(root, {
    ephemerals: [{ ...common, id: "checker", purpose: "Check changes", runTimeoutSeconds: 90 }],
    specialists: [{ ...common, id: "builder", role: "builder", domain: "delivery", source: "template", template: "stock:builder" }],
  });
  return { cli: buildCli(), file, manifest };
}

function agentSessionsPin(name: string, fields: { model?: string | null; skills?: string[] | null } = {}) {
  const pin = { version: 1, host: "codex", name, cwd: "/tmp", files: ["AGENTS.md"], ...fields };
  const wire = JSON.stringify(pin, Object.keys(pin).sort());
  return { ...pin, id: createHash("sha256").update(wire).digest("hex") };
}

describe("profile import --reset-skills", () => {
  it.each([
    { tier: "ephemeral", group: "ephemerals", id: "checker", fields: {} },
    { tier: "specialist", group: "specialists", id: "builder", fields: { skills: [] } },
  ] as const)("clears only the selected $tier skills on write", async ({ tier, group, id, fields }) => {
    const { cli, file, manifest } = await fixture();
    const opts = { file, manifest, tier, profileId: id };
    const profiles = [{ version: 1, id, ...fields }, { version: 1, id: "other", skills: ["review"] }];
    await fs.writeFile(file, JSON.stringify({ version: 1, profiles }));
    const before = await readSquadManifest(manifest);
    await cli.run("clawsquads profile import", { ...opts, write: true });
    expect(await readSquadManifest(manifest)).toEqual(before);
    const saved = await fs.readFile(manifest, "utf8");
    await cli.run("clawsquads profile import", { ...opts, resetSkills: true });
    expect(await fs.readFile(manifest, "utf8")).toBe(saved);

    await cli.run("clawsquads profile import", { ...opts, resetSkills: true, write: true });
    const expected = structuredClone(before);
    delete expected[group][0]!.skills;
    expect(await readSquadManifest(manifest)).toEqual(expected);
    await cli.run("clawsquads profile export", { manifest });
    const bundle = JSON.parse(cli.stdout[0]!) as PortableProfileBundle;
    const profile = bundle.profiles.find((p) => p.id === id);
    expect(profile).toBeDefined();
    expect(profile).not.toHaveProperty("skills");

    await cli.run("clawsquads history undo", { manifest });
    expect(await fs.readFile(manifest, "utf8")).toBe(saved);
    await fs.writeFile(file, JSON.stringify(bundle));
    await cli.run("clawsquads profile import", { ...opts, resetSkills: true, write: true });
    expect(await readSquadManifest(manifest)).toEqual(expected);
  });

  it("migrates to a prompt-only brief without changing tool permissions", async () => {
    const { cli, file, manifest } = await fixture();
    const expected = await readSquadManifest(manifest);
    const brief = "Check the summary for missing details.";
    await fs.writeFile(file, JSON.stringify({ version: 1, id: "checker", brief, skills: [] }));
    await cli.run("clawsquads profile import", {
      file, manifest, tier: "ephemeral", resetModel: true, resetSkills: true, write: true,
    });
    const entry = expected.ephemerals[0]!;
    delete entry.model;
    delete entry.skills;
    entry.purpose = brief;
    expect(await readSquadManifest(manifest)).toEqual(expected);
  });

  it.each([
    { id: "checker", skills: ["review"], error: /--reset-skills/ },
    { id: "checker", skills: null, error: /Invalid portable profile/ },
    { id: "checker", skills: "review", error: /Invalid portable profile/ },
    { id: "checker", skills: [""], error: /Invalid portable profile/ },
    { id: "checker", providers: {}, skills: [false], error: /Invalid portable profile/ },
    { id: "missing", error: /--reset-skills/ },
  ])("rejects unsupported or conflicting resets without writing: $id / $skills", async ({ error, ...fields }) => {
    const { cli, file, manifest } = await fixture();
    const saved = await fs.readFile(manifest, "utf8");
    await fs.writeFile(file, JSON.stringify({ version: 1, ...fields }));
    await expect(cli.run("clawsquads profile import", {
      file, manifest, tier: "ephemeral", resetSkills: true, write: true,
    })).rejects.toThrow(error);
    expect(await fs.readFile(manifest, "utf8")).toBe(saved);
  });
});

describe("profile import --reset-model", () => {
  it.each([
    { tier: "ephemeral", group: "ephemerals", id: "checker" },
    { tier: "specialist", group: "specialists", id: "builder" },
  ] as const)("clears only the selected $tier override and supports undo", async ({ tier, group, id }) => {
    const { cli, file, manifest } = await fixture();
    const opts = { file, manifest, tier, profileId: id };
    await fs.writeFile(file, JSON.stringify({ version: 1, profiles: [{ version: 1, id }, { version: 1, id: "other" }] }));
    const before = await readSquadManifest(manifest);
    await cli.run("clawsquads profile import", { ...opts, write: true });
    expect(await readSquadManifest(manifest)).toEqual(before);
    const saved = await fs.readFile(manifest, "utf8");
    await cli.run("clawsquads profile import", { ...opts, resetModel: true });
    expect(await fs.readFile(manifest, "utf8")).toBe(saved);

    await cli.run("clawsquads profile import", { ...opts, resetModel: true, write: true });
    const expected = structuredClone(before);
    delete expected[group][0]!.model;
    expect(await readSquadManifest(manifest)).toEqual(expected);
    await cli.run("clawsquads profile export", { manifest });
    const bundle = JSON.parse(cli.stdout[0]!) as PortableProfileBundle;
    const profile = bundle.profiles.find((p) => p.id === id);
    expect(profile).toBeDefined();
    expect(profile).not.toHaveProperty("model");

    await cli.run("clawsquads history undo", { manifest });
    expect(await fs.readFile(manifest, "utf8")).toBe(saved);
  });

  it.each([
    { id: "checker", model: "example/other", error: /--reset-model/ },
    { id: "checker", model: null, error: /Invalid portable profile/ },
    { id: "checker", model: "", error: /Invalid portable profile/ },
    { id: "missing", error: /--reset-model/ },
  ])("refuses invalid or conflicting resets without writing: $id / $model", async ({ error, ...fields }) => {
    const { cli, file, manifest } = await fixture();
    const saved = await fs.readFile(manifest, "utf8");
    await fs.writeFile(file, JSON.stringify({ version: 1, ...fields }));
    await expect(cli.run("clawsquads profile import", {
      file, manifest, tier: "ephemeral", resetModel: true, write: true,
    })).rejects.toThrow(error);
    expect(await fs.readFile(manifest, "utf8")).toBe(saved);
  });

  it.each([null, "", "example/other"])("rejects an Agent Sessions pin supplying model %j", async (model) => {
    const { cli, file, manifest } = await fixture();
    const before = await readSquadManifest(manifest);
    await fs.writeFile(file, JSON.stringify(agentSessionsPin("Checker", { model })));
    const opts = { file, manifest, tier: "ephemeral", write: true };
    await cli.run("clawsquads profile import", opts);
    expect(await readSquadManifest(manifest)).toEqual(before);
    const saved = await fs.readFile(manifest, "utf8");
    await expect(cli.run("clawsquads profile import", { ...opts, resetModel: true })).rejects.toThrow(/--reset-model/);
    expect(await fs.readFile(manifest, "utf8")).toBe(saved);
  });

  it("checks resets only on the selected Agent Sessions bundle profile", async () => {
    const { cli, file, manifest } = await fixture();
    const saved = await fs.readFile(manifest, "utf8");
    await fs.writeFile(file, JSON.stringify({
      version: 1,
      format: "agent-sessions",
      profiles: [agentSessionsPin("Checker", { model: null, skills: null }), agentSessionsPin("Builder", { skills: [] })],
    }));
    const opts = { file, manifest, write: true };
    await expect(cli.run("clawsquads profile import", {
      ...opts, profileId: "checker", tier: "ephemeral", resetModel: true,
    })).rejects.toThrow(/--reset-model/);
    await expect(cli.run("clawsquads profile import", {
      ...opts, profileId: "checker", tier: "ephemeral", resetSkills: true,
    })).rejects.toThrow(/--reset-skills/);
    expect(await fs.readFile(manifest, "utf8")).toBe(saved);

    const expected = await readSquadManifest(manifest);
    delete expected.specialists[0]!.model;
    delete expected.specialists[0]!.skills;
    await cli.run("clawsquads profile import", {
      ...opts, profileId: "builder", tier: "specialist", resetModel: true, resetSkills: true,
    });
    expect(await readSquadManifest(manifest)).toEqual(expected);
  });
});
