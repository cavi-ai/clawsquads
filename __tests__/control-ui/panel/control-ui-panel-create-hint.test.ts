import { describe, expect, it } from "vitest";

import { tabFn } from "../../helpers/tab-script.js";

type Draft = { name: string; id: string; idEdited: boolean; sharedDir: string; sharedDirEdited: boolean; privateRoot: string; privateRootEdited: boolean };

function load(draft: Draft) {
  const nodes: Record<string, { value?: string; textContent?: string }> = {
    '#view-create [data-f="id"]': { value: "" },
    "#view-create [data-create-files]": { textContent: "" },
    '#view-create [data-f="sharedDir"]': { value: "" },
    '#view-create [data-f="privateRoot"]': { value: "" },
  };
  const document = { querySelector: (selector: string) => nodes[selector] ?? null };
  const SNAPSHOT = { squadsDir: "/squads" };
  const refresh = tabFn("document", "SNAPSHOT", "createDraft", "return refreshCreateDerived;")(document, SNAPSHOT, () => draft) as () => void;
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

  it("updates the Files preview when the operator edits Id directly", () => {
    const { refresh, nodes } = load({ ...blank, name: "Alpha", id: "beta", idEdited: true });
    refresh();
    expect(nodes["#view-create [data-create-files]"]!.textContent).toBe("Files: /squads/beta/{squad.json, shared, private}");
  });
});
