import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PRESET,
  instantiatePreset,
  listPresetNames,
  listPresetSummaries,
  loadPreset,
  resolvePresetsDir,
  UnknownPresetError,
} from "../../src/templates/presets.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { generateSquadOpenShellPolicies } from "../../src/host/openshell/openshell-policy.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { listStockTemplates } from "../../src/templates/stock-templates.js";
import { computeWaves, formatStepCardNotes } from "../../src/squad/squad-workflow.js";
import { referenceArtifacts, transferNames } from "../../src/workflow/artifacts.js";
import { renderSquadPipeline, validateSquadPipeline } from "../../src/workflow/lobster/lobster-pipeline.js";

const INSTALL = {
  squadId: "squad-alpha",
  sharedDir: "/srv/squads/alpha/shared",
  privateRoot: "/srv/squads/alpha/private",
};

describe("bundled presets", () => {
  it("lists the shipped presets", async () => {
    expect(await listPresetNames()).toEqual(["engineering-studio", "guarded-crew", "knowledge-lab", "librarian", "marketing-growth", "media-production", "media-studio", "starter-squad"]);
  });

  it("ships Starter Squad as the default preset", async () => {
    expect(DEFAULT_PRESET).toBe("starter-squad");
    expect(await listPresetNames()).toContain(DEFAULT_PRESET);
  });

  it("every preset instantiates to a manifest the parser accepts", async () => {
    const names = await listPresetNames();
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const result = parseSquadManifest(instantiatePreset(await loadPreset(name), INSTALL));
      if (!result.ok) {
        throw new Error(`preset ${name} is invalid: ${result.errors.join("; ")}`);
      }
      expect(result.ok).toBe(true);
    }
  });

  it("rejects an unknown preset and names the available ones", async () => {
    const error = await loadPreset("research-pod").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UnknownPresetError);
    expect((error as Error).message).toContain("media-production");
    expect((error as UnknownPresetError).available).not.toContain("research-pod");
  });
});

describe("preset resolution", () => {
  let tmp = "";
  afterEach(async () => {
    if (tmp) {
      await fs.rm(tmp, { recursive: true, force: true });
      tmp = "";
    }
  });

  it("walks past a nested package.json with no presets dir to the plugin root", async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "cs-presets-"));
    // The plugin root: a package.json with presets/ beside it.
    await fs.writeFile(path.join(tmp, "package.json"), "{}");
    await fs.mkdir(path.join(tmp, "presets"));
    await fs.writeFile(path.join(tmp, "presets", "media-production.json"), "{}");
    // A nested dependency carries its own package.json but no presets/. The walk-up must not
    // stop here — it would resolve presets to a directory that does not exist.
    const decoy = path.join(tmp, "node_modules", "some-dep");
    await fs.mkdir(decoy, { recursive: true });
    await fs.writeFile(path.join(decoy, "package.json"), "{}");

    expect(resolvePresetsDir(decoy)).toBe(path.join(tmp, "presets"));
  });
});

describe("instantiate preset", () => {
  it("overlays the install id and resolves the directories to absolute paths", async () => {
    const manifest = instantiatePreset(await loadPreset("media-production"), {
      squadId: "squad-x",
      sharedDir: "relative/shared",
      privateRoot: "relative/private",
    }) as Record<string, unknown>;
    expect(manifest.id).toBe("squad-x");
    expect(manifest.sharedDir).toBe(path.resolve("relative/shared"));
    expect(manifest.privateRoot).toBe(path.resolve("relative/private"));
    expect(manifest.sharedMount).toBe("/squad");
  });

  it("media-production delivers the verified packet directly from its five lanes", async () => {
    const result = parseSquadManifest(instantiatePreset(await loadPreset("media-production"), INSTALL));
    if (!result.ok) throw new Error(result.errors.join("; "));
    const { manifest } = result;
    expect(manifest.coordinator).toMatchObject({ id: "squad-alpha-lead", role: "media lead" });
    expect(manifest.coordinator.tools).toBeUndefined();
    expect(manifest.specialists).toEqual([]);
    expect(manifest.ephemerals.map((ephemeral) => ephemeral.id)).toEqual([
      "squad-alpha-music",
      "squad-alpha-voice",
      "squad-alpha-visuals",
      "squad-alpha-captions",
      "squad-alpha-release",
    ]);
    expect(manifest.sandbox).toEqual({ enabled: false });
    expect(manifest.workflows?.map((wf) => wf.id)).toEqual(["short-form-production", "music-video-production"]);
    const mvSteps = manifest.workflows![1]!.steps;
    expect(mvSteps.map((step) => step.id)).toEqual([
      "concept-brief",
      "song-production",
      "vocals-and-voice",
      "visual-scenes",
      "hooks-and-captions",
      "edit-and-master",
      "release-packet",
    ]);
    expect(validateSquadPipeline(manifest, manifest.workflows![1]!).ok).toBe(true);
    expect(referenceArtifacts(manifest, mvSteps.find((step) => step.id === "edit-and-master")?.inputs)).toEqual([
      "song/stems", "vocals/stems", "visuals/scenes",
    ]);
    expect(referenceArtifacts(manifest, mvSteps.at(-1)?.inputs)).toEqual(["master/final.mp4"]);
    const steps = manifest.workflows![0]!.steps;
    expect(steps.map((step) => step.id)).toEqual(["brief", "music", "visuals", "captions", "edit-and-master", "release-packet"]);
    const edit = steps.find((step) => step.id === "edit-and-master");
    expect(edit?.needs).toEqual(["brief", "music", "visuals", "captions"]);
    expect(referenceArtifacts(manifest, edit?.inputs)).toEqual(["music/audio", "visuals/assets"]);
    const shortFormPacket = steps.find((step) => step.id === "release-packet");
    expect(shortFormPacket?.needs).toEqual(["edit-and-master"]);
    expect(shortFormPacket?.inputs).toEqual(edit?.outputs);
    expect(referenceArtifacts(manifest, shortFormPacket?.inputs)).toEqual(["master/final.mp4"]);
    expect(referenceArtifacts(manifest, steps.find((step) => step.id === "music")?.outputs)).toEqual(["music/audio"]);
    expect(referenceArtifacts(manifest, steps.find((step) => step.id === "visuals")?.outputs)).toEqual(["visuals/assets"]);
    expect(Object.fromEntries(steps.filter((step) => step.ephemeral).map((step) => [step.id, step.ephemeral]))).toEqual({
      music: "squad-alpha-music",
      visuals: "squad-alpha-visuals",
      captions: "squad-alpha-captions",
      "release-packet": "squad-alpha-release",
    });
    expect(steps.at(-1)?.outputs).toEqual(["release-packet.md"]);
  });

  it("a host lead takes the media-production coordinator role and every workflow step", async () => {
    const raw = instantiatePreset(await loadPreset("media-production"), { ...INSTALL, coordinator: "vale" });
    expect((raw as Record<string, unknown>).coordinator).toEqual({ id: "vale", source: "host", role: "media lead" });
    const result = parseSquadManifest(raw);
    if (!result.ok) throw new Error(result.errors.join("; "));
    const steps = result.manifest.workflows![0]!.steps;
    expect(steps.map((step) => step.runner)).toEqual(["vale", "vale", "vale", "vale", "vale", "vale"]);
    expect(result.manifest.ephemerals.map((ephemeral) => ephemeral.id)).toEqual([
      "squad-alpha-music",
      "squad-alpha-voice",
      "squad-alpha-visuals",
      "squad-alpha-captions",
      "squad-alpha-release",
    ]);
    expect(steps.flatMap((step) => step.ephemeral ?? [])).toEqual([
      "squad-alpha-music",
      "squad-alpha-visuals",
      "squad-alpha-captions",
      "squad-alpha-release",
    ]);
  });

  it("a host lead runs only the coordinator's step in knowledge-lab", async () => {
    const raw = instantiatePreset(await loadPreset("knowledge-lab"), { ...INSTALL, coordinator: "vale" });
    expect((raw as Record<string, unknown>).coordinator).toEqual({ id: "vale", source: "host", role: "research director" });
    const result = parseSquadManifest(raw);
    if (!result.ok) throw new Error(result.errors.join("; "));
    const steps = result.manifest.workflows![0]!.steps;
    expect(steps.map((step) => [step.id, step.runner])).toEqual([
      ["catalog", "squad-alpha-librarian"],
      ["verify", "squad-alpha-analyst"],
      ["draft-brief", "squad-alpha-synthesizer"],
      ["publish-brief", "vale"],
    ]);
    expect(result.manifest.ephemerals.map((ephemeral) => ephemeral.id)).toEqual(["squad-alpha-clip-triage", "squad-alpha-fact-checker"]);
    expect(steps.flatMap((step) => step.ephemeral ?? [])).toEqual(["squad-alpha-clip-triage", "squad-alpha-fact-checker"]);
  });

  it("guarded-crew gives each member its own OpenShell policy and shares artifacts through the release handoff", async () => {
    const result = parseSquadManifest(instantiatePreset(await loadPreset("guarded-crew"), { ...INSTALL, backend: "openshell" }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.sandbox).toMatchObject({ enabled: true, backend: "openshell" });
      const policies = generateSquadOpenShellPolicies(result.manifest);
      expect(Object.fromEntries(policies.map((policy) => [policy.memberId, policy.presets]))).toEqual({
        "squad-alpha-planner": [],
        "squad-alpha-researcher": ["github"],
        "squad-alpha-builder": ["npm"],
        "squad-alpha-reviewer": [],
      });
      expect(Object.fromEntries(policies.map((policy) => [policy.memberId, policy.networkMode]))).toEqual({
        "squad-alpha-planner": "none",
        "squad-alpha-researcher": "restricted",
        "squad-alpha-builder": "restricted",
        "squad-alpha-reviewer": "none",
      });
      const yamlOf = (memberId: string) => policies.find((policy) => policy.memberId === memberId)!.yaml;
      expect(yamlOf("squad-alpha-reviewer")).toContain("network_policies: {}");
      expect(yamlOf("squad-alpha-researcher")).not.toBe(yamlOf("squad-alpha-builder"));
      const [workflow] = result.manifest.workflows ?? [];
      expect(workflow?.id).toBe("ship-change");
      expect(workflow?.steps.filter((step) => step.approval)).toEqual([]);
      const [research, build, review, release] = workflow?.steps ?? [];
      expect(build?.inputs).toEqual(research?.outputs);
      expect(review?.inputs).toEqual(build?.outputs);
      expect(release).toMatchObject({
        runner: "squad-alpha-planner",
        inputs: [...(build?.outputs ?? []), ...(review?.outputs ?? [])],
        outputs: ["/squad/change/release-handoff.md"],
      });
      const errors = runSquadDoctor(result.manifest, {}).findings.filter((finding) => finding.severity === "error");
      expect(errors, JSON.stringify(errors)).toEqual([]);
    }
  });

  it("librarian intake uses the installed helper id in the Workboard instructions", async () => {
    const parsed = parseSquadManifest(instantiatePreset(await loadPreset("librarian"), INSTALL));
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const [intake] = parsed.manifest.workflows!.find(({ id }) => id === "clip-intake-and-route")!.steps;
    expect(intake?.ephemeral).toBe("squad-alpha-intake-elf");
    const notes = formatStepCardNotes(intake!, parsed.manifest);
    expect(notes).toContain('label exactly "eph:squad-alpha-intake-elf"');
    expect(notes).not.toContain("eph:intake-elf");
  });

  it("every preset uses a valid skin (or falls back to modern) and picks the overview dashboard", async () => {
    const names = await listPresetNames();
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const result = parseSquadManifest(instantiatePreset(await loadPreset(name), INSTALL));
      expect(result.ok, `preset ${name}`).toBe(true);
      if (result.ok) {
        if (name === "media-production" || name === "starter-squad" || name === "marketing-growth" || name === "engineering-studio" || name === "librarian") {
          expect(result.manifest.ui?.skin, name).toBe("openclaw");
        } else {
          expect(result.manifest.ui?.skin, name).toBeUndefined();
        }
        expect(result.manifest.ui?.dashboards, name).toEqual(["overview"]);
      }
    }
  });
});

describe("preset member identity", () => {
  it("every member of every shipped preset carries an emoji", async () => {
    const names = await listPresetNames();
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const preset = await loadPreset(name);
      expect(preset.coordinator.identity?.emoji, `${name} coordinator`).toBeTruthy();
      for (const specialist of preset.specialists ?? []) {
        expect(specialist.identity?.emoji, `${name} specialist ${specialist.id}`).toBeTruthy();
      }
      for (const ephemeral of preset.ephemerals ?? []) {
        expect(ephemeral.identity?.emoji, `${name} ephemeral ${ephemeral.id}`).toBeTruthy();
      }
    }
  });

  it("instantiated manifests carry each member's identity unchanged", async () => {
    const preset = await loadPreset("knowledge-lab");
    const result = parseSquadManifest(instantiatePreset(preset, INSTALL));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.coordinator.identity).toMatchObject(preset.coordinator.identity!);
      expect(result.manifest.specialists[0].identity).toMatchObject(preset.specialists![0]!.identity!);
      expect(result.manifest.ephemerals[0].identity).toMatchObject(preset.ephemerals![0]!.identity!);
    }
  });
});

describe("listPresetSummaries", () => {
  it("summarizes every shipped preset without instantiating a manifest", async () => {
    const summaries = await listPresetSummaries();
    expect(summaries.map((s) => s.name).sort()).toEqual(await listPresetNames());
    const byName = Object.fromEntries(summaries.map((s) => [s.name, s]));
    expect(byName["guarded-crew"].coordinator.id).toBe("planner");
    expect(byName["guarded-crew"].displayName).toBe("Guarded Delivery");
    for (const summary of Object.values(byName)) expect(summary.sandbox).toEqual({ enabled: false });
    for (const hostPreset of ["starter-squad", "engineering-studio", "librarian", "marketing-growth", "media-production", "knowledge-lab"]) {
      expect(byName[hostPreset]!.sandbox, hostPreset).toEqual({ enabled: false });
    }
    for (const summary of summaries) {
      for (const specialist of summary.specialists) {
        expect(specialist.domain).toBeTruthy();
      }
    }
  });

  it("includes the description field from each preset", async () => {
    const summaries = await listPresetSummaries();
    for (const summary of summaries) {
      expect(summary.description, `${summary.name} missing description`).toBeTruthy();
      expect(typeof summary.description).toBe("string");
    }
  });

  it("librarian ships Sage with three scoped helpers, host runtime, and three Lobster workflows", async () => {
    const preset = await loadPreset("librarian");
    const parsed = parseSquadManifest(
      instantiatePreset(preset, {
        ...INSTALL,
        memberNames: { librarian: "Holly", "intake-elf": "Dash" },
        skin: "campfire",
      }),
    );
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const { manifest } = parsed;
    expect(manifest.coordinator).toMatchObject({
      id: "squad-alpha-librarian",
      role: "librarian",
      source: "template",
      template: "stock:librarian",
      identity: { name: "Holly", emoji: "📚" },
    });
    expect(manifest.specialists).toEqual([]);
    expect(manifest.ephemerals.map((e) => e.id)).toEqual([
      "squad-alpha-intake-elf",
      "squad-alpha-routing-elf",
      "squad-alpha-tidy-elf",
    ]);
    expect(manifest.ephemerals.find((e) => e.id === "squad-alpha-intake-elf")).toMatchObject({
      identity: { name: "Dash", emoji: "📎" },
      purpose: preset.ephemerals?.find((e) => e.id === "intake-elf")?.purpose,
    });
    expect(manifest.ui?.skin).toBe("campfire");
    expect(manifest.sandbox).toEqual({ enabled: false });
    expect(runSquadDoctor(manifest).findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(manifest.workflows?.map((wf) => wf.id)).toEqual([
      "clip-intake-and-route",
      "promotion-and-curation",
      "library-maintenance",
    ]);
    const [intake, draft, send] = manifest.workflows![0]!.steps;
    expect(intake).toMatchObject({ runner: manifest.coordinator.id, notes: expect.stringContaining("exact destinations") });
    expect(intake?.ephemeral).toBe("squad-alpha-intake-elf");
    expect(draft?.ephemeral).toBe("squad-alpha-routing-elf");
    expect(send).toMatchObject({ inputs: draft?.outputs, notes: expect.stringContaining("after the handoff succeeds") });
    for (const wf of manifest.workflows ?? []) {
      expect(validateSquadPipeline(manifest, wf).ok, wf.id).toBe(true);
    }
  });

  it("engineering-studio defaults to host runtime and passes parser, doctor, and Lobster compilation", async () => {
    const preset = await loadPreset("engineering-studio");
    const parsed = parseSquadManifest(
      instantiatePreset(preset, {
        ...INSTALL,
        memberNames: { lead: "Director", builder: "Maker", auditor: "Scout" },
        skin: "campfire",
      }),
    );
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const { manifest } = parsed;
    expect(manifest.coordinator.identity?.name).toBe("Director");
    expect(manifest.coordinator.tools).toBeUndefined();
    const builder = manifest.specialists.find((s) => s.id === "squad-alpha-builder");
    expect(builder?.identity?.name).toBe("Maker");
    expect(builder?.openshellPolicy).toBeUndefined();
    expect(manifest.ephemerals.find((e) => e.id === "squad-alpha-auditor")).toMatchObject({
      identity: { name: "Scout" },
      purpose: preset.ephemerals?.find((e) => e.id === "auditor")?.purpose,
    });
    expect(manifest.ui?.skin).toBe("campfire");
    expect(manifest.sandbox).toEqual({ enabled: false });
    expect(runSquadDoctor(manifest).findings.filter((f) => f.severity === "error")).toEqual([]);
    for (const wf of manifest.workflows ?? []) {
      expect(validateSquadPipeline(manifest, wf).ok).toBe(true);
    }
  });

  it("scopes workflow step ephemerals and passes doctor cleanly for media-production and knowledge-lab", async () => {
    for (const name of ["media-production", "knowledge-lab"] as const) {
      const parsed = parseSquadManifest(instantiatePreset(await loadPreset(name), INSTALL));
      expect(parsed.ok, name).toBe(true);
      if (!parsed.ok) continue;
      const wf = parsed.manifest.workflows?.[0];
      expect(wf, name).toBeDefined();
      const ephStep = wf?.steps.find((step) => step.ephemeral);
      expect(ephStep?.ephemeral, `${name} ephemeral scoped`).toMatch(/^squad-alpha-/);
      const errors = runSquadDoctor(parsed.manifest, {}).findings.filter((f) => f.severity === "error");
      expect(errors, `${name} doctor errors: ${JSON.stringify(errors)}`).toEqual([]);
    }
  });

  it("media-production has zero doctor findings with a host lead or its own lead", async () => {
    const findingsFor = async (coordinator?: string) => {
      const parsed = parseSquadManifest(instantiatePreset(await loadPreset("media-production"), { ...INSTALL, coordinator }));
      if (!parsed.ok) throw new Error(parsed.errors.join("; "));
      return runSquadDoctor(parsed.manifest, {}).findings;
    };
    expect(await findingsFor("vale")).toEqual([]);
    expect(await findingsFor()).toEqual([]);
  });
});

describe("preset descriptions", () => {
  it("every shipped preset carries a non-empty description", async () => {
    const names = await listPresetNames();
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const preset = await loadPreset(name);
      expect(preset.description, `${name} missing description`).toBeTruthy();
      expect(typeof preset.description).toBe("string");
    }
  });
});

describe("starter-squad preset", () => {
  it("defaults to host runtime and sends the starter plan through Workboard when opting into OpenShell", async () => {
    const hostParsed = parseSquadManifest(instantiatePreset(await loadPreset("starter-squad"), INSTALL));
    if (!hostParsed.ok) throw new Error(hostParsed.errors.join("; "));
    expect(hostParsed.manifest.sandbox).toEqual({ enabled: false });

    const parsed = parseSquadManifest(instantiatePreset(await loadPreset("starter-squad"), { ...INSTALL, backend: "openshell" }));
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const { manifest } = parsed;
    expect(manifest.sandbox).toEqual({ enabled: true, backend: "openshell" });
    const steps = manifest.workflows![0]!.steps;
    const notes = steps.map((step) => formatStepCardNotes(step, manifest));
    expect(notes[0]).toContain("Required attachments: starter/plan.md");
    expect(notes[1]).toContain("Inputs: starter/plan.md");
    expect(notes[2]).toContain("Inputs: starter/plan.md, starter/research.md");
    expect(notes[4]).toContain("Inputs: starter/result.md, starter/review.md");
    for (const note of notes) {
      expect(note).toContain("squad_handoff");
      expect(note).not.toMatch(/shared folder|\/squad\//);
    }
    for (const step of steps.slice(1)) {
      const inputs = transferNames(manifest, step.inputs);
      expect(inputs.length).toBeGreaterThan(0);
      for (const name of inputs) {
        expect(steps.filter((parent) => step.needs?.includes(parent.id) && transferNames(manifest, parent.outputs).includes(name))).toHaveLength(1);
      }
    }
  });

  it("preserves each handoff name when using host paths for explicitly unsandboxed presets", async () => {
    for (const name of await listPresetNames()) {
      const preset = await loadPreset(name);
      const on = parseSquadManifest(instantiatePreset(preset, INSTALL));
      const off = parseSquadManifest(instantiatePreset(preset, { ...INSTALL, backend: "off" }));
      if (!on.ok || !off.ok) throw new Error(name + " could not be installed");
      const steps = off.manifest.workflows?.flatMap((wf) => wf.steps) ?? [];
      const original = on.manifest.workflows?.flatMap((wf) => wf.steps) ?? [];
      for (const [index, step] of steps.entries()) {
        for (const key of ["inputs", "outputs"] as const) {
          expect(transferNames(off.manifest, step[key]), name).toEqual(transferNames(on.manifest, original[index]![key]));
        }
      }
    }
  });

  it("is Atlas with Brick, Hawk and Scout, each a stock Template member with no restrictive tool allowlist", async () => {
    const result = parseSquadManifest(instantiatePreset(await loadPreset("starter-squad"), INSTALL));
    if (!result.ok) throw new Error(result.errors.join("; "));
    const { manifest } = result;
    const stock = Object.fromEntries(listStockTemplates().map((template) => [template.ref, template]));
    const members = [manifest.coordinator, ...manifest.specialists];
    expect(members.map((member) => member.identity?.name)).toEqual(["Atlas", "Brick", "Hawk", "Scout"]);
    expect(manifest.specialists.map((member) => [member.role, member.domain])).toEqual([
      ["builder", "delivery"],
      ["reviewer", "review"],
      ["researcher", "research"],
    ]);
    for (const member of members) {
      expect(member.source).toBe("template");
      expect(member.template).toMatch(/^stock:/);
      expect(member.tools).toBeUndefined();
      expect(stock[member.template!]!.tools).toEqual([]);
    }
    expect(manifest.name).toBe("Starter Squad");
    expect(manifest.ui?.skin).toBe("openclaw");
  });

  it("ships the plan-build-review workflow with every runner scoped to the squad id", async () => {
    const result = parseSquadManifest(instantiatePreset(await loadPreset("starter-squad"), { ...INSTALL, squadId: "demo" }));
    if (!result.ok) throw new Error(result.errors.join("; "));
    const workflow = result.manifest.workflows?.find((candidate) => candidate.id === "plan-build-review");
    expect(workflow?.steps.map((step) => step.runner)).toEqual(["demo-atlas", "demo-scout", "demo-brick", "demo-hawk", "demo-atlas"]);
    expect(computeWaves(workflow!.steps)).toEqual([["plan"], ["research"], ["build"], ["review"], ["sign-off"]]);
    const pipeline = renderSquadPipeline(result.manifest, workflow!);
    expect(pipeline).not.toBe("");
    for (const step of workflow!.steps) expect(pipeline).toContain(step.id);
  });

  it("a custom roster without workflows instantiates a manifest with no workflows key", () => {
    const manifest = instantiatePreset({ coordinator: { id: "lead", role: "lead researcher" } }, INSTALL) as Record<string, unknown>;
    expect("workflows" in manifest).toBe(false);
  });

  it("every bundled preset passes doctor with 0 errors and every preset workflow compiles cleanly for Lobster", async () => {
    for (const name of await listPresetNames()) {
      const result = parseSquadManifest(instantiatePreset(await loadPreset(name), INSTALL));
      if (!result.ok) throw new Error(`${name}: ${result.errors.join("; ")}`);
      expect(
        runSquadDoctor(result.manifest, {}).findings.filter((finding) => finding.severity === "error"),
        name,
      ).toEqual([]);
      for (const wf of result.manifest.workflows ?? []) {
        const checked = validateSquadPipeline(result.manifest, wf);
        expect(checked.ok, `${name}:${wf.id}`).toBe(true);
        if (!checked.ok) throw new Error(checked.errors.join("; "));
        expect(checked.approvalSteps, wf.id).toEqual([]);
        const parents = new Set(wf.steps.flatMap(step => step.needs ?? []));
        expect(wf.steps.filter(step => !parents.has(step.id) && !step.check), wf.id).toEqual([]);
      }
    }
  });

  it("passes the doctor with no errors", async () => {
    const result = parseSquadManifest(instantiatePreset(await loadPreset("starter-squad"), INSTALL));
    if (!result.ok) throw new Error(result.errors.join("; "));
    expect(runSquadDoctor(result.manifest, {}).findings.filter((finding) => finding.severity === "error")).toEqual([]);
  });
});
