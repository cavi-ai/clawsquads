import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { registerSquadWorkboardTools } from "../../src/workboard/tools.js";
import type { ToolFactory } from "../helpers/tool-types.js";

const parsed = parseSquadManifest({
  schemaVersion: 1,
  id: "squad-alpha",
  sharedDir: "/srv/squads/alpha/shared",
  privateRoot: "/srv/squads/alpha/private",
  coordinator: { id: "member-one", role: "planner" },
  specialists: [{ id: "member-two", role: "builder", domain: "delivery" }],
  workflows: [{ id: "ship", steps: [{ id: "build", title: "Build it", runner: "member-two", approval: { prompt: "Build?" } }] }],
});
if (!parsed.ok) throw new Error(parsed.errors.join("; "));
const squad = parsed.manifest;

describe("squad_assign while the approval record is unavailable", () => {
  it("refuses a step that needs approval and creates no card", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-ledger-dir-"));
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
    const ledger = openLedger(dir, { logger: { error: () => {} } });
    onTestFinished(() => ledger.close());
    expect(ledger.unavailable).toBeTruthy();

    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue({ code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" });
    const registered = new Map<string, ToolFactory>();
    const api = {
      registerTool(factory: ToolFactory, opts?: { name?: string }) {
        registered.set(opts?.name ?? factory({}).name, factory);
      },
    } as unknown as OpenClawPluginApi;
    registerSquadWorkboardTools(api, {
      readHostConfig: () => ({ agents: { entries: { "member-two": {} } } }),
      squadForMember: (member) => (member === "member-one" || member === "member-two" ? squad : null),
      squadIds: () => [squad.id],
      run,
      ledger,
    });
    const error = await registered.get("squad_assign")!({ agentId: "member-one" })
      .execute("call", { member: "member-two", task: "Build it", workflow: "ship", step: "build" })
      .then(() => undefined, (e: unknown) => e);
    expect((error as Error).name).toBe("ToolInputError");
    expect((error as Error).message).toBe(`The approval record is unavailable: ${ledger.unavailable}`);
    expect(run.mock.calls.some(([args]) => args.includes("workboard.cards.create"))).toBe(false);
  });
});
