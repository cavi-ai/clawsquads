import { describe, expect, it } from "vitest";

import { configGet } from "../../../src/host/catalog/host-catalog.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { fns, varDecl } from "../../helpers/panel-function.js";

const SNAP = {
  manifest: { coordinator: { id: "atlas" }, workflows: [] },
  members: [{ id: "atlas", displayName: "Atlas", tier: "coordinator" }],
};
const runsOf = (data: Record<string, unknown>) => ({ ok: true, data, ms: 1 });

function workForm(runs: unknown): string {
  const body =
    fns([
      "esc", "faceMarkup", "findMember", "displayNameOf", "inFlightModel", "cardStatusWord", "cardPill", "ageWords", "cardAgeSource", "cardStartButton", "cardRetryButton", "boardList", "readinessOf", "sentCardNote", "bindRefusedText", "bindSettingName", "cardBeat",
      "openshellBlockText", "runsInChip", "workMemberToRestore", "firstClassIds", "currentWorkMember", "renderWorkForm",
    ]) + "\nreturn renderWorkForm;";
  const state = { showAllFlight: false, workMember: "", sentCard: null, live: { runs } };
  const capitalize = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  const render = new Function("state", "SNAPSHOT", "progressMarkup", "errorsMarkup", "capitalize", "workflowStartEntry", "renderWorkflowStartResult", body)(
    state, SNAP, () => "", () => "", capitalize, () => ({ busy: false, result: null }), () => "",
  ) as () => string;
  return render();
}
const ready = (extra: Record<string, unknown>) => runsOf({ atlas: { sandboxed: true, backend: "openshell", ...extra } });
const START = "Work cannot start on this gateway yet. This squad runs in OpenShell, and ";

describe("work form says where work runs", () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ["plugin off", { openshell: { enabled: false, state: "ready", binds: 0 } }, START + "the gateway's OpenShell plugin is turned off. Turn it on, then press Send. docs.openclaw.ai/gateway/openshell"],
    ["binds", { openshell: { enabled: true, state: "ready", binds: 2 } }, START + "the gateway's sandbox settings add 2 Docker binds, which OpenShell refuses. Remove them from the gateway's sandbox settings, then press Send."],
    ["one bind", { openshell: { enabled: true, state: "ready", binds: 1 } }, START + "the gateway's sandbox settings add 1 Docker bind, which OpenShell refuses. Remove them from the gateway's sandbox settings, then press Send."],
    ["not installed", { openshell: { enabled: true, state: "not-installed", binds: 0 } }, START + "the openshell command is not installed for the gateway. Install OpenShell, then press Send. docs.openclaw.ai/gateway/openshell"],
    ["unreachable", { openshell: { enabled: true, state: "unreachable", binds: 0 } }, START + "the OpenShell gateway is not answering. Start it, then press Send. docs.openclaw.ai/gateway/openshell"],
    ["outdated", { openshell: { enabled: true, state: "outdated", binds: 0 } }, "Work cannot start on this gateway yet. OpenShell on this computer is older than this gateway needs. Update OpenShell to the newest version, then press Send. docs.openclaw.ai/gateway/openshell"],
  ];
  for (const [name, extra, sentence] of cases) {
    it("warns when " + name + " and shows no chip", () => {
      const html = workForm(ready(extra));
      expect(html).toContain('<p class="cmd-note bad" role="status">' + sentence.replace(/'/g, "&#39;") + "</p>");
      expect(html).not.toContain("runs-in");
    });
  }

  it("shows the OpenShell chip and no warning when ready", () => {
    const html = workForm(ready({ openshell: { enabled: true, state: "ready", binds: 0 } }));
    expect(html).toContain("Runs in OpenShell");
    expect(html).toContain("<svg");
    expect(html).not.toContain("cmd-note bad");
  });

  it("shows the Docker chip only when the image is present", () => {
    expect(workForm(runsOf({ atlas: { sandboxed: true, backend: "docker", image: "i:1", imagePresent: true } }))).toContain("Runs in a Docker sandbox");
    expect(workForm(runsOf({ atlas: { sandboxed: true, backend: "docker", image: "i:1" } }))).not.toContain("runs-in");
  });

  it("shows Runs on this computer for an unsandboxed member and nothing for unknown readiness", () => {
    expect(workForm(runsOf({ atlas: { sandboxed: false } }))).toContain("Runs on this computer");
    expect(workForm({ ok: false, reason: "x" })).not.toContain("runs-in");
  });
});

describe("sentCardNote uses the OpenShell sentences", () => {
  it("explains a run that stopped at once", () => {
    const body = fns(["displayNameOf", "findMember", "openshellBlockText", "bindRefusedText", "sentCardNote"]) + "\nreturn sentCardNote;";
    const note = new Function("state", "SNAPSHOT", "humanizeId", "memberLive", body)({}, SNAP, (s: string) => s, () => null) as (s: unknown, c: unknown[], r: unknown, n: number) => { text: string; tone: string };
    const out = note({ id: "c1", member: "atlas", at: 1000, started: true }, [{ id: "c1", status: "blocked" }], { backend: "openshell", openshell: { enabled: true, state: "unreachable", binds: 0 } }, 2000);
    expect(out.tone).toBe("bad");
    expect(out.text).toContain(START + "the OpenShell gateway is not answering.");
  });
});

describe("Where work runs setting", () => {
  const helpers = () =>
    new Function(fns(["runsInOf", "applyRunsIn"]) + "\nreturn { runsInOf: runsInOf, applyRunsIn: applyRunsIn };")() as {
      runsInOf: (s: Record<string, unknown>) => string;
      applyRunsIn: (s: Record<string, unknown>, c: string) => void;
    };

  it("reads the choice from the manifest", () => {
    const { runsInOf } = helpers();
    expect(runsInOf({ enabled: false })).toBe("off");
    expect(runsInOf({ enabled: true, backend: "openshell" })).toBe("openshell");
    expect(runsInOf({ enabled: true })).toBe("");
  });

  it("writes the choice into the manifest", () => {
    const { applyRunsIn } = helpers();
    const s: Record<string, unknown> = { enabled: true, backend: "docker", image: "i", network: "n" };
    applyRunsIn(s, "openshell");
    expect(s).toEqual({ enabled: true, backend: "openshell" });
    applyRunsIn(s, "");
    expect(s).toEqual({ enabled: true });
    applyRunsIn(s, "off");
    expect(s).toEqual({ enabled: false });
    applyRunsIn(s, "docker");
    expect(s).toEqual({ enabled: true, backend: "docker" });
  });

  const fieldHtml = (key: string, form: Record<string, unknown>, catalog: unknown = null, doctor: unknown[] = []) => {
    const body =
      ["CUSTOM_SENTINEL", "SKIN_CUSTOMIZE_SENTINEL", "CHOICES", "FIELD_LABELS", "RUNS_IN_HELP"].map(varDecl).join("\n") + "\n" +
      fns(["esc", "fieldFindings", "choiceMarkup", "optionsMarkup", "catalogSandboxBackend", "runsInShowsDocker", "runsInFieldMarkup", "fieldMarkup"]) +
      "\nreturn fieldMarkup;";
    const fm = new Function("state", "SNAPSHOT", body)({ catalog }, { manifest: { coordinator: { id: "a" }, specialists: [], ephemerals: [] }, doctor }) as (k: string, v: unknown, f: unknown) => string;
    return fm(key, (form.fields as Record<string, string>)[key], form);
  };
  const squad = (runsIn: string) => ({ kind: "squad", id: "squad", fields: { runsIn, sandboxImage: "", sandboxNetwork: "" } });

  it("offers four choices and a help line for the current one", () => {
    const html = fieldHtml("runsIn", squad("openshell"), { sandbox: { ok: true, data: { backend: "openshell" } } });
    expect(html).toContain("Where work runs");
    const labels = [...html.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]]);
    expect(labels).toEqual([["", "The gateway&#39;s default (OpenShell)"], ["openshell", "OpenShell"], ["docker", "Docker"], ["off", "This computer, no sandbox"]]);
    expect(html).toContain("Each member works in its own OpenShell sandbox.");
    expect(fieldHtml("runsIn", squad(""))).toContain(">The gateway&#39;s default<");
  });

  it("hides the Docker image and network unless Docker is chosen", () => {
    for (const key of ["sandboxImage", "sandboxNetwork"]) {
      expect(fieldHtml(key, squad("openshell"))).toMatch(/data-docker-only="1" hidden/);
      expect(fieldHtml(key, squad("off"))).toMatch(/data-docker-only="1" hidden/);
      expect(fieldHtml(key, squad("docker"))).not.toMatch(/hidden/);
    }
    const dockerDefault = { sandbox: { ok: true, data: { backend: "docker" } } };
    expect(fieldHtml("sandboxImage", squad(""), dockerDefault)).not.toMatch(/data-docker-only="1" hidden/);
    expect(fieldHtml("sandboxImage", squad(""))).toMatch(/data-docker-only="1" hidden/);
  });

  it("shows findings on sandbox.backend under the choice", () => {
    const f = { code: "x", severity: "error", path: "sandbox.backend", message: "backend is wrong" };
    expect(fieldHtml("runsIn", squad("docker"), null, [f])).toContain("backend is wrong");
  });

  it("changing the choice toggles the Docker fields and the help line at once", () => {
    const body = fns(["runsInShowsDocker", "catalogSandboxBackend", "syncRunsIn"]) + "\n" + varDecl("RUNS_IN_HELP") + "\nreturn syncRunsIn;";
    const sel = { value: "docker" };
    const boxes = [{ hidden: true }, { hidden: true }];
    const help = { textContent: "" };
    const doc = {
      querySelector: (q: string) => (q.includes("data-f") ? sel : help),
      querySelectorAll: () => boxes,
    };
    const sync = new Function("document", "state", body)(doc, { catalog: null }) as () => void;
    sync();
    expect(boxes.every((b) => b.hidden === false)).toBe(true);
    expect(help.textContent).toBe("Each member works in its own Docker container.");
    sel.value = "off";
    sync();
    expect(boxes.every((b) => b.hidden === true)).toBe(true);
    expect(help.textContent).toBe("Members work directly on this computer.");
  });

  it("no longer offers Sandbox enabled", () => {
    expect(PANEL_APP_SOURCE).not.toContain("Sandbox enabled");
    expect(PANEL_APP_SOURCE).not.toContain('"sandboxEnabled"');
  });
});

describe("team check wording for OpenShell findings", () => {
  const sentence = (f: Record<string, unknown>) => {
    const body = fns(["capitalize", "displayNameOf", "findingSentence", "openshellFindingParts"]) + "\nreturn findingSentence;";
    return (new Function("state", "SNAPSHOT", "humanizeId", body)({}, SNAP, (s: string) => s) as (f: unknown, m: unknown) => string)(f, SNAP.manifest);
  };
  it("joins message, fix and the Start squad control", () => {
    expect(sentence({ code: "openshell-binds", severity: "error", path: "sandbox", message: "the gateway adds Docker binds.", fix: "Remove them." })).toBe("The gateway adds Docker binds. Remove them.");
    expect(sentence({ code: "sandbox-worker-tools", severity: "warn", message: "workers lack the tools they need.", fix: "" })).toBe('Workers lack the tools they need. Press "Start squad" to grant them.');
  });

  it("renders a finding's message once in the team check", () => {
    const body =
      fns(["esc", "capitalize", "displayNameOf", "teamCheckModel", "openshellFindingParts", "teamCheckLine", "findingSentence", "renderTeamCheck"]) +
      "\nreturn renderTeamCheck;";
    const doctor = [{ code: "openshell-binds", severity: "error", path: "sandbox", message: "the gateway adds Docker binds.", fix: "Remove them." }];
    const html = (new Function("state", "SNAPSHOT", "humanizeId", "renderSyncBlock", body)({}, { ...SNAP, doctor }, (s: string) => s, () => "") as () => string)();
    expect(html.split("adds Docker binds").length - 1).toBe(1);
    expect(html).toContain("Remove them.");
  });
});

describe("stylesheet", () => {
  it("shares the inset indicator across all drawer and setup dropdowns", () => {
    expect(PANEL_STYLE).toMatch(/#drawer select:not\(\[multiple\]\), #view-create select:not\(\[multiple\]\) \{[^}]*background-position: calc\(100% - 19px\) 50%, calc\(100% - 13px\) 50%/);
    expect(PANEL_STYLE).not.toMatch(/#drawer [^{]*select\[data-f="(?:skin|runsIn|memoryAdapter)"\]/);
  });


  it("centers the runs-in chip contents", () => {
    expect(PANEL_STYLE).toMatch(/\.runs-in \{[^}]*display: inline-flex;[^}]*align-items: center;/);
  });
});

describe("preview fixture host", () => {
  it("answers the gateway sandbox config the way the fixture host config holds it", async () => {
    const hostPath = "../../../tour/fixtures/host.mjs";
    const { createHost } = (await import(/* @vite-ignore */ hostPath)) as { createHost: () => { run: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }> } };
    const { run } = createHost();
    const sandbox = await configGet<{ backend?: string; mode?: string }>(run, "agents.defaults.sandbox");
    const openshell = await configGet<{ enabled?: boolean }>(run, "plugins.entries.openshell");
    expect(sandbox).toEqual({ mode: "all", backend: "openshell" });
    expect(openshell).toEqual({ enabled: true, config: { mode: "mirror" } });
  });
});
