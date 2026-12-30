import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  lobsterSingleQuote,
  renderSquadPipeline,
  squadPipelinePath,
  validateSquadPipeline,
} from "../../src/workflow/lobster/lobster-pipeline.js";
import { formatStepCardNotes, parseStepCardNotes } from "../../src/squad/squad-workflow.js";
import { parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../../src/manifest/squad-manifest.js";
import { manifest } from "../helpers/manifest-fixtures.js";

function twoStepWorkflow(): SquadWorkflow {
  return {
    id: "wf1",
    steps: [
      { id: "plan", title: "Plan the launch", runner: "member-one" },
      { id: "build", title: "Build it", runner: "member-two", needs: ["plan"] },
    ],
  };
}

const SESSION = "agent:member-one:clawsquads:squad-alpha:wf:wf1";

function diamondWorkflow(): SquadWorkflow {
  return {
    id: "wf1",
    steps: [
      { id: "plan", title: "Plan", runner: "member-one" },
      { id: "build-ui", title: "Build the UI", runner: "member-two", needs: ["plan"] },
      { id: "build-api", title: "Build the API", runner: "member-one", needs: ["plan"] },
      { id: "ship", title: "Ship", runner: "member-two", needs: ["build-ui", "build-api"] },
    ],
  };
}

describe("renderSquadPipeline", () => {
  it("renders each computeWaves wave as a parallel step using pipeline: > openclaw.invoke", () => {
    const text = renderSquadPipeline(manifest(), twoStepWorkflow());
    expect(text).toContain("  - id: wave_1\n    parallel:\n      wait: all\n      branches:\n        - id: plan\n          pipeline: >\n");
    expect(text).toContain("  - id: wave_2\n    parallel:");
    expect(text.indexOf("id: wave_2")).toBeGreaterThan(text.indexOf("id: plan"));
    expect(text.indexOf("id: build")).toBeGreaterThan(text.indexOf("id: wave_2"));
    expect(text).toContain(`openclaw.invoke --tool squad_assign --action assign --session-key ${SESSION} --args-json`);
  });

  it("passes --action on every openclaw.invoke call and uses pipeline: >, never run: or command:", () => {
    const text = renderSquadPipeline(manifest(), twoStepWorkflow());
    const invokeLines = text.split("\n").filter((line) => line.includes("openclaw.invoke"));
    expect(invokeLines.length).toBe(4);
    for (const line of invokeLines) expect(line).toMatch(/--action \S+/);
    expect(text).not.toMatch(/^\s*(run|command):/m);
  });

  it("runs every openclaw.invoke call in the workflow's own session, never the coordinator's main", () => {
    const text = renderSquadPipeline(manifest(), twoStepWorkflow());
    const invokeLines = text.split("\n").filter((line) => line.includes("openclaw.invoke"));
    for (const line of invokeLines) expect(line).toContain(`--session-key ${SESSION}`);
    expect(text).not.toContain(":main");
  });

  it("gives a step without needs empty parents and names its workflow and step", () => {
    const text = renderSquadPipeline(manifest(), twoStepWorkflow());
    expect(text).toContain(
      JSON.stringify({ member: "member-one", task: "Plan the launch", parents: [], workflow: "wf1", step: "plan" }),
    );
    expect(text).not.toContain("idempotencyKey");
  });

  it("passes parents as $<step>.json.details.card.cardId (unwrapped single-item result)", () => {
    const text = renderSquadPipeline(manifest(), twoStepWorkflow());
    expect(text).toContain(
      JSON.stringify({
        member: "member-two",
        task: "Build it",
        parents: ["$plan.json.details.card.cardId"],
        workflow: "wf1",
        step: "build",
      }),
    );
    expect(text).not.toContain(".json.0.");
  });

  it("refs each need by its own branch step id", () => {
    const text = renderSquadPipeline(manifest(), diamondWorkflow());
    expect(text).toContain("        - id: build-ui\n");
    expect(text).toContain(
      '"parents":["$build-ui.json.details.card.cardId","$build-api.json.details.card.cardId"]',
    );
    expect(text).toContain('"cardId":"$build-ui.json.details.card.cardId"');
    expect(text).not.toContain("$wave");
  });

  it("names wave steps with an underscore, which no lower-kebab step id can contain", () => {
    const text = renderSquadPipeline(manifest(), diamondWorkflow());
    expect(text.match(/^  - id: wave_\d+$/gm)).toEqual(["  - id: wave_1", "  - id: wave_2", "  - id: wave_3"]);
  });

  it("emits no approval step when no step declares approval", () => {
    const text = renderSquadPipeline(manifest(), twoStepWorkflow());
    expect(text).not.toContain("approval:");
    expect(text).not.toContain("approve_");
  });

  it("emits native Lobster approval checkpoint immediately before gated steps", () => {
    const wf: SquadWorkflow = {
      id: "wf-gate",
      steps: [
        { id: "draft", title: "Draft release", runner: "member-two" },
        { id: "publish", title: "Publish release", runner: "member-one", needs: ["draft"], approval: { prompt: "Approve publish?" } },
      ],
    };
    const text = renderSquadPipeline(manifest(), wf);
    const approveIdx = text.indexOf("  - id: approve_publish\n    approval:\n      prompt: \"Approve publish?\"");
    const publishIdx = text.indexOf("  - id: publish\n    pipeline: >");
    expect(approveIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(approveIdx);
    expect(text).toContain('"parents":["$draft.json.details.card.cardId"]');
    expect(text).toContain('"step":"publish"');
    expect(text).toContain("  - id: status_publish\n");
  });

  it("carries the project as workspace {kind: dir, path} on every assign step of a project workflow", () => {
    const projectManifest = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/squads/alpha/shared",
      privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one" },
      specialists: [{ id: "member-two", domain: "delivery" }],
      projects: [{ id: "app", path: "/repos/app" }],
    });
    if (!projectManifest.ok) throw new Error(projectManifest.errors.join("; "));
    const workflow = { ...twoStepWorkflow(), project: "app" };
    const text = renderSquadPipeline(projectManifest.manifest, workflow);
    const assignLines = text.split("\n").filter((line) => line.includes("--tool squad_assign"));
    expect(assignLines).toHaveLength(2);
    for (const line of assignLines) expect(line).toContain('"workspace":{"kind":"dir","path":"/repos/app"}');
  });

  it("leaves a squad-wide workflow's assign args without a workspace", () => {
    expect(renderSquadPipeline(manifest(), twoStepWorkflow())).not.toContain("workspace");
  });

  it("renders one squad_card_status step per created card, after every wave", () => {
    const text = renderSquadPipeline(manifest(), twoStepWorkflow());
    expect(text).toContain("id: status_plan");
    expect(text).toContain("id: status_build");
    expect(text).toContain(`openclaw.invoke --tool squad_card_status --action status --session-key ${SESSION} --args-json`);
    expect(text.indexOf("id: status_plan")).toBeGreaterThan(text.indexOf("id: wave_2"));
  });

  it("puts every independent step in one wave's parallel step", () => {
    const parallelWorkflow: SquadWorkflow = {
      id: "wf2",
      steps: [
        { id: "a", title: "A", runner: "member-one" },
        { id: "b", title: "B", runner: "member-two" },
      ],
    };
    const text = renderSquadPipeline(manifest(), parallelWorkflow);
    expect(text.match(/- id: wave_\d+/g)).toEqual(["- id: wave_1"]);
    expect(text).toContain("        - id: a\n");
    expect(text).toContain("        - id: b\n");
  });

  it("is deterministic for the same manifest id and workflow", () => {
    const a = renderSquadPipeline(manifest(), twoStepWorkflow());
    const b = renderSquadPipeline(manifest(), twoStepWorkflow());
    expect(a).toBe(b);
  });

  it("lobsterSingleQuote escapes single quotes with backslash matching Lobster tokenizeCommand", () => {
    const wf: SquadWorkflow = {
      id: "wf-quote",
      steps: [
        { id: "fix", title: "Fix user's $(id) & `whoami` bug", runner: "member-one" },
      ],
    };
    const text = renderSquadPipeline(manifest(), wf);
    const argsLine = text.split("\n").find((line) => line.includes("--tool squad_assign"))!;
    expect(argsLine).toBeDefined();
    expect(argsLine).toContain(`Fix user\\'s \\u0024(id) & \`whoami\` bug`);
    expect(lobsterSingleQuote("a'b")).toBe("'a\\'b'");
  });

  it("serializes step.notes and step.priority when present and omits them when absent", () => {
    const wf: SquadWorkflow = {
      id: "wf-meta",
      steps: [
        { id: "plan", title: "Plan", runner: "member-one", notes: "Write spec in /squad/spec.md", priority: "high" },
        { id: "build", title: "Build", runner: "member-two", needs: ["plan"] },
      ],
    };
    const text = renderSquadPipeline(manifest(), wf);
    expect(text).toContain('"notes":"Write spec in /squad/spec.md"');
    expect(text).toContain('"priority":"high"');
    const buildLine = text.split("\n").find((line) => line.includes('"task":"Build"'))!;
    expect(buildLine).not.toContain('"notes"');
    expect(buildLine).not.toContain('"priority"');
  });

  it("leaves ephemeral steps out of the waves, the parents and the status steps", () => {
    const withScout = { ...manifest(), ephemerals: [{ id: "scout", purpose: "survey" }] } as SquadManifest;
    const text = renderSquadPipeline(withScout, {
      id: "wf-eph",
      steps: [
        { id: "gather", title: "Gather", runner: "scout" },
        { id: "build", title: "Build", runner: "member-two", needs: ["gather"] },
      ],
    });
    expect(text).not.toContain("gather");
    expect(text.match(/- id: wave_\d+/g)).toEqual(["- id: wave_1"]);
    expect(text).toContain('"parents":[]');
  });

  it("formats ephemeral profile, inputs, outputs, and verify check into step card notes", () => {
    const step = {
      id: "mix",
      title: "Mix stems",
      runner: "member-two",
      notes: "Balance drums and bass.",
      ephemeral: "daw-mixer",
      inputs: ["/squad/audio/stems/"],
      outputs: ["/squad/audio/mix.wav"],
      check: "Integrated loudness near -14 LUFS.",
    };
    expect(formatStepCardNotes(step)).toBe(
      [
        "Lane: the lane daw-mixer does this step, not you. Call sessions_spawn once with label exactly \"eph:daw-mixer\". The lane sees only the task you write, not this card: say what to make, give it every input (a full path it can read, or the text) and the full path for each output, and ask it to reply with the paths it wrote. Leave this line, your card id and your claim token out of the task. Wait for the lane to report back (sessions_yield for announcing spawns, or agents_wait / awaited agents.run when using collect: true; never poll or sessions_send to a collector), check what it made against the rest of this card, then call workboard_complete. If the spawn is refused or the lane cannot do the step, call workboard_block with the reason; do not do the step yourself.",
        "Balance drums and bass.",
        "Inputs: /squad/audio/stems/",
        "Outputs: /squad/audio/mix.wav",
        "Verify: Integrated loudness near -14 LUFS.",
      ].join("\n"),
    );
    expect(formatStepCardNotes(step, manifest(), true)).toContain("Lane handoff: you read the inputs and attach the outputs, because the lane cannot.");
    expect(formatStepCardNotes(step, manifest(), false)).not.toContain("Lane handoff:");
    const text = renderSquadPipeline(manifest(), { id: "wf-rich", steps: [step] });
    expect(text).toContain('label exactly \\"eph:daw-mixer\\"');
    expect(text).toContain("Inputs: /squad/audio/stems/");
    expect(text).toContain("Outputs: /squad/audio/mix.wav");
    expect(text).toContain("Verify: Integrated loudness near -14 LUFS.");
    expect(formatStepCardNotes({ id: "plain", title: "Plain", runner: "member-one" })).toBeUndefined();
  });

  it("reads a step card's notes back into the parts formatStepCardNotes wrote", () => {
    const step = {
      id: "mix", title: "Mix stems", runner: "member-two", notes: "Balance drums and bass.\n\nKeep the vocal on top.", ephemeral: "daw-mixer",
      inputs: ["/squad/audio/stems/", "/squad/audio/ref.wav"], outputs: ["/squad/audio/mix.wav"], check: "Integrated loudness near -14 LUFS.",
    };
    expect(parseStepCardNotes(formatStepCardNotes(step)!)).toEqual({
      text: "Balance drums and bass.\n\nKeep the vocal on top.", profile: "daw-mixer",
      inputs: ["/squad/audio/stems/", "/squad/audio/ref.wav"], outputs: ["/squad/audio/mix.wav"], check: "Integrated loudness near -14 LUFS.",
    });
    expect(parseStepCardNotes(formatStepCardNotes({ id: "s", title: "S", runner: "member-one", outputs: ["out.md"] })!)).toEqual({ text: "", outputs: ["out.md"] });
  });

  it("keeps free-form notes whole and leaves a line that only looks like a field in the words", () => {
    expect(parseStepCardNotes("Line one.\n\nLine two.")).toEqual({ text: "Line one.\n\nLine two." });
    expect(parseStepCardNotes("Write the plan.\nProfile: spawn eph:scout")).toEqual({ text: "Write the plan.", profile: "scout" });
    expect(parseStepCardNotes("Inputs: a.md, b.md ,  ,c.md")).toEqual({ text: "", inputs: ["a.md", "b.md", "c.md"] });
    expect(parseStepCardNotes("Note: Inputs: later\nLane: the lane\nVerify:")).toEqual({ text: "Note: Inputs: later\nLane: the lane\nVerify:" });
  });
});

describe("validateSquadPipeline", () => {
  it("accepts a valid multi-wave workflow with approval gate", () => {
    const wf: SquadWorkflow = {
      id: "wf-valid",
      steps: [
        { id: "plan", title: "Plan", runner: "member-one" },
        { id: "build", title: "Build", runner: "member-two", needs: ["plan"] },
        { id: "ship", title: "Ship", runner: "member-one", needs: ["build"], approval: { prompt: "Ship it?" } },
      ],
    };
    const res = validateSquadPipeline(manifest(), wf);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.waves).toEqual([["plan"], ["build"], ["ship"]]);
      expect(res.approvalSteps).toEqual(["ship"]);
      expect(res.runnableSteps).toEqual(["plan", "build", "ship"]);
    }
  });

  it("rejects cycles, ephemeral-only workflows, and unknown projects", () => {
    const cyclic = validateSquadPipeline(manifest(), {
      id: "wf-cyc",
      steps: [
        { id: "a", title: "A", runner: "member-one", needs: ["b"] },
        { id: "b", title: "B", runner: "member-two", needs: ["a"] },
      ],
    });
    expect(cyclic.ok).toBe(false);

    const withEph = { ...manifest(), ephemerals: [{ id: "scout", purpose: "survey" }] } as SquadManifest;
    const ephOnly = validateSquadPipeline(withEph, {
      id: "wf-eph-only",
      steps: [{ id: "scan", title: "Scan", runner: "scout" }],
    });
    expect(ephOnly.ok).toBe(false);

    const badProject = validateSquadPipeline(manifest(), {
      id: "wf-proj",
      project: "ghost",
      steps: [{ id: "a", title: "A", runner: "member-one" }],
    });
    expect(badProject.ok).toBe(false);
  });
});

describe("squadPipelinePath", () => {
  it("is <sharedDir>/pipelines/<workflowId>.lobster", () => {
    expect(squadPipelinePath("/srv/squads/alpha/shared", "wf1")).toBe(
      path.join("/srv/squads/alpha/shared", "pipelines", "wf1.lobster"),
    );
  });
});
