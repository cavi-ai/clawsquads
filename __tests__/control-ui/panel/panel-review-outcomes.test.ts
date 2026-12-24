import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runPanelAction, type PanelActionDeps } from "../../../src/control-ui/panel/panel-actions.js";
import { openLedger, type Ledger } from "../../../src/ledger/store.js";
import type { ClawCommandResult } from "../../../src/runners/claws-add-runner.js";
import { manifest } from "../../helpers/manifest-fixtures.js";

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const reviewCard = ok(JSON.stringify({ cards: [{ id: "c-1", status: "review", updatedAt: 42, agentId: "member-two" }] }));

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});
async function tempLedger(): Promise<Ledger> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-review-"));
  roots.push(root);
  return openLedger(path.join(root, "ledger.sqlite"));
}

function harness(ledger: Ledger, moved: ClawCommandResult = ok("{}")) {
  const clock = { now: 5_000 };
  const squad = manifest();
  const unused = async (): Promise<never> => {
    throw new Error("not used by the review actions");
  };
  const deps: PanelActionDeps = {
    run: vi.fn<(args: string[]) => Promise<ClawCommandResult>>(async (args) => (args[0] === "workboard" && args[1] === "list" ? reviewCard : moved)),
    getManifest: () => squad,
    manifestPath: "/srv/squads/alpha/squad.json",
    identitySet: unused,
    createCard: unused,
    createLinkedCard: unused,
    upsertBoard: unused,
    mkdir: async () => undefined,
    writeNewFile: async () => undefined,
    getLiveCards: async () => [],
    startCard: async () => ({ ok: true }),
    now: () => clock.now,
    ledger,
  };
  return { deps, clock };
}

describe("review decisions made in the tab", () => {
  it("starts a returned card even when the ledger write fails", async () => {
    const ledger = await tempLedger();
    const { deps } = harness(ledger);
    vi.spyOn(ledger, "recordReviewOutcome").mockImplementation(() => { throw new Error("ledger busy"); });
    const startCard = vi.fn(async () => ({ ok: true as const }));
    expect(await runPanelAction({ ...deps, startCard }, "card-return", { cardId: "c-1", note: "Shorter" }))
      .toMatchObject({ ok: true, started: true, reviewError: "ledger busy" });
    expect(startCard).toHaveBeenCalledWith("c-1", deps.run, deps.callGateway);
    ledger.close();
  });

  it("approving a card records an accepted review for the card's member", async () => {
    const ledger = await tempLedger();
    const { deps } = harness(ledger);
    expect(await runPanelAction(deps, "card-approve", { cardId: "c-1" })).toEqual({ ok: true, cardId: "c-1" });
    expect(ledger.listReviewOutcomes({ cardId: "c-1" })).toEqual([
      { id: expect.any(String), cardId: "c-1", squad: "squad-alpha", member: "member-two", decision: "accepted", at: 5_000 },
    ]);
    ledger.close();
  });

  it("sending a card back records the note, and a later approval keeps both decisions in order", async () => {
    const ledger = await tempLedger();
    const { deps, clock } = harness(ledger);
    expect(await runPanelAction(deps, "card-return", { cardId: "c-1", note: "  Cut the intro to two lines.  " })).toEqual({
      ok: true,
      cardId: "c-1",
      started: true,
    });
    clock.now = 9_000;
    await runPanelAction(deps, "card-approve", { cardId: "c-1" });
    expect(ledger.listReviewOutcomes({ squad: "squad-alpha" })).toEqual([
      {
        id: expect.any(String),
        cardId: "c-1",
        squad: "squad-alpha",
        member: "member-two",
        decision: "sent-back",
        note: "Cut the intro to two lines.",
        at: 5_000,
      },
      { id: expect.any(String), cardId: "c-1", squad: "squad-alpha", member: "member-two", decision: "accepted", at: 9_000 },
    ]);
    ledger.close();
  });

  it("a move Workboard refuses records nothing", async () => {
    const ledger = await tempLedger();
    const { deps } = harness(ledger, { code: 1, stdout: "", stderr: "move refused" });
    expect(await runPanelAction(deps, "card-approve", { cardId: "c-1" })).toMatchObject({ ok: false });
    expect(await runPanelAction(deps, "card-return", { cardId: "c-1", note: "Shorter" })).toMatchObject({ ok: false });
    expect(ledger.listReviewOutcomes()).toEqual([]);
    ledger.close();
  });
});
