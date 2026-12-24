import { describe, expect, it } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction } from "../../helpers/runtime-source.js";

type Draft = { name: string; id: string; idEdited: boolean; sharedDir: string; sharedDirEdited: boolean; privateRoot: string; privateRootEdited: boolean };

function load(draft: Draft) {
  const names = ["kebab", "squadHome", "deriveCreateDirs", "refreshCreateDerived"];
  const body = `${names.map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n")}\nreturn refreshCreateDerived;`;
  const nodes: Record<string, { value?: string; textContent?: string }> = {
    '#view-create [data-f="id"]': { value: "" },
    "#view-create [data-create-files]": { textContent: "" },
    '#view-create [data-f="sharedDir"]': { value: "" },
    '#view-create [data-f="privateRoot"]': { value: "" },
  };
  const document = { querySelector: (selector: string) => nodes[selector] ?? null };
  const SNAPSHOT = { squadsDir: "/squads" };
  const refresh = new Function("document", "SNAPSHOT", "createDraft", body)(document, SNAPSHOT, () => draft) as () => void;
  return { refresh, nodes };
}

const blank: Draft = { name: "", id: "", idEdited: false, sharedDir: "", sharedDirEdited: false, privateRoot: "", privateRootEdited: false };

describe("CREATE's private-root field follows the derivation while typing", () => {
  it("updates the field as the squad name changes", () => {
    const { refresh, nodes } = load({ ...blank, name: "Probe One" });
    refresh();
    expect(nodes['#view-create [data-f="privateRoot"]']!.value).toBe("/squads/probe-one/private");
  });

  it("keeps an explicitly edited private root", () => {
    const { refresh, nodes } = load({ ...blank, name: "Probe One", privateRoot: "/mine", privateRootEdited: true });
    nodes['#view-create [data-f="privateRoot"]']!.value = "/mine";
    refresh();
    expect(nodes['#view-create [data-f="privateRoot"]']!.value).toBe("/mine");
  });
});
