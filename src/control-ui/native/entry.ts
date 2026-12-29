import type { ControlUiHost, ControlUiPlugin } from "openclaw/plugin-sdk/control-ui";

import { mountSquadPanel } from "./squad-panel.js";
import { mountSquadChip } from "./squad-chip.js";
import { mountOverviewWidget } from "./overview-widget.js";
import { mountWorkflowWidget } from "./workflow-widget.js";
import { mountNoticeView, SQUAD_NOTICE_VIEW_ID, SQUAD_NOTICE_VIEW_VERSION } from "./notice-view.js";

export function activate(host: ControlUiHost) {
  const disposers = [
    host.ui.registerPanel({
      id: "squad",
      label: "Squad",
      icon: "users",
      mount: (container, ctx) => mountSquadPanel(container, ctx),
    }),
    host.ui.registerAccessory({
      id: "squad-chip",
      placement: "session-header",
      mount: (container, ctx) => mountSquadChip(container, ctx),
    }),
    host.ui.registerWidget({
      id: "squad-overview",
      label: "Squad overview",
      mount: (container, ctx) => mountOverviewWidget(container, ctx),
    }),
    host.ui.registerWidget({
      id: "workflow-dag",
      label: "Workflow DAG",
      mount: (container, ctx) => mountWorkflowWidget(container, ctx),
    }),
    ...(typeof host.ui.registerNoticeView === "function"
      ? [
          host.ui.registerNoticeView({
            id: SQUAD_NOTICE_VIEW_ID,
            version: SQUAD_NOTICE_VIEW_VERSION,
            mount: (container, ctx) => mountNoticeView(container, ctx, host),
          }),
        ]
      : []),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

const clawsquadsControlUi: ControlUiPlugin = {
  id: "clawsquads",
  activate,
};

export default clawsquadsControlUi;
