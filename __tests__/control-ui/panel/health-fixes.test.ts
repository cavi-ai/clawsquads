import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";

import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { runSquadDoctor } from "../../../src/squad/health/squad-doctor.js";
import { loadTab } from "../../helpers/tab-script.js";

function makeManifest(overrides: Record<string, unknown> = {}): SquadManifest {
  const res = parseSquadManifest({
    schemaVersion: 1,
    id: "career-ops",
    name: "Career Ops",
    sharedDir: "/tmp/career-ops/shared",
    privateRoot: "/tmp/career-ops/private",
    coordinator: { id: "margaret", role: "coordinator" },
    specialists: [],
    ephemerals: [
      {
        id: "headhunter",
        role: "sourcer",
        purpose: "Follow ./skills/headhunter/SKILL.md and skills/shared/triage.skill when sourcing.",
        model: "google/gemini-4-hydrogen",
        skills: ["skills/shared/triage.skill"],
      },
      {
        id: "martin",
        role: "writer",
        purpose: "Follow skills/martin/SKILL.md when drafting notes.",
        model: "google/gemini-4-hydrogen",
        runTimeoutSeconds: 600,
      },
      {
        id: "marco",
        role: "reviewer",
        purpose: "Check output quality.",
        model: "google/gemini-4-hydrogen",
        tools: { allow: ["read"] },
        runTimeoutSeconds: 180,
      },
    ],
    workflows: [
      {
        id: "pipeline",
        name: "Pipeline",
        steps: [
          { id: "source", title: "Source", runner: "margaret", ephemeral: "headhunter" },
          { id: "draft", title: "Draft", runner: "margaret", ephemeral: "martin", needs: ["source"] },
        ],
      },
    ],
    ...overrides,
  });
  if (!res.ok) throw new Error(res.errors.join("; "));
  return res.manifest;
}

type HealthTab = ReturnType<typeof loadTab> & {
  extractUnboundProseSkills: (eph: Record<string, unknown>) => string[];
  buildHealthFixManifest: (
    manifest: SquadManifest,
    fixKind: string,
    targetId: string,
  ) => { manifest?: SquadManifest; summary?: string; changed?: number; error?: string };
  groupDoctorFindings: (findings: unknown[], manifest: SquadManifest) => Array<{
    code: string;
    severity: string;
    title: string;
    items: Array<{ target: { kind: string; id: string; label: string } | null; unboundSkills: string[]; message: string }>;
  }>;
  renderStaffingHealthView: () => string;
  renderTeamCheck: () => string;
};

function loadHealthTab(manifest: SquadManifest, doctor?: unknown[]): HealthTab {
  const findings = doctor ?? runSquadDoctor(manifest).findings;
  return loadTab({
    SNAPSHOT: {
      nonce: "n1",
      configured: true,
      squad: { id: manifest.id, name: manifest.name },
      manifest,
      members: [{ id: manifest.coordinator.id, tier: "coordinator", identity: { name: "Margaret" } }],
      ephemerals: manifest.ephemerals.map((e) => ({ id: e.id })),
      doctor: findings,
    },
    state: {
      reconcileBusy: false,
      reconcileResult: null,
      healthFixBusy: false,
      live: { idleMembers: [] },
    },
  }) as unknown as HealthTab;
}

describe("Staffing & Health quick fixes", () => {
  it("extracts unbound prose skill refs without duplicating bound skills", () => {
    const manifest = makeManifest();
    const tab = loadHealthTab(manifest);
    expect(tab.extractUnboundProseSkills(manifest.ephemerals[0]!)).toEqual(["skills/headhunter/SKILL.md"]);
    expect(tab.extractUnboundProseSkills(manifest.ephemerals[1]!)).toEqual(["skills/martin/SKILL.md"]);
    expect(tab.extractUnboundProseSkills(manifest.ephemerals[2]!)).toEqual([]);
  });

  it("clears ephemeral-missing-timeout findings via single and batch set-timeout fixes without mutating input", () => {
    const manifest = makeManifest();
    const before = runSquadDoctor(manifest).findings.filter((f) => f.code === "ephemeral-missing-timeout");
    expect(before.map((f) => f.path)).toEqual(["ephemerals.0.runTimeoutSeconds"]);

    const tab = loadHealthTab(manifest);
    const single = tab.buildHealthFixManifest(manifest, "set-timeout", "headhunter");
    expect(single.error).toBeUndefined();
    expect(single.changed).toBe(1);
    expect(manifest.ephemerals[0]!.runTimeoutSeconds).toBeUndefined();
    expect(single.manifest!.ephemerals[0]!.runTimeoutSeconds).toBe(300);
    expect(single.manifest!.ephemerals[1]!.runTimeoutSeconds).toBe(600);
    expect(runSquadDoctor(single.manifest!).findings.filter((f) => f.code === "ephemeral-missing-timeout")).toEqual([]);

    const multi = makeManifest({
      ephemerals: [
        { id: "a", role: "x", purpose: "p", model: "google/gemini-4-hydrogen" },
        { id: "b", role: "y", purpose: "p", model: "google/gemini-4-hydrogen" },
        { id: "c", role: "z", purpose: "p", model: "google/gemini-4-hydrogen", runTimeoutSeconds: 45 },
      ],
    });
    const multiTab = loadHealthTab(multi);
    const batch = multiTab.buildHealthFixManifest(multi, "set-timeout", "*");
    expect(batch.changed).toBe(2);
    expect(batch.manifest!.ephemerals[2]!.runTimeoutSeconds).toBe(45);
    expect(runSquadDoctor(batch.manifest!).findings.filter((f) => f.code === "ephemeral-missing-timeout")).toEqual([]);
  });

  it("clears ephemeral-prose-skill-unbound findings via single and batch bind-skills fixes", () => {
    const manifest = makeManifest();
    const before = runSquadDoctor(manifest).findings.filter((f) => f.code === "ephemeral-prose-skill-unbound");
    expect(before).toHaveLength(2);

    const tab = loadHealthTab(manifest);
    const single = tab.buildHealthFixManifest(manifest, "bind-skills", "headhunter");
    expect(single.changed).toBe(1);
    expect(single.manifest!.ephemerals[0]!.skills).toEqual(["skills/shared/triage.skill", "skills/headhunter/SKILL.md"]);
    const afterSingle = runSquadDoctor(single.manifest!).findings.filter((f) => f.code === "ephemeral-prose-skill-unbound");
    expect(afterSingle.map((f) => f.path)).toEqual(["ephemerals.1.skills"]);

    const batch = tab.buildHealthFixManifest(manifest, "bind-skills", "*");
    expect(batch.changed).toBe(2);
    expect(runSquadDoctor(batch.manifest!).findings.filter((f) => f.code === "ephemeral-prose-skill-unbound")).toEqual([]);
  });

  it("clears ephemeral-unreferenced-workflow when removing an unused ephemeral", () => {
    const manifest = makeManifest();
    const before = runSquadDoctor(manifest).findings.filter((f) => f.code === "ephemeral-unreferenced-workflow");
    expect(before).toHaveLength(1);

    const tab = loadHealthTab(manifest);
    const removed = tab.buildHealthFixManifest(manifest, "remove-ephemeral", "marco");
    expect(removed.changed).toBe(1);
    expect(removed.manifest!.ephemerals.map((e) => e.id)).toEqual(["headhunter", "martin"]);
    expect(runSquadDoctor(removed.manifest!).findings.filter((f) => f.code === "ephemeral-unreferenced-workflow")).toEqual([]);
  });

  it("groups real doctor findings into actionable cards without raw warn-code prefixes", () => {
    const manifest = makeManifest();
    const tab = loadHealthTab(manifest);
    const html = tab.renderStaffingHealthView();
    const { document } = parseHTML(html);

    expect(html).not.toMatch(/warn ephemeral-missing-tools ephemerals\.0\.tools:/);
    expect(document.querySelectorAll(".health-group[data-health-code='ephemeral-missing-tools']")).toHaveLength(1);
    expect(document.querySelectorAll(".health-group[data-health-code='ephemeral-missing-timeout']")).toHaveLength(1);
    expect(document.querySelectorAll(".health-group[data-health-code='ephemeral-prose-skill-unbound']")).toHaveLength(1);
    expect(document.querySelectorAll(".health-group[data-health-code='ephemeral-unreferenced-workflow']")).toHaveLength(1);

    expect(document.querySelector('[data-health-fix="set-timeout:*"]')?.textContent).toBe("Set 300s on all (1)");
    expect(document.querySelector('[data-health-fix="set-timeout:headhunter"]')?.textContent).toBe("Set 300s");
    expect(document.querySelector('[data-health-fix="bind-skills:*"]')?.textContent).toBe("Bind all skills (2)");
    expect(document.querySelector('[data-health-fix="bind-skills:headhunter"]')?.textContent).toBe("Bind skills");
    expect(document.querySelector('[data-health-remove-eph="marco"]')?.textContent).toBe("Remove");
    expect(document.querySelector('[data-view="workflows"]')?.textContent).toBe("Open Workflows");
    expect(document.querySelector('[data-goto="/add=mcp"]')?.textContent).toBe("Profile MCP tools");
    expect(document.querySelector('[data-health-suggest-models="1"]')?.textContent).toBe("Suggest models");

    const teamCheckHtml = tab.renderTeamCheck();
    expect(teamCheckHtml).toContain('data-open-staffing="1"');
    expect(teamCheckHtml).toContain("Open Staffing &amp; Health");
  });
});
