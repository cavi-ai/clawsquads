import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compareWorkflowEngines, defaultWorkflowEngineRegistry, swarmEngineAdapter } from "../../src/workflow/adapters/index.js";
import { compileSwarmBundle } from "../../src/swarm/swarm-plan.js";
import { readSwarmState } from "../../src/swarm/swarm-sync.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { instantiatePreset, loadPreset } from "../../src/templates/presets.js";
import { swarmManifest, tempShared } from "../swarm/swarm-fixture.js";
import { privateStudio } from "../helpers/private-studio.js";

const adapter = swarmEngineAdapter;

async function stockManifest(name: string) {
  const root = tempShared();
  const parsed = parseSquadManifest(instantiatePreset(await loadPreset(name), {
    squadId: "studio", sharedDir: path.join(root, "shared"), privateRoot: path.join(root, "private"),
  }));
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("swarm engine adapter", () => {
  it("reports the same local routing refusal in comparison, workflow export and roster-only export", async () => {
    const manifest = swarmManifest(tempShared(), { modelRouting: "local-only" });
    const workflow = manifest.workflows![0]!;
    const refusal = adapter.exportSpec!(manifest, workflow);
    if (refusal.ok) throw new Error("unexpected local-only export");
    expect(refusal.errors.join(" ")).toContain("local-only");
    expect(compareWorkflowEngines(manifest, workflow).engines.find((row) => row.id === "swarm"))
      .toMatchObject({ valid: false, compatible: false, errors: refusal.errors });
    expect(compileSwarmBundle(manifest, undefined, { runId: "roster" })).toEqual(refusal);
    expect(await adapter.run({ manifest, workflow })).toMatchObject(refusal);
    expect(fs.existsSync(path.join(manifest.sharedDir, "swarms"))).toBe(false);
  });

  it("exports stock Media Studio workflows without private workers", async () => {
    const manifest = await stockManifest("media-studio");
    expect(manifest.ephemerals).toEqual([]);
    for (const workflow of manifest.workflows!) {
      expect(adapter.validate(manifest, workflow)).toMatchObject({ ok: true, approvalSteps: [] });
      expect(adapter.exportSpec!(manifest, workflow).ok).toBe(true);
    }
  });

  it("keeps explicitly configured private context with its native owners", async () => {
    const root = tempShared();
    const parsed = parseSquadManifest(instantiatePreset(await privateStudio(), {
      squadId: "studio", sharedDir: path.join(root, "shared"), privateRoot: path.join(root, "private"),
    }));
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const manifest = parsed.manifest;
    expect(manifest.workflows).toHaveLength(2);
    for (const workflow of manifest.workflows!) {
      const contexts = workflow.steps.filter((step) => step.ephemeralMode === "context");
      expect(contexts).toHaveLength(2);
      const validation = adapter.validate(manifest, workflow);
      if (validation.ok) throw new Error("unexpected private context export");
      for (const step of contexts) {
        expect(validation.errors.some((error) => error.includes(step.id) && error.includes("private"))).toBe(true);
      }
      expect(compareWorkflowEngines(manifest, workflow).engines.find((row) => row.id === "swarm"))
        .toMatchObject({ valid: false, compatible: false, errors: validation.errors });
      expect(adapter.exportSpec!(manifest, workflow)).toEqual(validation);
      expect(await adapter.run({ manifest, workflow })).toMatchObject(validation);
    }
    expect(fs.existsSync(path.join(manifest.sharedDir, "swarms"))).toBe(false);
  });

  it("preserves complete production directions, checks and gate prompts through JSON and Markdown", async () => {
    const manifest = await stockManifest("media-production");
    const workflow = manifest.workflows!.find((entry) => entry.id === "music-video-production")!;
    const brief = workflow.steps.find((step) => step.id === "concept-brief")!;
    expect(brief.notes!.length).toBeGreaterThan(400);
    const check = "Check the final output. ".repeat(15) + "Keep the original.";
    const prompt = "Review the evidence. ".repeat(11) + "Approve this master?";
    const gate = { id: "release", title: "Release", runner: brief.runner, needs: ["release-packet"], check, approval: { prompt } };
    const selected = { ...workflow, steps: [...workflow.steps, gate] };
    const json = adapter.exportSpec!(manifest, selected);
    const md = adapter.exportSpec!(manifest, selected, { format: "markdown" });
    if (!json.ok || !md.ok) throw new Error("unexpected production export failure");
    const { plan, workers } = JSON.parse(json.spec.content);
    expect(plan.tasks[brief.runner]).toContain(brief.notes);
    expect(md.spec.content).toContain(brief.notes);
    for (const task of [plan.tasks[gate.runner], plan.tasks.verifier, md.spec.content]) {
      expect(task).toContain(check);
      expect(task).toContain(prompt);
    }
    expect(workers.find((worker: { name: string }) => worker.name === gate.runner).check).toContain(check);
  });

  it("registers beside lobster, langgraph and workboard without displacing the lobster default", () => {
    const ids = defaultWorkflowEngineRegistry.list().map((entry) => entry.id);
    expect(ids).toEqual(expect.arrayContaining(["lobster", "langgraph", "workboard", "swarm"]));
    expect(ids[0]).toBe("lobster");
    expect(defaultWorkflowEngineRegistry.get("swarm")?.capabilities).toMatchObject({ parallel: true, approvalGates: false, exportFormat: "swarm-plan-v1" });
    const swarmRow = compareWorkflowEngines(swarmManifest(tempShared()), swarmManifest(tempShared()).workflows![0]!).engines.find((row) => row.id === "swarm");
    expect(swarmRow).toMatchObject({ valid: true, exportFormat: "json" });
    expect(swarmRow?.waves).toEqual([["brief"], ["audio", "scenes"], ["approve"]]);
    expect(swarmRow?.approvalSteps).toEqual(["approve"]);
  });

  it("validates the DAG: cycles, dangling needs, duplicate ids, empty and unknown-project workflows are refused", () => {
    const manifest = swarmManifest(tempShared());
    const wf = manifest.workflows![0]!;
    const cyclic = { ...wf, steps: [{ ...wf.steps[0]!, needs: ["approve"] }, ...wf.steps.slice(1)] };
    const cycle = adapter.validate(manifest, cyclic);
    expect(cycle.ok).toBe(false);
    if (!cycle.ok) expect(cycle.errors.join(" ")).toContain("cycle");

    const dangling = adapter.validate(manifest, { ...wf, steps: [{ ...wf.steps[0]!, needs: ["ghost"] }] });
    expect(dangling).toMatchObject({ ok: false, errors: [expect.stringContaining("unknown step")] });
    expect(adapter.validate(manifest, { ...wf, steps: [wf.steps[0]!, wf.steps[0]!] })).toMatchObject({ ok: false });
    expect(adapter.validate(manifest, { ...wf, steps: [] })).toMatchObject({ ok: false, errors: [expect.stringContaining("no steps")] });
    expect(adapter.validate(manifest, { ...wf, project: "nowhere" })).toMatchObject({ ok: false, errors: [expect.stringContaining("unknown project")] });
  });

  it("groups waves into outcome threads and derives per-worker tasks", () => {
    const manifest = swarmManifest(tempShared());
    const compiled = compileSwarmBundle(manifest, manifest.workflows![0]!, { runId: "run-1" });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const { plan } = compiled.bundle;
    expect(plan).toMatchObject({ schema: "swarm-plan-v1", squadId: "video-studio", workflowId: "release-video", runId: "run-1", lead: "director" });
    expect(plan.goal).toEqual({ title: "Release Video", line: "Produce a short video with parallel audio and visual lanes" });
    expect(plan.threads.map((thread) => thread.id)).toEqual(["wave-1", "wave-2", "wave-3"]);
    expect(plan.threads[1]).toMatchObject({ title: "Wave 2: Compose track, Render scenes", goal: "Produce out/audio.wav, out/scenes.json", tasks: ["composer", "visuals"] });
    expect(plan.threads[0]).toMatchObject({ tasks: ["director"] });
    expect(Object.keys(plan.tasks).sort()).toEqual(["composer", "director", "verifier", "visuals"]);
    expect(plan.tasks.composer).toContain("[audio] Compose track");
    expect(plan.tasks.composer).toContain("Waits for: brief");
    expect(plan.tasks.director).toContain("[brief] Lock brief");
    expect(plan.tasks.director).toContain("[approve] Final approval");
    expect(plan.steps.find((step) => step.id === "scenes")).toMatchObject({ worker: "visuals", thread: "wave-2", needs: ["brief"] });
  });

  it("builds the worker roster with @mention handoffs derived from needs", () => {
    const manifest = swarmManifest(tempShared());
    const compiled = compileSwarmBundle(manifest, manifest.workflows![0]!, { runId: "run-1" });
    if (!compiled.ok) throw new Error(compiled.errors.join("; "));
    const worker = (name: string) => compiled.bundle.workers.find((entry) => entry.name === name)!;

    expect(worker("director")).toMatchObject({ kind: "lead", model: "model-lead", effort: "high", thinking: "high", workspace: "share", readOnly: false, steps: ["brief", "approve"] });
    expect(worker("director").waitsFor).toEqual(["@composer", "@visuals"]);
    expect(worker("director").handoffs).toEqual(["@composer", "@visuals", "@verifier"]);
    expect(worker("composer")).toMatchObject({ kind: "specialist", skills: ["mixing"], inputs: ["out/brief.md"], outputs: ["out/audio.wav"], check: "audio: Waveform has no clipping" });
    expect(worker("composer").waitsFor).toEqual(["@director"]);
    expect(worker("composer").handoffs).toEqual(["@director", "@verifier"]);
    expect(worker("visuals")).toMatchObject({ kind: "profile", model: "model-fast", thinking: "low", effort: "low", workspace: "share", readOnly: false, reportsTo: "@director", skills: ["render"] });
    expect(worker("visuals").tools).toEqual({ allow: ["read", "exec"] });
    expect(compiled.bundle.profiles.map((profile) => profile.name)).toEqual(["director", "composer", "visuals", "verifier"]);
  });

  it("auto-adds a read-only verifier for check or approval steps, and only then; monitor is opt-in", () => {
    const manifest = swarmManifest(tempShared());
    const wf = manifest.workflows![0]!;
    const gated = compileSwarmBundle(manifest, wf, { runId: "r" });
    if (!gated.ok) throw new Error("compile failed");
    expect(gated.bundle.workers.find((entry) => entry.kind === "verifier")).toMatchObject({
      name: "verifier", readOnly: true, workspace: "inherit", waitsFor: ["@composer", "@director"], handoffs: ["@director"], tools: { allow: ["read"] },
    });
    expect(gated.bundle.plan.tasks.verifier).toContain("[audio] Verify");
    expect(gated.bundle.plan.tasks.verifier).toContain('[approve] Hold the approval gate: ask the operator "Approve final video?"');
    expect(gated.bundle.workers.some((entry) => entry.kind === "monitor")).toBe(false);

    const plain = { ...wf, steps: wf.steps.filter((step) => !step.check && !step.approval).map((step) => ({ ...step, needs: step.needs?.filter((need) => need === "brief") })) };
    const ungated = compileSwarmBundle(manifest, plain, { runId: "r", monitor: true });
    if (!ungated.ok) throw new Error(ungated.errors.join("; "));
    expect(ungated.bundle.workers.some((entry) => entry.kind === "verifier")).toBe(false);
    expect(ungated.bundle.workers.find((entry) => entry.kind === "monitor")).toMatchObject({ name: "monitor", readOnly: true, handoffs: ["@director"] });
    // A terminal worker reports to the lead.
    expect(ungated.bundle.workers.find((entry) => entry.name === "visuals")?.handoffs).toEqual(["@director"]);
  });

  it("never shadows a squad member named verifier, and isolates writers on worktree projects", () => {
    const manifest = swarmManifest(tempShared(), {
      specialists: [{ id: "composer", role: "audio" }, { id: "verifier", role: "qa" }],
      projects: [{ id: "repo", path: "/work/repo", isolate: "worktree" }],
    });
    const wf = { ...manifest.workflows![0]!, project: "repo" };
    const compiled = compileSwarmBundle(manifest, wf, { runId: "r" });
    if (!compiled.ok) throw new Error(compiled.errors.join("; "));
    const names = compiled.bundle.workers.map((entry) => entry.name);
    expect(names).toContain("verifier");
    expect(names).toContain("verifier-2");
    expect(compiled.bundle.workers.find((entry) => entry.name === "verifier-2")?.kind).toBe("verifier");
    expect(compiled.bundle.workers.find((entry) => entry.name === "director")?.workspace).toBe("branch");
    expect(compiled.bundle.workers.find((entry) => entry.name === "visuals")?.workspace).toBe("branch");
    expect(compiled.bundle.workers.find((entry) => entry.name === "verifier-2")?.workspace).toBe("inherit");
  });

  it("exports swarm-plan-v1 JSON by default and a Markdown launch brief on request", () => {
    const manifest = swarmManifest(tempShared());
    const wf = manifest.workflows![0]!;
    const json = adapter.exportSpec!(manifest, wf);
    expect(json.ok).toBe(true);
    if (!json.ok) return;
    expect(json.spec).toMatchObject({ engine: "swarm", format: "json", filename: "release-video.swarm-plan.json", approvalSteps: ["approve"] });
    const parsed = JSON.parse(json.spec.content);
    expect(parsed.schema).toBe("swarm-plan-v1");
    expect(parsed.plan.threads).toHaveLength(3);
    expect(parsed.workers.map((entry: { name: string }) => entry.name)).toContain("verifier");

    const md = adapter.exportSpec!(manifest, wf, { format: "markdown" });
    expect(md.ok).toBe(true);
    if (!md.ok) return;
    expect(md.spec).toMatchObject({ format: "markdown", filename: "release-video.swarm-brief.md" });
    for (const needle of ["# Swarm brief: Release Video", "## Threads", "## Workers", "@verifier", "[done]", "Screenshot: <path inside the run directory> |", "swarm sync --squad video-studio"]) {
      expect(md.spec.content).toContain(needle);
    }
    expect(adapter.exportSpec!(manifest, wf, { format: "yaml" })).toMatchObject({ ok: false });
  });

  it("run materializes the bundle under <sharedDir>/swarms/<runId> and never overwrites a run", async () => {
    const sharedDir = tempShared();
    const manifest = swarmManifest(sharedDir);
    const workflow = manifest.workflows![0]!;
    const res = await adapter.run({ manifest, workflow, args: { runId: "launch-1", monitor: true } });
    expect(res).toMatchObject({ ok: true, engine: "swarm", status: "exported", runId: "launch-1" });
    if (!res.ok) return;
    const runDir = path.join(sharedDir, "swarms", "launch-1");
    expect(res.runDir).toBe(runDir);
    expect((res.launch as { verifier: string; monitor: string; threads: number })).toMatchObject({ verifier: "verifier", monitor: "monitor", threads: 3 });
    for (const file of ["plan.json", "workers.json", "profiles.json", "brief.md", "events.jsonl"]) expect(fs.existsSync(path.join(runDir, file))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(runDir, "events.jsonl"), "utf8"))).toMatchObject({ kind: "initialization", agent: "director" });
    expect(JSON.parse(fs.readFileSync(path.join(runDir, "plan.json"), "utf8")).runId).toBe("launch-1");

    const again = await adapter.run({ manifest, workflow, args: { runId: "launch-1" } });
    expect(again).toMatchObject({ ok: false, errors: [expect.stringContaining("already exists")] });
    expect(JSON.parse(fs.readFileSync(path.join(runDir, "workers.json"), "utf8")).workers.some((entry: { kind: string }) => entry.kind === "monitor")).toBe(true);
  });

  it("exports 3-tier specialist-owned runtime profiles with launchedBy, lanes, and profiles.json entries", () => {
    const root = tempShared();
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "media-3tier",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "machine", role: "orchestrator" },
      specialists: [
        { id: "pac", role: "music director", domain: "music", tools: { allow: ["read", "sessions_spawn", "agents_wait"] } },
        { id: "butcher", role: "visual director", domain: "visuals", tools: { allow: ["read", "sessions_spawn", "agents_wait"] } },
      ],
      ephemerals: [
        { id: "music-pilot", purpose: "Pilot audio take", owner: "pac", domain: "music", tools: { allow: ["read"] } },
        { id: "music-mix", purpose: "Mix and master stems", owner: "pac", domain: "music", tools: { allow: ["read"] } },
        { id: "visual-shot", purpose: "Render moving shot", owner: "butcher", domain: "visuals", tools: { allow: ["read"] } },
        { id: "visual-qa", purpose: "Verify temporal motion", owner: "butcher", domain: "visuals", tools: { allow: ["read"] } },
        {
          id: "music-notes",
          purpose: "Private music notes",
          owner: "pac",
          domain: "music",
          memory: "private",
          tools: { allow: ["read", "write", "memory_search", "memory_get"] },
        },
        {
          id: "visual-backed",
          purpose: "Backed visual lane",
          owner: "butcher",
          domain: "visuals",
          isolation: "backing",
          tools: { allow: ["read"] },
        },
      ],
      workflows: [
        {
          id: "music-video",
          steps: [
            { id: "brief", title: "Brief", runner: "machine" },
            { id: "pilot-audio", title: "Pilot audio", runner: "pac", ephemeral: "music-pilot", needs: ["brief"] },
            { id: "song-swarm", title: "Song swarm", runner: "pac", needs: ["pilot-audio"] },
            { id: "visual-swarm", title: "Visual swarm", runner: "butcher", needs: ["brief"] },
            { id: "qa", title: "Motion QA", runner: "butcher", ephemeral: "visual-qa", needs: ["visual-swarm"] },
          ],
        },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const manifest = parsed.manifest;
    const workflow = manifest.workflows![0]!;

    const json = adapter.exportSpec!(manifest, workflow);
    const md = adapter.exportSpec!(manifest, workflow, { format: "markdown" });
    if (!json.ok || !md.ok) throw new Error("unexpected 3-tier export failure");
    const bundle = JSON.parse(json.spec.content);
    const worker = (name: string) => bundle.workers.find((entry: { name: string }) => entry.name === name);
    expect(worker("pac")).toMatchObject({ kind: "specialist", lanes: ["music-pilot", "music-mix"] });
    expect(worker("butcher")).toMatchObject({ kind: "specialist", lanes: ["visual-shot", "visual-qa"] });
    expect(worker("music-pilot")).toMatchObject({ kind: "profile", launchedBy: "@pac", reportsTo: "@pac" });
    expect(worker("visual-qa")).toMatchObject({ kind: "profile", launchedBy: "@butcher", reportsTo: "@butcher" });
    const profileNames = bundle.profiles.map((entry: { name: string }) => entry.name);
    expect(profileNames).toEqual(expect.arrayContaining(["machine", "pac", "butcher", "music-pilot", "music-mix", "visual-shot", "visual-qa"]));
    expect(profileNames).not.toContain("music-notes");
    expect(profileNames).not.toContain("visual-backed");
    expect(md.spec.content).toContain("Domain specialists launch and coordinate their owned profile lanes.");
    expect(md.spec.content).toContain("domain lanes @music-pilot @music-mix");
    expect(md.spec.content).toContain("launched by @pac");
    expect(md.spec.content).toContain("launched by @butcher");

    // Refuses wrong owner on step.ephemeral, direct runner on specialist-owned profile, private memory, and backing isolation.
    const wrongOwner = adapter.validate(manifest, {
      ...workflow,
      steps: [{ id: "bad", title: "Bad", runner: "butcher", ephemeral: "music-pilot" }],
    });
    expect(wrongOwner).toMatchObject({ ok: false, errors: [expect.stringContaining("Only pac can spawn music-pilot")] });

    const directRunner = adapter.validate(manifest, {
      ...workflow,
      steps: [{ id: "bad", title: "Bad", runner: "music-pilot" }],
    });
    expect(directRunner).toMatchObject({ ok: false, errors: [expect.stringContaining("must set runner to profile owner")] });

    const privateStep = adapter.validate(manifest, {
      ...workflow,
      steps: [{ id: "bad", title: "Bad", runner: "pac", ephemeral: "music-notes" }],
    });
    expect(privateStep).toMatchObject({ ok: false, errors: [expect.stringContaining("private workspace")] });

    const backingStep = adapter.validate(manifest, {
      ...workflow,
      steps: [{ id: "bad", title: "Bad", runner: "butcher", ephemeral: "visual-backed" }],
    });
    expect(backingStep).toMatchObject({ ok: false, errors: [expect.stringContaining("private workspace")] });
  });

  it("run refuses an invalid workflow without creating any directory", async () => {
    const sharedDir = tempShared();
    const manifest = swarmManifest(sharedDir);
    const wf = manifest.workflows![0]!;
    const res = await adapter.run({ manifest, workflow: { ...wf, steps: [{ ...wf.steps[0]!, needs: ["approve"] }, ...wf.steps.slice(1)] } });
    expect(res).toMatchObject({ ok: false, engine: "swarm" });
    expect(fs.existsSync(path.join(sharedDir, "swarms"))).toBe(false);
  });

  it("assigns launch work to a specialist with only delegated steps", () => {
    const manifest = swarmManifest(tempShared(), {
      ephemerals: [{ id: "pilot", purpose: "Make a pilot", owner: "composer" }],
    });
    const workflow = { ...manifest.workflows![0]!, steps: [
      { id: "brief", title: "Write brief", runner: "director" },
      { id: "pilot", title: "Make a pilot", runner: "composer", ephemeral: "pilot", needs: ["brief"] },
    ] };
    const json = adapter.exportSpec!(manifest, workflow);
    const md = adapter.exportSpec!(manifest, workflow, { format: "markdown" });
    if (!json.ok || !md.ok) throw new Error("unexpected launch export failure");
    const { plan, workers } = JSON.parse(json.spec.content);
    expect(workers).toContainEqual(expect.objectContaining({ name: "composer", steps: [], lanes: ["pilot"] }));
    expect(plan.steps[1]).toMatchObject({ worker: "pilot", launchedBy: "@composer" });
    expect(workers).toContainEqual(expect.objectContaining({ name: "director", handoffs: ["@pilot", "@composer"] }));
    expect(plan.tasks.composer).toContain("[pilot] Launch @pilot");
    expect(plan.tasks.composer).toContain("Waits for: brief.");
    expect(md.spec.content).toContain("### @composer\n\n[pilot] Launch @pilot");
  });

  it("keeps each launcher when a specialist and lead share an unowned profile", async () => {
    const manifest = swarmManifest(tempShared(), {
      ephemerals: [{ id: "pilot", purpose: "Make a pilot" }],
    });
    const workflow = { ...manifest.workflows![0]!, steps: [
      { id: "audio", title: "Audio pilot", runner: "composer", ephemeral: "pilot" },
      { id: "video", title: "Video pilot", runner: "director", ephemeral: "pilot", needs: ["audio"] },
    ] };
    const res = await adapter.run({ manifest, workflow, args: { runId: "mixed-launchers" } });
    if (!res.ok) throw new Error(res.errors.join("\n"));
    const workers = JSON.parse(fs.readFileSync(path.join(res.runDir!, "workers.json"), "utf8")).workers;
    const pilot = workers.find((worker: { name: string }) => worker.name === "pilot");
    expect(pilot).not.toHaveProperty("launchedBy");
    expect(pilot).not.toHaveProperty("reportsTo");
    const state = await readSwarmState(manifest.sharedDir, "mixed-launchers");
    if (!state.ok) throw new Error(state.errors.join("\n"));
    expect(state.state.plan.steps).toMatchObject([
      { id: "audio", worker: "pilot", launchedBy: "@composer" },
      { id: "video", worker: "pilot", launchedBy: "@director" },
    ]);
    const brief = fs.readFileSync(path.join(res.runDir!, "brief.md"), "utf8");
    expect(brief).toContain("### @composer\n\n[audio] Launch @pilot");
    expect(brief).toContain("### @director\n\n[video] Launch @pilot");
    expect(pilot.handoffs).toContain("@director");

    const events = path.join(res.runDir!, "events.jsonl");
    fs.appendFileSync(events, [
      JSON.stringify({ seq: 2, agent: "director", text: "[blocked] audio Wrong launcher" }),
      JSON.stringify({ seq: 3, agent: "composer", text: "[done] audio Launcher cannot complete the profile's work" }),
      JSON.stringify({ seq: 4, agent: "director", text: "[blocked] video Cannot enforce the tool policy" }),
      "",
    ].join("\n"));
    const after = await readSwarmState(manifest.sharedDir, "mixed-launchers");
    if (!after.ok) throw new Error(after.errors.join("\n"));
    expect(after.state.steps).toMatchObject([
      { id: "audio", status: "waiting" },
      { id: "video", status: "blocked" },
    ]);
  });

  it("writes full tool policies for scheduled and optional lanes", async () => {
    const tools = { allow: ["read"], deny: ["write"], rules: [{ tool: "read", params: { path: { required: true, prefix: ["out/"] } } }] };
    const manifest = swarmManifest(tempShared(), {
      ephemerals: [
        { id: "pilot", purpose: "Make a pilot", owner: "composer", tools },
        { id: "mix", purpose: "Check the mix", owner: "composer", tools },
      ],
    });
    const workflow = { ...manifest.workflows![0]!, steps: [
      { id: "pilot", title: "Make a pilot", runner: "composer", ephemeral: "pilot" },
      { id: "review", title: "Review audio", runner: "composer", needs: ["pilot"] },
    ] };
    const res = await adapter.run({ manifest, workflow, args: { runId: "lane-policies" } });
    if (!res.ok) throw new Error(res.errors.join("\n"));
    const workers = JSON.parse(fs.readFileSync(path.join(res.runDir!, "workers.json"), "utf8")).workers;
    const profiles = JSON.parse(fs.readFileSync(path.join(res.runDir!, "profiles.json"), "utf8")).profiles;
    expect(workers).toContainEqual(expect.objectContaining({ name: "pilot", tools }));
    expect(profiles).toContainEqual(expect.objectContaining({ name: "mix", tools }));
    const brief = fs.readFileSync(path.join(res.runDir!, "brief.md"), "utf8");
    expect(brief).toContain(`tool policy ${JSON.stringify(tools)}`);
    expect(brief).toContain(`@mix (launched by @composer) · tool policy ${JSON.stringify(tools)}`);
    expect(brief).toContain("If the harness cannot enforce the policy, report the launch as blocked.");
  });

  it("reserves optional lane names before naming the verifier and monitor", () => {
    const manifest = swarmManifest(tempShared(), {
      ephemerals: [
        { id: "verifier", purpose: "Audio helper", owner: "composer" },
        { id: "monitor", purpose: "Meter helper", owner: "composer" },
      ],
    });
    const workflow = { ...manifest.workflows![0]!, steps: [
      { id: "audio", title: "Compose audio", runner: "composer", check: "Check the track" },
    ] };
    const compiled = compileSwarmBundle(manifest, workflow, { runId: "gates", monitor: true });
    if (!compiled.ok) throw new Error(compiled.errors.join("\n"));
    expect(compiled.bundle.workers).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "composer", lanes: ["verifier", "monitor"], handoffs: ["@verifier-2"] }),
      expect.objectContaining({ name: "verifier-2", kind: "verifier" }),
      expect.objectContaining({ name: "monitor-2", kind: "monitor" }),
    ]));
    expect(compiled.bundle.profiles).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "verifier", kind: "profile", owner: "composer" }),
      expect.objectContaining({ name: "monitor", kind: "profile", owner: "composer" }),
    ]));
  });
});
