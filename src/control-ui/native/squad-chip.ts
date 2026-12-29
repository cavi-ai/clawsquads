import type { ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";

import type { SquadPayload } from "./payloads.js";
import { el, applyThemeTokens } from "./dom.js";

export function mountSquadChip(
  container: HTMLElement,
  initialCtx: ControlUiViewContext<{ agentId?: string; sessionKey?: string }>,
) {
  let ctx = initialCtx;
  let runSeq = 0;
  let disposed = false;
  const chip = el("button", "cs-native-header-chip");
  chip.type = "button";
  chip.hidden = true;
  container.append(chip);

  chip.addEventListener("click", () => {
    const target = ctx.props.sessionKey
      ? {
          sessionKey: ctx.props.sessionKey,
          ...(ctx.props.agentId ? { agentId: ctx.props.agentId } : {}),
        }
      : undefined;
    ctx.host.ui.openPanel("squad", target);
  });

  const load = async () => {
    const seq = ++runSeq;
    chip.hidden = true;
    try {
      const result = await ctx.host.request<{ matched: boolean; squad: Pick<SquadPayload, "name" | "skin"> | null }>("clawsquads.squad.forSession", {
        ...(ctx.props.agentId ? { agentId: ctx.props.agentId } : {}),
        ...(ctx.props.sessionKey ? { sessionKey: ctx.props.sessionKey } : {}),
        headerOnly: true,
      });
      if (disposed || seq !== runSeq || ctx.signal.aborted) return;
      if (result?.matched && result.squad) {
        applyThemeTokens(chip, result.squad.skin);
        chip.textContent = `Squad · ${result.squad.name}`;
        chip.hidden = false;
      } else {
        chip.hidden = true;
      }
    } catch {
      if (!disposed && seq === runSeq) chip.hidden = true;
    }
  };

  void load();

  return {
    update(nextCtx: ControlUiViewContext<{ agentId?: string; sessionKey?: string }>) {
      const changed =
        nextCtx.props.sessionKey !== ctx.props.sessionKey || nextCtx.props.agentId !== ctx.props.agentId;
      ctx = nextCtx;
      if (changed) void load();
    },
    dispose() {
      disposed = true;
      chip.remove();
    },
  };
}
