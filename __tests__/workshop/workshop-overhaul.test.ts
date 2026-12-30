import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { workshopMarkup } from "../../src/control-ui/data/views/workshop-view.js";
import { deriveHostMember } from "../../src/host/member/host-member-derive.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { createSquad } from "../../src/squad/lifecycle/create-squad.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { formForHostAgent, inferHostRole } from "../../src/tab-rules/edit-model.js";
import { loadPreset } from "../../src/templates/presets.js";
import { bindRoleSlots, openRoleSlots, recommendWorkflowPatterns, skillForSlot } from "../../src/workflow/workflow-patterns.js";
import { gatherSquadInput, gatherSuggestInput, gatherWorkshopAuditInput } from "../../src/workshop/suggest-inputs.js";
import { squad } from "../helpers/workshop-squad.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

describe("Workshop & Workflow regression guards", () => {
  it("filters out non-workspace (plugin/managed/extra) skills in gatherSuggestInput and gatherSquadInput", async () => {
    const manifest = squad({ specialists: [{ id: "nova", role: "member", domain: "media" }] });
    const run = async (args: string[]) => {
      if (args[0] === "skills") {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            skills: [
              { name: "build-a-team", eligible: true, bundled: false, source: "openclaw-extra" },
              { name: "squad-library", eligible: true, bundled: false, source: "openclaw-extra" },
              { name: "mlx-scout", eligible: true, bundled: false, source: "openclaw-managed" },
              { name: "adversarial-plan-review", eligible: true, bundled: false, source: "openclaw-managed" },
              { name: "video-editing", eligible: true, bundled: false, source: "openclaw-workspace" },
            ],
          }),
        };
      }
      if (args[0] === "workboard") return { code: 0, stderr: "", stdout: JSON.stringify({ cards: [] }) };
      if (args[0] === "agents") {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify(Array.from({ length: 16 }, (_, i) => ({ id: `agent-${String(i).padStart(2, "0")}` }))),
        };
      }
      return { code: 1, stderr: `unexpected ${args.join(" ")}`, stdout: "" };
    };
    const gathered = await gatherSuggestInput({ run }, manifest);
    expect(gathered.skills?.nova).toEqual(["video-editing"]);

    const squadInput = await gatherSquadInput({ run }, manifest, gathered.skills ?? {}, Date.now());
    // All 16 non-taken host agents are read (no alphabetical 12-agent cap), with only workspace skills kept.
    expect(squadInput.hostAgents).toHaveLength(16);
    expect(squadInput.hostAgents?.[15]?.id).toBe("agent-15");
    expect(squadInput.hostAgents?.[15]?.skills).toEqual(["video-editing"]);
    expect(squadInput.notes.some((n) => n.includes("first 12"))).toBe(false);

    let listAgentsCalls = 0;
    const auditInput = await gatherWorkshopAuditInput(
      { run, listAgents: async () => { listAgentsCalls += 1; return []; } },
      manifest,
      gathered.skills ?? {},
    );
    expect(listAgentsCalls).toBe(0);
    expect(auditInput).toEqual({ grades: [], notes: [] });
  });

  it("denies plugin meta-skills from SKILL_MATCHERS and never double-binds one member across slots", () => {
    expect(skillForSlot("builder", ["build-a-team", "design-a-workflow", "clawsquads-member", "journal-run"])).toBeUndefined();
    expect(skillForSlot("librarian", ["squad-library", "clawsquads-member", "journal-run"])).toBeUndefined();
    expect(skillForSlot("reviewer", ["clawsquads-member", "journal-run"])).toBeUndefined();
    expect(skillForSlot("researcher", ["clawsquads-member", "journal-run"])).toBeUndefined();

    const pacSquad = squad({
      coordinator: { id: "atlas", role: "coordinator" },
      specialists: [{ id: "nova", role: "member", domain: "media" }],
    });
    const slots = bindRoleSlots(pacSquad, { nova: ["knowledge-archive", "deep-research"] });
    const bound = [...slots.entries()].filter(([slot]) => slot !== "coordinator").map(([, b]) => b.member);
    // nova may fill at most one skill-inferred slot, never both librarian and researcher.
    expect(bound.filter((id) => id === "nova")).toHaveLength(1);
  });

  it("allows coordinator and ephemerals to fill role slots", () => {
    const manifest = squad({
      coordinator: { id: "sage", role: "lead librarian" },
      specialists: [{ id: "brick", role: "builder", domain: "delivery" }],
      ephemerals: [{ id: "trend-scout", purpose: "Research current references and trends", skills: ["web-scout"] }],
    });
    const slots = bindRoleSlots(manifest);
    expect(slots.get("librarian")?.member).toBe("sage");
    expect(slots.get("researcher")).toMatchObject({ member: "sage", ephemeral: "trend-scout" });

    const lane = squad({ ephemerals: [{ id: "archivist", owner: "atlas", role: "librarian", domain: "library", purpose: "Ingest one clip" }] });
    const recommendation = recommendWorkflowPatterns(lane).find((item) => item.patternId === "clip-ingest-synthesize");
    expect(recommendation?.workflow.steps).toEqual(expect.arrayContaining([expect.objectContaining({ runner: "atlas", ephemeral: "archivist" })]));
  });

  it("never suggests engineering dev workflows to marketing squads and removes hardcoded (Sage)", async () => {
    const preset = await loadPreset("marketing-growth");
    expect(preset.category).toBe("marketing");
    expect(preset.domains).toContain("marketing");
    expect(preset.coordinator.identity?.name).not.toBe("Lead");
    expect(preset.specialists?.every((s) => s.identity?.name && s.identity.name.toLowerCase() !== s.id)).toBe(true);

    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "growth",
      name: "Marketing Growth",
      sharedDir: "/srv/growth/shared",
      privateRoot: "/srv/growth/private",
      coordinator: { id: "lead", role: "marketing lead" },
      specialists: [
        { id: "strategist", role: "campaign strategist", domain: "strategy" },
        { id: "copywriter", role: "campaign copywriter", domain: "copy" },
        { id: "analyst", role: "growth analyst", domain: "analytics" },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const recs = recommendWorkflowPatterns(parsed.manifest);
    expect(recs.map((r) => r.patternId)).not.toContain("bug-triage-bisect-fix");
    expect(recs.map((r) => r.patternId)).not.toContain("plan-build-review");
    expect(openRoleSlots(parsed.manifest)).toEqual([]);

    const libRec = recommendWorkflowPatterns(
      squad({ specialists: [{ id: "holly", role: "librarian", domain: "library" }] }),
    ).find((r) => r.patternId === "clip-ingest-synthesize");
    expect(libRec).toBeDefined();
    expect(libRec!.why).not.toContain("(Sage)");
  });

  it("renders structured step cards in Workshop markup with raw diff inside a collapsed <details>", () => {
    const html = workshopMarkup(
      [
        {
          id: "skill-slot:test",
          source: "suggestion",
          kind: "skill-slot",
          title: "Test workflow",
          why: ["Reason"],
          evidence: ["skill code-review (quill)"],
          workflowId: "test-wf",
          replaces: false,
          errors: [],
          workflow: {
            id: "test-wf",
            steps: [
              { id: "s1", title: "Draft copy", runner: "quill", notes: "Keep it crisp" },
              { id: "s2", title: "Approve release", runner: "atlas", needs: ["s1"], approval: { prompt: "Ship it?" } },
            ],
          },
          diff: ["--- no workflow", "+++ workflow test-wf", "+  \"id\": \"test-wf\""],
          digest: "abc123",
        },
      ],
      [],
      "propose",
    );
    expect(html).toContain('class="ws-steps"');
    expect(html).toContain("+ Add step");
    expect(html).toContain("@quill");
    expect(html).toContain("Approval gate");
    expect(html).toContain('<details class="ws-raw-diff"><summary>Raw diff</summary>');
  });
});

describe("Host role inference & hybrid Squad Creation", () => {
  it("infers meaningful role from explicit ?role=, identityName, or workspace instead of blind member", () => {
    expect(inferHostRole({ id: "nova", workspace: "/ws/media" }, "librarian")).toBe("librarian");
    expect(inferHostRole({ id: "scout", workspace: "/ws/research" })).toBe("researcher");
    expect(deriveHostMember({ id: "hawk", workspace: "/ws/qa-review" }, { coordinator: false, takenDomains: new Set() })).toMatchObject({
      role: "reviewer",
    });
    const form = formForHostAgent(
      { agents: { ok: true, data: [{ id: "nova", workspace: "/ws/misc" }] } },
      new Set(),
      "nova",
      "researcher",
    );
    expect(form.fields.role).toBe("researcher");
  });

  it("supports hybrid preset + hostOverrides creation without dropping memberNames or namingTheme and auto-picks verified local model", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-hybrid-")));
    roots.push(root);
    const registry = createSquadRegistry({ squadsDir: path.join(root, "squads") });
    const run = async (args: string[]) => {
      if (args[0] === "agents") {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify([{ id: "atlas", workspace: "/ws/media", model: "ollama/qwen3:8b" }]),
        };
      }
      if (args[0] === "models") {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            models: [
              { key: "ollama/qwen3:8b", available: true, local: true },
              { key: "openai/gpt-5", available: true, local: false },
            ],
          }),
        };
      }
      return { code: 0, stderr: "", stdout: "{}" };
    };
    const created = await createSquad(
      { registry, run, hostConfig: { agents: { entries: { atlas: { workspace: "/ws/media", model: "ollama/qwen3:8b" } } } } },
      {
        id: "mkt-hybrid",
        name: "Growth Team",
        preset: "marketing-growth",
        hostOverrides: { lead: "atlas" },
        memberNames: { strategist: "Kira" },
        namingTheme: "studio",
        modelRouting: "prefer-local",
        backend: "off",
      },
    );
    expect(created.ok ? [] : created.errors).toEqual([]);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.manifest.coordinator).toMatchObject({ id: "atlas", source: "host" });
    expect(created.manifest.ui?.namingTheme).toBe("studio");
    expect(created.manifest.specialists.find((s) => s.id === "mkt-hybrid-strategist")?.identity?.name).toBe("Kira");
    expect(created.manifest.specialists.find((s) => s.id === "mkt-hybrid-strategist")?.model).toBe("ollama/qwen3:8b");
  });

  it("rewrites specialist delegates when hostOverrides replaces a delegated specialist id", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-hybrid-del-")));
    roots.push(root);
    const registry = createSquadRegistry({ squadsDir: path.join(root, "squads") });
    const run = async (args: string[]) => {
      if (args[0] === "agents") {
        return { code: 0, stderr: "", stdout: JSON.stringify([{ id: "my-mixer", workspace: "/ws/mixer" }]) };
      }
      return { code: 0, stderr: "", stdout: "{}" };
    };
    const created = await createSquad(
      { registry, run, hostConfig: { agents: { entries: { "my-mixer": { workspace: "/ws/mixer" } } }, plugins: { entries: { openshell: { enabled: true } } } } },
      { id: "ms-hybrid", preset: "media-studio", hostOverrides: { mixer: "my-mixer" } },
    );
    expect(created.ok ? [] : created.errors).toEqual([]);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.manifest.specialists.some((s) => s.delegates?.includes("my-mixer"))).toBe(true);
    expect(created.manifest.specialists.some((s) => s.delegates?.includes("ms-hybrid-mixer"))).toBe(false);
  });
});
