import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import { activate } from "../../src/control-ui/native/entry.js";
import { mountNoticeView, SQUAD_NOTICE_VIEW_ID, SQUAD_NOTICE_VIEW_VERSION } from "../../src/control-ui/native/notice-view.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("native Control UI notice view", () => {
  it("registers ClawSquads navigation, the Squad panel and squad-notice@1 during activate()", () => {
    const unregisterNavigation = vi.fn();
    const registerNavigation = vi.fn(() => unregisterNavigation);
    const registerPanel = vi.fn(() => () => {});
    const registerNoticeView = vi.fn(() => () => {});
    const host = {
      ui: {
        registerNavigation,
        registerPanel,
        registerAccessory: vi.fn(() => () => {}),
        registerWidget: vi.fn(() => () => {}),
        registerNoticeView,
      },
    } as unknown as ControlUiHost;

    const dispose = activate(host);
    expect(registerNavigation).toHaveBeenCalledExactlyOnceWith({
      id: "clawsquads", label: "ClawSquads", page: { id: "clawsquads" },
    });
    expect(registerPanel).toHaveBeenCalledExactlyOnceWith({
      id: "squad", label: "Squad", mount: expect.any(Function),
    });
    expect(registerNoticeView).toHaveBeenCalledWith(expect.objectContaining({
      id: SQUAD_NOTICE_VIEW_ID,
      version: SQUAD_NOTICE_VIEW_VERSION,
      mount: expect.any(Function),
    }));
    dispose();
    expect(unregisterNavigation).toHaveBeenCalledOnce();
  });

  it("mounts host avatar, renders structured table/list/inline formatting safely, opens squad panel, and disposes cleanly", () => {
    const { document } = parseHTML("<html><body></body></html>");
    vi.stubGlobal("document", document);
    const disposeAvatar = vi.fn();
    const mountAgentAvatar = vi.fn(() => ({ update: vi.fn(), dispose: disposeAvatar }));
    const openPanel = vi.fn();
    const host = {
      components: { mountAgentAvatar },
      ui: { openPanel },
    } as unknown as ControlUiHost;

    const container = document.body;
    const controller = new AbortController();
    const view = mountNoticeView(
      container,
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

    expect(mountAgentAvatar).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".cs-native-notice__badge--danger")?.textContent).toBe("Blocked");
    expect([...container.querySelectorAll("th")].map((n) => n.textContent)).toEqual(["Company", "Role", "State"]);
    expect([...container.querySelectorAll("td")].map((n) => n.textContent)).toEqual(["Rise Technical", "Back End Developer", "confirmed"]);
    expect([...container.querySelectorAll("code")].map((n) => n.textContent)).toEqual(["career-authenticated", "1Password"]);
    expect([...container.querySelectorAll("strong")].map((n) => n.textContent)).toEqual(["2 roles", "pending"]);

    container.querySelector("button")!.click();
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
    expect(container.querySelector(".cs-native-notice__badge--success")?.textContent).toBe("Approved");

    view.dispose();
    expect(container.children).toHaveLength(0);
  });
});
