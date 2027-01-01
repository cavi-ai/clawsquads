import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { PanelActionDeps } from "../../src/control-ui/panel/panel-actions.js";
import { cliWorkboardPort } from "../../src/host/host-port.js";
import type { ClawCommandResult, ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { createWorkflowApplier } from "../../src/workflow/workflow-apply.js";
import { createWorkflowProposalStore } from "../../src/workflow/workflow-proposals.js";
import type { WorkshopDeps } from "../../src/workshop/workshop.js";
import { createWorkshopStore } from "../../src/workshop/workshop-store.js";

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });

const REPEATED_CARDS = [1, 2, 3].flatMap((n) => [
  { id: `draft-${n}`, title: "Draft release notes", agentId: "quill", status: "done", completedAt: n * 100 },
  { id: `publish-${n}`, title: "Publish release notes", agentId: "atlas", status: "done", parents: [`draft-${n}`], completedAt: n * 100 + 10 },
]);

/** The host CLI as the Workshop reads it: quill has code-review, the board holds one repeated 3x chain, and the host has the squad's agents only. */
export const workshopRun: ClawCommandRunner = async (args) => {
  if (args[0] === "skills") {
    return ok(JSON.stringify({ skills: args[3] === "quill" ? [{ name: "code-review", eligible: true, bundled: false, source: "openclaw-workspace" }] : [] }));
  }
  if (args[0] === "workboard") return ok(JSON.stringify({ cards: REPEATED_CARDS }));
  if (args[0] === "agents") return ok(JSON.stringify([{ id: "atlas" }, { id: "brick" }, { id: "quill" }]));
  if (args[0] === "automations") return ok(JSON.stringify({ jobs: [] }));
  return { code: 1, stdout: "", stderr: `unexpected: ${args.join(" ")}` };
};

/** The same host with one more agent, scout, whose deep-research skill fits the researcher role nobody in crew fills. */
export const workshopHostRun: ClawCommandRunner = async (args) => {
  if (args[0] === "agents") return ok(JSON.stringify([{ id: "atlas" }, { id: "brick" }, { id: "quill" }, { id: "scout", identityName: "Scout" }]));
  if (args[0] === "skills" && args[3] === "scout") return ok(JSON.stringify({ skills: [{ name: "deep-research", eligible: true, bundled: false, source: "openclaw-workspace" }] }));
  return workshopRun(args);
};
export const SCOUT_ITEM = "squad:host-agent-fit:researcher:scout";

/** The mechanical signal id emitted for crew's repeated finished ad-hoc chain. */
export const SKILL_ITEM = "repeated-sequence:40490702725d";

export const notesPass = {
  id: "notes-pass",
  name: "Notes pass",
  goal: "Release notes get a second reader.",
  steps: [
    { id: "draft", title: "Draft the notes", runner: "quill" },
    { id: "read", title: "Read them", runner: "atlas", needs: ["draft"] },
  ],
};

/** A squads home in a temp folder with one squad, crew, and the real registry, applier and stores over it. */
export async function workshopFixture(roots: string[], extra: Record<string, unknown> = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-workshop-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  const manifestPath = path.join(squadsDir, "crew", "squad.json");
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await fs.writeFile(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      id: "crew",
      sharedDir: "/srv/crew/shared",
      privateRoot: "/srv/crew/private",
      coordinator: { id: "atlas", role: "coordinator" },
      specialists: [
        { id: "brick", role: "builder", domain: "delivery" },
        { id: "quill", role: "writer", domain: "words" },
      ],
      ...extra,
    }),
  );
  const registry = createSquadRegistry({ squadsDir });
  const proposals = createWorkflowProposalStore(path.join(root, "workflow-proposals"));
  const store = createWorkshopStore(path.join(root, "workshop"));
  const deps: WorkshopDeps = { sources: { run: workshopRun }, proposals, store,
    apply: createWorkflowApplier({ registry, workboard: cliWorkboardPort(workshopRun) }), actor: "tab" };
  return {
    root,
    squadsDir,
    manifestPath,
    registry,
    proposals,
    store,
    deps,
    manifest: () => {
      registry.invalidate();
      return registry.get("crew")!.manifest!;
    },
    text: () => fs.readFile(manifestPath, "utf8"),
    workflowIds: async () =>
      ((JSON.parse(await fs.readFile(manifestPath, "utf8")) as { workflows?: Array<{ id: string }> }).workflows ?? []).map((workflow) => workflow.id),
  };
}

/** The tab's action deps over a Workshop fixture; a host call the Workshop and history actions never make throws. */
export function workshopPanelDeps(fixture: Awaited<ReturnType<typeof workshopFixture>>): PanelActionDeps {
  const unused = async (): Promise<never> => {
    throw new Error("not used by the Workshop actions");
  };
  return {
    run: workshopRun,
    getManifest: fixture.manifest,
    manifestPath: fixture.manifestPath,
    identitySet: unused,
    upsertBoard: unused,
    createCard: unused,
    createLinkedCard: unused,
    mkdir: unused,
    writeNewFile: unused,
    getLiveCards: async () => [],
    workshop: fixture.deps,
  };
}
