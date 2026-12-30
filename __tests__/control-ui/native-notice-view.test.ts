import { describe, expect, it, vi } from "vitest";
import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import { activate } from "../../src/control-ui/native/entry.js";
import { mountNoticeView, SQUAD_NOTICE_VIEW_ID, SQUAD_NOTICE_VIEW_VERSION } from "../../src/control-ui/native/notice-view.js";

type FakeNode = {
  tagName: string;
  className: string;
  textContent: string;
  type: string;
  children: FakeNode[];
  listeners: Record<string, Array<(ev: unknown) => unknown>>;
  append: (...nodes: FakeNode[]) => void;
  replaceChildren: (...nodes: FakeNode[]) => void;
  addEventListener: (event: string, cb: (ev: unknown) => unknown) => void;
};

function makeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tagName: tag.toUpperCase(),
    className: "",
    textContent: "",
    type: "",
    children: [],
    listeners: {},
    append(...nodes) {
      node.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      node.children = [...nodes];
    },
    addEventListener(event, cb) {
      (node.listeners[event] ??= []).push(cb);
    },
  };
  return node;
}

function findAll(root: FakeNode, pred: (n: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
  if (pred(root)) out.push(root);
  for (const child of root.children) findAll(child, pred, out);
  return out;
}

describe("native Control UI notice view", () => {
  it("registers squad-notice@1 during activate()", () => {
    const registerNoticeView = vi.fn(() => () => {});
    const host = {
      ui: {
        registerNavigation: vi.fn(() => () => {}),
        registerPanel: vi.fn(() => () => {}),
        registerAccessory: vi.fn(() => () => {}),
        registerWidget: vi.fn(() => () => {}),
        registerNoticeView,
      },
    } as unknown as ControlUiHost;

    const dispose = activate(host);
    expect(registerNoticeView).toHaveBeenCalledWith(expect.objectContaining({
      id: SQUAD_NOTICE_VIEW_ID,
      version: SQUAD_NOTICE_VIEW_VERSION,
      mount: expect.any(Function),
    }));
    dispose();
  });

  it("mounts host avatar, renders structured table/list/inline formatting safely, opens squad panel, and disposes cleanly", () => {
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: (tag: string) => makeNode(tag),
      createTextNode: (text: string) => ({ ...makeNode("#text"), textContent: text }),
    } as unknown as Document;

    try {
      const disposeAvatar = vi.fn();
      const mountAgentAvatar = vi.fn(() => ({ update: vi.fn(), dispose: disposeAvatar }));
      const openPanel = vi.fn();
      const host = {
        components: { mountAgentAvatar },
        ui: { openPanel },
      } as unknown as ControlUiHost;

      const container = makeNode("div");
      const controller = new AbortController();
      const view = mountNoticeView(
        container as unknown as HTMLElement,
        {
          signal: controller.signal,
          presented: true,
          props: {
            agentId: "lead",
            sessionKey: "agent:lead:main",
            messageId: "m1",
            noticeType: SQUAD_NOTICE_VIEW_ID,
            data: {
              version: 1,
              kind: "card",
              tone: "danger",
              status: "Blocked",
              title: "Pipeline 20261229-s1",
              squadId: "jobs",
              squadName: "Jobs Crew",
              memberId: "margaret",
              memberName: "Margaret",
              cardId: "card-1",
              sections: [
                {
                  blocks: [
                    { type: "paragraph", text: "Auth lost on `career-authenticated` — **2 roles** confirmed." },
                    {
                      type: "table",
                      headers: ["Company", "Role", "State"],
                      rows: [["Rise Technical", "Back End Developer", "confirmed"]],
                    },
                    { type: "list", ordered: false, items: ["Check `1Password` session", "Resume **pending** roles"] },
                  ],
                },
              ],
            },
          },
        },
        host,
      );

      const nodeText = (n: FakeNode): string =>
        n.textContent + n.children.map(nodeText).join("");
      expect(mountAgentAvatar).toHaveBeenCalledTimes(1);
      expect(findAll(container, (n) => n.className.includes("cs-native-notice__badge--danger"))[0]?.textContent).toBe("Blocked");
      expect(findAll(container, (n) => n.tagName === "TH").map((n) => n.textContent)).toEqual(["Company", "Role", "State"]);
      expect(findAll(container, (n) => n.tagName === "TD").map(nodeText)).toEqual(["Rise Technical", "Back End Developer", "confirmed"]);
      expect(findAll(container, (n) => n.tagName === "CODE").map((n) => n.textContent)).toEqual(["career-authenticated", "1Password"]);
      expect(findAll(container, (n) => n.tagName === "STRONG").map((n) => n.textContent)).toEqual(["2 roles", "pending"]);

      const openBtn = findAll(container, (n) => n.tagName === "BUTTON")[0]!;
      openBtn.listeners.click?.[0]?.({});
      expect(openPanel).toHaveBeenCalledWith("squad", { agentId: "lead", sessionKey: "agent:lead:main" });

      view.update({
        signal: controller.signal,
        presented: true,
        props: {
          agentId: "lead",
          sessionKey: "agent:lead:main",
          messageId: "m1",
          noticeType: SQUAD_NOTICE_VIEW_ID,
          data: { version: 1, kind: "gate", tone: "success", status: "Approved", title: "Publish" },
        },
      });
      expect(disposeAvatar).toHaveBeenCalledTimes(1);
      expect(findAll(container, (n) => n.className.includes("cs-native-notice__badge--success"))[0]?.textContent).toBe("Approved");

      view.dispose();
      expect(container.children).toEqual([]);
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
