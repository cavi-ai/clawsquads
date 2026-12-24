// Built-in BoardAdapter backed by ClawSquads' own durable internal board store.
import type { BoardAdapter } from "../board-adapter.js";
import { createInternalBoardPort } from "../internal-board-store.js";

export const internalBoardAdapter: BoardAdapter = {
  id: "internal",
  label: "ClawSquads Internal Board",
  description: "Stores cards locally in ClawSquads state and executes them via OpenClaw agent sessions (OpenShell-native, zero Workboard plugin dependency).",
  capabilities: {
    cards: true,
    dispatch: true,
    approvalHolds: true,
    openshellCompatible: true,
    localOnly: true,
    attachments: true,
  },
  createPort: (ctx) => createInternalBoardPort(ctx),
};
