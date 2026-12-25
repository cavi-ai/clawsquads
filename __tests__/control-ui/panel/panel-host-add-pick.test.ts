// /add=host:<id>: the Existing-agent form opens on the agent a Workshop suggestion names.
import { describe, expect, it } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { formForHostAgent as modelForm } from "../../../src/tab-rules/edit-model.js";
import { extractFunction } from "../../helpers/runtime-source.js";

type Form = { kind: string; id: string; isNew: boolean; fields: Record<string, string> };
const runtime = new Function(
  "state",
  [extractFunction(PANEL_APP_SOURCE, "deriveDomain"), extractFunction(PANEL_APP_SOURCE, "formForHostAgent"), extractFunction(PANEL_APP_SOURCE, "hostAddPick")].join("\n") +
    "\nreturn { formForHostAgent: formForHostAgent, hostAddPick: hostAddPick };",
) as (state: { add: string | null }) => { formForHostAgent: (catalog: unknown, taken?: Set<string>, pick?: string, role?: string) => Form; hostAddPick: (field?: "role") => string };

const catalog = {
  agents: {
    ok: true,
    data: [
      { id: "atlas", inSquad: "crew" },
      { id: "mona", workspace: "/srv/agents/mona" },
      { id: "scout", workspace: "/srv/agents/scout" },
    ],
  },
};

describe("the Existing-agent form opened on a named agent", () => {
  it("reads the agent from the add route", () => {
    expect(runtime({ add: "host:scout" }).hostAddPick()).toBe("scout");
    expect(runtime({ add: "host" }).hostAddPick()).toBe("");
    expect(runtime({ add: "hostile" }).hostAddPick()).toBe("");
    expect(runtime({ add: null }).hostAddPick()).toBe("");
    const { hostAddPick, formForHostAgent } = runtime({ add: "host:scout?role=reviewer" });
    expect(formForHostAgent(catalog, new Set(), hostAddPick(), hostAddPick("role"))).toMatchObject({ id: "scout", fields: { role: "reviewer" } });
  });

  it("picks the suggested agent without substituting another when it is unavailable", () => {
    const { formForHostAgent } = runtime({ add: "host:scout" });
    expect(formForHostAgent(catalog, new Set(), "scout")).toMatchObject({ kind: "member", id: "scout", isNew: true, fields: { source: "host", hostAgent: "scout", role: "researcher" } });
    expect(formForHostAgent(catalog, new Set(), "atlas").id).toBe("");
    expect(formForHostAgent(catalog, new Set(), "nobody").id).toBe("");
    expect(formForHostAgent(catalog, new Set()).id).toBe("mona");
  });

  it("builds the same form as the model does", () => {
    const { formForHostAgent } = runtime({ add: "host:scout" });
    for (const pick of ["scout", "mona", "atlas", "nobody", ""]) {
      expect(formForHostAgent(catalog, new Set(["scout"]), pick)).toEqual(modelForm(catalog as never, new Set(["scout"]), pick));
    }
  });
});
