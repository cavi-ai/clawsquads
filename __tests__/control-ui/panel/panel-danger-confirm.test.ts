import { describe, expect, it } from "vitest";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction } from "../../helpers/runtime-source.js";

const esc = (value: string): string => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fns = (...names: string[]) => names.map((name) => extractFunction(PANEL_APP_SOURCE, name)).join("\n");

function load(names: string[], ctx: Record<string, unknown>) {
  return new Function(...Object.keys(ctx), fns(...names) + "\nreturn " + names[names.length - 1] + ";")(...Object.values(ctx)) as (...args: any[]) => any;
}

/** Runs one ask-then-act flow with the dialog answering no, then yes, and returns what was asked and what ran each time. */
async function both(run: (confirmDanger: (opts: unknown) => Promise<boolean>, acted: unknown[]) => Promise<unknown>) {
  const seen: Array<{ asked: unknown[]; acted: unknown[] }> = [];
  for (const answer of [false, true]) {
    const asked: unknown[] = [];
    const acted: unknown[] = [];
    await run(async (opts) => { asked.push(opts); return answer; }, acted);
    seen.push({ asked, acted });
  }
  return seen;
}

describe("the danger dialog", () => {
  it("names the action, says what it destroys, and offers a red button and Cancel, escaped", () => {
    const markup = load(["dangerConfirmMarkup"], { esc })({ title: "Disband <crew>?", message: "Its \"history\" goes.", confirmLabel: "Disband & go" });
    expect(markup).toBe(
      '<div class="danger-confirm-card"><h2 class="danger-confirm-title" id="danger-confirm-title">Disband &lt;crew&gt;?</h2>' +
      '<p class="danger-confirm-sub" id="danger-confirm-sub">Its &quot;history&quot; goes.</p>' +
      '<div class="danger-confirm-acts"><button type="button" class="btn danger" data-danger-yes="1">Disband &amp; go</button>' +
      '<button type="button" class="btn ghost" data-danger-no="1" autofocus>Cancel</button></div></div>',
    );
  });
});

describe("destructive actions ask in the danger dialog and act only on its red button", () => {
  it("Disband squad, for the squad it asked about", async () => {
    const SNAPSHOT = { squad: { id: "crew" } };
    const seen = await both((confirmDanger, acted) =>
      load(["disbandAsk", "askDisband"], { SNAPSHOT, confirmDanger, removeCurrentSquad: async () => { acted.push("disband"); } })(),
    );
    expect(seen[0]).toEqual({ asked: [{ title: "Disband crew?", message: "Its agents stay on the gateway with their workspaces. The squad, its workflows and its history are removed.", confirmLabel: "Disband squad" }], acted: [] });
    expect(seen[1].acted).toEqual(["disband"]);
    const moved: unknown[] = [];
    const snapshot = { squad: { id: "crew" } };
    await load(["disbandAsk", "askDisband"], { SNAPSHOT: snapshot, confirmDanger: async () => { snapshot.squad.id = "other"; return true; }, removeCurrentSquad: async () => { moved.push("disband"); } })();
    expect(moved).toEqual([]);
  });

  it("Discard on a workshop item", async () => {
    const ws = { squad: "crew" };
    const seen = await both((confirmDanger, acted) =>
      load(["workshopDiscardAsk", "askWorkshopDiscard"], { workshopFor: () => ws, confirmDanger, workshopAct: async (...args: unknown[]) => { acted.push(args); } })("item-1", "Tighter review step", "reviewed"),
    );
    expect(seen[0]).toEqual({ asked: [{ title: "Discard Tighter review step?", message: "It leaves the workshop. The squad's settings are not touched.", confirmLabel: "Discard" }], acted: [] });
    expect(seen[1].acted).toEqual([["workshop-item-discard", "item-1", "reviewed"]]);
  });

  it("ignores a discard confirmation after switching squads", async () => {
    let ws = { squad: "crew" };
    const acted: unknown[] = [];
    await load(["workshopDiscardAsk", "askWorkshopDiscard"], {
      workshopFor: () => ws, confirmDanger: async () => { ws = { squad: "other" }; return true; },
      workshopAct: async (...args: unknown[]) => { acted.push(args); },
    })("proposal:notes", "Notes", "reviewed");
    expect(acted).toEqual([]);
  });

  it("Clear voice, for the member whose drawer is still open", async () => {
    const displayNameOf = (id: string) => id.toUpperCase();
    const seen = await both((confirmDanger, acted) =>
      load(["voiceClearAsk", "askVoiceClear"], { state: { faceFor: "vale", saveBusy: false }, displayNameOf, confirmDanger, saveVoice: async (clear: boolean) => { acted.push(clear); } })(),
    );
    expect(seen[0]).toEqual({ asked: [{ title: "Clear VALE's voice?", message: "The voice saved for VALE is removed from the squad.", confirmLabel: "Clear voice" }], acted: [] });
    expect(seen[1].acted).toEqual([true]);
  });

  it("Remove on an allowed endpoint", async () => {
    const button = { getAttribute: (name: string) => ({ "data-guard-member": "dev", "data-guard-host": "example.com", "data-guard-port": "443" })[name] ?? null };
    const seen = await both((confirmDanger, acted) =>
      load(["guardRevokeAsk", "askGuardRevoke"], { state: { openshellBusy: false }, displayNameOf: (id: string) => id.toUpperCase(), confirmDanger, runGuardRevoke: async (el: unknown) => { acted.push(el); } })(button),
    );
    expect(seen[0]).toEqual({ asked: [{ title: "Stop allowing example.com:443?", message: "DEV can no longer reach example.com:443. Its running OpenShell sandboxes get the narrower policy.", confirmLabel: "Remove access" }], acted: [] });
    expect(seen[1].acted).toEqual([button]);
  });
});
