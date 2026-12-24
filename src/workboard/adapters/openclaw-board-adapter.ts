// Built-in BoardAdapter wrapping OpenClaw's Workboard plugin (gateway SDK or CLI).
import { workboardPort } from "../../host/host-port.js";
import type { BoardAdapter } from "../board-adapter.js";

export const openclawBoardAdapter: BoardAdapter = {
  id: "openclaw",
  label: "OpenClaw Workboard",
  description: "Stores cards in OpenClaw's Workboard plugin (best for Docker, Podman, or unsandboxed hosts).",
  capabilities: {
    cards: true,
    dispatch: true,
    approvalHolds: true,
    openshellCompatible: false,
    localOnly: true,
    attachments: true,
  },
  createPort: (ctx) => workboardPort(ctx.run, ctx.callGateway),
};
