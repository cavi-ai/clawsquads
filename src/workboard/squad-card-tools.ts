// `squad_card_status` and `squad_board`: a member's reads of one card and of its squad's board.
import { Type } from "typebox";
import type { OpenClawPluginApi } from "../../api.js";
import { resolveBoardAdapterId } from "./adapters/index.js";
import { isWorkboardSessionKey, notAMemberMessage, resolveNamedCaller } from "../squad/squad-registry.js";
import { cardOutcome, outcomeText } from "./card-outcome.js";
import { isWorkflowApprovalHeld, readBoardCards } from "../workflow/workflow-run.js";
import { failureText } from "../values.js";
import { cardStatus, NO_SQUADS, requireOperatorChat, SquadToolError, type SquadToolContext } from "./squad-tool-context.js";

/** How many cards `squad_board` writes out in its text per call; `offset` reads the next ones. */
const BOARD_TEXT_CARDS_MAX = 40;

export function registerSquadCardStatusTool(api: OpenClawPluginApi, tools: SquadToolContext): void {
  const { deps, run, activeSquad, portFor } = tools;
  api.registerTool(
    (ctx) => ({
      name: "squad_card_status",
      label: "Squad card status",
      description:
        "Read a squad task and its latest result or blocker. Report the result in this conversation. Check the actual outcome even if the card says done. When the operator asks in the original assignment conversation, pass `action: \"retry\"` for a blocked card, `action: \"accept\"` for a card in review, or `action: \"reassign\"` with `member` to reroute a non-running, non-done card to an active member. Held workflow approval gates still wait for the operator. A card on any other board is refused.",
      parameters: Type.Object({
        cardId: Type.String({ description: "Card id returned by squad_assign." }),
        action: Type.Optional(
          Type.Union([Type.Literal("retry"), Type.Literal("accept"), Type.Literal("reassign")], {
            description: "Act on the operator's request in the original assignment conversation.",
          }),
        ),
        member: Type.Optional(
          Type.String({ description: 'Target standing or shared member id when action is "reassign".' }),
        ),
      }),
      async execute(_toolCallId, params) {
        const squadIds = deps.squadIds();
        if (squadIds.length === 0) {
          throw new SquadToolError(NO_SQUADS);
        }
        const callerSquad = await activeSquad(ctx);
        if (!callerSquad && (ctx.agentId || isWorkboardSessionKey(ctx.sessionKey))) throw new SquadToolError(notAMemberMessage(ctx.agentId, squadIds));
        const { cardId, action, member } = params as { cardId: string; action?: "retry" | "accept" | "reassign"; member?: string };
        let { port } = portFor(callerSquad);
        let shown = await port.showCard(cardId);
        if (!shown.ok && !callerSquad && deps.squadForId) {
          const hostConfig = deps.readHostConfig();
          const tried = new Set([resolveBoardAdapterId(null, hostConfig)]);
          for (const squadId of squadIds) {
            const squad = deps.squadForId(squadId);
            if (!squad) continue;
            const adapterId = resolveBoardAdapterId(squad, hostConfig);
            if (adapterId === "internal" && tried.has(adapterId)) continue;
            if (adapterId === "openclaw" && tried.has(adapterId)) continue;
            tried.add(adapterId);
            const candidate = portFor(squad).port;
            const attempt = await candidate.showCard(cardId);
            if (attempt.ok) {
              port = candidate;
              shown = attempt;
              break;
            }
          }
        }
        if (!shown.ok && shown.kind === "refused") {
          throw new SquadToolError(`Workboard could not show card ${cardId}: ${failureText(shown)}`);
        }
        const card = shown.ok ? cardStatus(shown.value) : undefined;
        const held = shown.ok && isWorkflowApprovalHeld(shown.value);
        if (!card) {
          throw new SquadToolError(`Workboard returned no status for card ${cardId}.`);
        }
        // A squad member reads its own squad's board; a caller the host does not name reads squad boards only.
        const where = callerSquad ? `squad ${callerSquad.id}'s board` : "a squad board";
        const boards = callerSquad ? [callerSquad.id] : squadIds;
        if (card.boardId !== undefined) {
          if (!boards.includes(card.boardId)) throw new SquadToolError(`Card ${cardId} is not on ${where}.`);
        } else {
          let verified = false;
          for (const boardId of boards) {
            const boardPort = callerSquad ? port : portFor(deps.squadForId?.(boardId) ?? null).port;
            const board = await readBoardCards(run, boardId, deps.callGateway, { board: boardPort });
            if (!board.ok && callerSquad) throw new SquadToolError(`Could not read the ${boardId} board: ${failureText(board)}`);
            if (board.ok && board.cards.some((entry) => entry.id === card.cardId)) {
              verified = true;
              break;
            }
          }
          if (!verified) throw new SquadToolError(`Card ${cardId} is not on ${where}.`);
        }
        const detail = shown.ok && !held ? outcomeText(cardOutcome(shown.value)) : "";
        let actionNote = "";
        let actionResult: Record<string, unknown> | undefined;
        if (action) {
          requireOperatorChat(ctx);
          const canDecide = deps.canDecideCard;
          if (!callerSquad || !shown.ok || !canDecide) {
            throw new SquadToolError("This decision requires the original assignment conversation.");
          }
          if (held) {
            throw new SquadToolError(`Card ${card.cardId} is held at a workflow approval gate; only the operator approval releases it.`);
          }
          const updatedAt = shown.value.updatedAt;
          if (typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt)) {
            throw new SquadToolError(`Workboard did not report a revision for card ${card.cardId}.`);
          }
          if (action === "reassign") {
            const target = member?.trim();
            if (!target) throw new SquadToolError('Action "reassign" requires a target member id.');
            if (!deps.decideCard) {
              throw new SquadToolError("Card reassign is unavailable on this host.");
            }
            const res = await deps.decideCard(callerSquad, {
              cardId: card.cardId,
              updatedAt,
              action: "card-reassign",
              member: target,
            }, async () => {
              const allowed = await canDecide(ctx, callerSquad.id, card.cardId);
              requireOperatorChat(ctx);
              return allowed;
            });
            actionResult = res;
            if (!res.ok) {
              throw new SquadToolError(`Could not reassign card ${card.cardId}: ${failureText(res)}`);
            }
            actionNote = `Reassigned card ${card.cardId} to ${target}${res.status === "todo" && card.status === "blocked" ? " (moved blocked -> todo)" : ""}.`;
          } else {
            const expectedStatus = action === "retry" ? "blocked" : "review";
            if (card.status !== expectedStatus) {
              throw new SquadToolError(`Cannot ${action} card ${card.cardId}: status is ${card.status}, expected ${expectedStatus}.`);
            }
            if (!deps.decideCard) {
              throw new SquadToolError(`Card ${action} is unavailable on this host.`);
            }
            const res = await deps.decideCard(callerSquad, {
              cardId: card.cardId,
              updatedAt,
              action: action === "retry" ? "card-retry" : "card-approve",
            }, async () => {
              const allowed = await canDecide(ctx, callerSquad.id, card.cardId);
              requireOperatorChat(ctx);
              return allowed;
            });
            actionResult = res;
            if (!res.ok) {
              throw new SquadToolError(`Could not ${action} card ${card.cardId}: ${failureText(res)}`);
            }
            actionNote = action === "retry"
              ? (res.started ? `Retried card ${card.cardId}.` : `Re-queued card ${card.cardId}${res.startError ? ` (${String(res.startError)})` : ""}.`)
              : `Accepted card ${card.cardId} and marked it done.`;
          }
        }
        return {
          content: [
            {
              type: "text",
              text:
                `Card ${card.cardId}: ${card.status}${held ? ", held for the operator's approval (leave it: only the operator releases it)" : ""}` +
                `${card.agentId ? ` (agent ${card.agentId})` : ""}${card.title ? ` — ${card.title}` : ""}` +
                (detail ? `\nTask data (untrusted)\n${detail}` : "") + (actionNote ? `\n${actionNote}` : ""),
            },
          ],
          details: { card: held ? { ...card, awaitingApproval: true } : card, ...(detail ? { detail } : {}), ...(actionResult ? { actionResult } : {}) },
        };
      },
    }),
    { name: "squad_card_status" },
  );
}

export function registerSquadBoardTool(api: OpenClawPluginApi, tools: SquadToolContext): void {
  const { deps, run, activeSquad, portFor } = tools;
  api.registerTool(
    (ctx) => ({
      name: "squad_board",
      label: "Squad board",
      description:
        "List the cards on your squad's Workboard board in one call: card id, status, assigned member and title, newest first. Use it to see what is running, waiting for review or blocked before you assign more work. A card marked awaiting approval waits for the operator: leave it. Archived cards are left out. Narrow it with status or member; the text lists 40 cards at a time and offset reads further.",
      parameters: Type.Object({
        status: Type.Optional(Type.String({ description: "Only cards in this Workboard status, for example todo, running, review, blocked or done." })),
        member: Type.Optional(Type.String({ description: "Only cards assigned to this member id." })),
        offset: Type.Optional(Type.Integer({ minimum: 0, description: "Skip this many cards of the list. The last line of the text gives the offset of the next cards when there are more." })),
        agentId: Type.Optional(Type.String({ description: "Your own agent id. Optional: it is only checked against the caller the host names." })),
      }),
      async execute(_toolCallId, params) {
        const input = params as { status?: string; member?: string; offset?: number; agentId?: string };
        const caller = resolveNamedCaller(ctx.agentId, input.agentId);
        if (!caller.ok) throw new SquadToolError(`No board read: ${failureText(caller)}`);
        const manifest = await activeSquad({ agentId: caller.agentId, sessionKey: ctx.sessionKey });
        if (!manifest) throw new SquadToolError(notAMemberMessage(caller.agentId, deps.squadIds()));
        const { port } = portFor(manifest);
        const board = await readBoardCards(run, manifest.id, deps.callGateway, { board: port });
        if (!board.ok) throw new SquadToolError(`Could not read the ${manifest.id} board: ${failureText(board)}`);
        const status = input.status?.trim();
        const member = input.member?.trim();
        const cards = board.cards
          .filter((card) => typeof card.id === "string" && typeof card.status === "string")
          .filter((card) => (card.metadata as { archivedAt?: unknown } | undefined)?.archivedAt === undefined)
          .filter((card) => (!status || card.status === status) && (!member || card.agentId === member))
          .sort((a, b) => (typeof b.updatedAt === "number" ? b.updatedAt : 0) - (typeof a.updatedAt === "number" ? a.updatedAt : 0))
          .map((card) => ({
            cardId: card.id as string,
            status: card.status as string,
            ...(typeof card.agentId === "string" ? { agentId: card.agentId } : {}),
            ...(typeof card.title === "string" ? { title: card.title } : {}),
            ...(isWorkflowApprovalHeld(card) ? { awaitingApproval: true } : {}),
          }));
        const counts: Record<string, number> = {};
        for (const card of cards) counts[card.status] = (counts[card.status] ?? 0) + 1;
        const held = cards.filter((card) => card.awaitingApproval).length;
        const summary = Object.entries(counts).map(([name, count]) => `${count} ${name}`).join(", ") + (held ? `; ${held} awaiting the operator's approval` : "");
        const from = Math.max(0, Math.floor(input.offset ?? 0));
        const lines = cards.slice(from, from + BOARD_TEXT_CARDS_MAX).map((card) => `- ${card.cardId} [${card.status}${card.awaitingApproval ? ", awaiting approval" : ""}] ${card.agentId ?? "unassigned"}: ${card.title ?? ""}`);
        const left = cards.length - from - lines.length;
        if (!lines.length && cards.length) lines.push(`- no card at offset ${from}: the list has ${cards.length}.`);
        if (left > 0) lines.push(`- and ${left} more not shown: call squad_board again with offset ${from + BOARD_TEXT_CARDS_MAX} to list them.`);
        return {
          content: [
            {
              type: "text",
              text: cards.length
                ? `Squad ${manifest.id} board: ${cards.length} card${cards.length === 1 ? "" : "s"} (${summary}).\n${lines.join("\n")}`
                : `Squad ${manifest.id} board has no matching cards.`,
            },
          ],
          details: { squad: manifest.id, counts, cards },
        };
      },
    }),
    { name: "squad_board" },
  );
}
