import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { formatStepCardNotes } from "../../src/squad/squad-workflow.js";
import { DEFAULT_PRESET, instantiatePreset, listPresetNames, loadPreset } from "../../src/templates/presets.js";
import { transferNames } from "../../src/workflow/artifacts.js";

const TEMPLATES_DIR = path.resolve(__dirname, "..", "..", "templates");
const ROLES = ["coordinator", "builder", "reviewer", "researcher", "librarian"] as const;

function readPackage(role: string) {
  const dir = path.join(TEMPLATES_DIR, role);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as {
    name: string;
    openclaw: { template: string };
  };
  const claw = fs.readFileSync(path.join(dir, pkg.openclaw.template), "utf8");
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(claw);
  if (!match) throw new Error(`${role}: CLAW.md has no frontmatter`);
  const manifest = JSON.parse(match[1]!) as {
    agent: {
      id: string;
      identity: { avatar: string; theme?: unknown };
      model?: unknown;
      tools?: unknown;
    };
    workspace: { files: { source: string; path: string }[] };
  };
  return { dir, pkg, manifest, body: match[2]! };
}

describe("stock template instructions", () => {
  const install = { squadId: "demo", sharedDir: "/srv/demo/shared", privateRoot: "/srv/demo/private" };

  it("gives the default plan one producer and supplies every dependent specialist", async () => {
    const parsed = parseSquadManifest(instantiatePreset(await loadPreset(DEFAULT_PRESET), install));
    if (!parsed.ok) throw new Error(parsed.errors.join(", "));
    const { coordinator, workflows } = parsed.manifest;
    const steps = workflows![0]!.steps;
    const plan = steps.find(step => step.id === "plan")!;
    expect(plan.runner).toBe(coordinator.id);
    expect(coordinator.template).toBe("stock:coordinator");
    const role = readPackage("coordinator").body;
    expect(role).not.toMatch(/do not write files|never write files/i);
    expect(role).toMatch(/write .{0,40}plan/i);
    expect(plan.notes).toMatch(/do not create .{0,25}cards/i);
    expect(plan.outputs).toEqual([path.join(install.sharedDir, "starter/plan.md")]);
    const consumers = steps.filter(step => step.inputs?.includes(plan.outputs![0]!));
    expect(consumers.map(step => step.id)).toEqual(["research", "build", "review"]);
    expect(consumers.map(step => step.runner).sort()).toEqual(parsed.manifest.specialists.map(member => member.id).sort());
  });

  it("keeps every shipped role usable when there is no native Workboard claim", () => {
    for (const role of ROLES) {
      const { body } = readPackage(role);
      expect(body, role).not.toMatch(/\bworkboard_\w+/);
      expect(body, role).toMatch(/handoff/i);
    }
  });

  it("resolves every stock handoff to a single direct producer on the internal board", async () => {
    for (const name of await listPresetNames()) {
      const parsed = parseSquadManifest(instantiatePreset(await loadPreset(name), { ...install, backend: "openshell" }));
      if (!parsed.ok) throw new Error(name + " " + parsed.errors.join(", "));
      const { manifest } = parsed;
      const members = [manifest.coordinator, ...manifest.specialists];
      for (const workflow of manifest.workflows ?? []) {
        for (const step of workflow.steps) {
          const label = [name, workflow.id, step.id, step.runner].join(" / ");
          const owner = members.find(member => member.id === step.runner);
          expect(owner, label).toBeDefined();
          if (step.ephemeral) {
            const profile = manifest.ephemerals.find(entry => entry.id === step.ephemeral);
            expect(profile, label).toBeDefined();
            if (profile?.owner) expect(profile.owner, label).toBe(step.runner);
          }
          const card = formatStepCardNotes(step, manifest, "internal") ?? "";
          expect(card, label).not.toMatch(/\bworkboard_(?:complete|block|heartbeat)\b/);
          for (const input of transferNames(manifest, step.inputs)) {
            const providers = workflow.steps.filter(parent =>
              step.needs?.includes(parent.id) && transferNames(manifest, parent.outputs).includes(input));
            expect(providers, label + " / " + input).toHaveLength(1);
            expect(card, label).toContain(input);
          }
        }
      }
    }
  });

  it("has the coordinator split work with the squad's own assign tool and read it back from the squad board", () => {
    const { body } = readPackage("coordinator");
    expect(body).toContain("create each piece with squad_assign");
    expect(body).toContain("lists each piece's card id and member");
    expect(body).toContain("read the pieces with squad_board");
    expect(body).not.toMatch(/workboard_decompose|workboard_list|Dispatch each child/);
  });

  it.each(ROLES)("names no teammate by a role the squad may not have (%s)", (role) => {
    const others = ["builder", "reviewer", "researcher"].filter((other) => other !== role);
    expect(readPackage(role).body).not.toMatch(new RegExp(`\\bthe (${others.join("|")})\\b`));
  });
});

describe.each(ROLES)("stock template %s", (role) => {
  it("is a package named clawsquads-<role> with a parseable CLAW.md", () => {
    const { pkg, manifest, body } = readPackage(role);
    expect(pkg.name).toBe(`clawsquads-${role}`);
    expect(manifest.agent.id).toBe(role);
    expect(body.split("\n").filter((line) => line.trim()).length).toBeGreaterThanOrEqual(20);
  });

  it("ships its avatar file under 20 KB", () => {
    const { dir, manifest } = readPackage(role);
    const entry = manifest.workspace.files.find((file) => file.path === manifest.agent.identity.avatar);
    expect(entry).toBeDefined();
    const stat = fs.statSync(path.join(dir, entry!.source));
    expect(stat.isFile()).toBe(true);
    expect(stat.size).toBeLessThan(20 * 1024);
  });

  it("omits restrictive tools, model, and arcade theme so provisioned agents inherit native OpenClaw tools", () => {
    const { manifest } = readPackage(role);
    expect("tools" in manifest.agent).toBe(false);
    expect("model" in manifest.agent).toBe(false);
    expect("theme" in manifest.agent.identity).toBe(false);
  });
});
