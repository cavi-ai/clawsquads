// Gives a card in a project that isolates work its own git worktree and branch before Workboard runs it.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createKeyedMutex } from "../util/concurrency.js";
import { WORKTREES_DIR, type GitPort } from "../host/git-port.js";
import type { CardBranchPort } from "../ledger/ports/card-branches.js";
import type { LedgerStatus } from "../ledger/ledger-types.js";
import { listProjects, type SquadManifest, type SquadProject } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import { isInsideDir, type SquadCardSpec } from "./card-spec.js";
import type { createSquadCard, CreateSquadCardResult } from "./workboard-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { workboardPort, type WorkboardPort } from "../host/host-port.js";
import { fail, failureText, kebab } from "../values.js";

export type CardBranchLedger = CardBranchPort & LedgerStatus;
const worktreeCreations = createKeyedMutex();

/** The project that gives each card a worktree, when `workspacePath` is in one. */
export function isolatedProjectFor(manifest: SquadManifest, workspacePath: string | undefined): SquadProject | undefined {
  if (!workspacePath) return undefined;
  return listProjects(manifest).find((project) => project.isolate === "worktree" && isInsideDir(project.path, workspacePath));
}

function slug(text: string): string {
  return kebab(text).slice(0, 40).replace(/-+$/, "") || "card";
}

/** Named for the member and the task. A workflow step's card keeps one name when its run starts again. */
export function cardBranchName(spec: Pick<SquadCardSpec, "agentId" | "title" | "idempotencyKey">, random: () => string = randomUUID): string {
  const tail = spec.idempotencyKey
    ? createHash("sha256").update(spec.idempotencyKey).digest("hex").slice(0, 8)
    : random().replace(/-/g, "").slice(0, 8);
  return `squad/${spec.agentId}/${slug(spec.title)}-${tail}`;
}

export type CreateCardDeps = {
  run: ClawCommandRunner;
  create: typeof createSquadCard;
  callGateway?: GatewayRpcCaller;
  board?: WorkboardPort;
  git: GitPort;
  ledger?: CardBranchLedger;
  now?: () => number;
};

/** Creates a card. In a project that isolates work it runs in a new worktree on its own branch,
 * and the ledger keeps that branch for its review. */
export async function createCardInWorktree(deps: CreateCardDeps, manifest: SquadManifest, spec: SquadCardSpec): Promise<CreateSquadCardResult> {
  const workspace = spec.workspace;
  const project = isolatedProjectFor(manifest, workspace?.path);
  if (!project || !workspace) return deps.create(spec, deps.run, deps.callGateway);
  const { ledger } = deps;
  if (!ledger || ledger.unavailable) {
    return fail(`project ${project.id} gives each card its own branch, and the ledger that tracks branches is unavailable`);
  }
  // Another card's worktree is written by its member; the host starts no git command from inside one.
  const [projectDir, workspaceDir] = await Promise.all([fs.realpath(project.path), fs.realpath(workspace.path)]).catch(() => []);
  const workspaceStat = workspaceDir ? await fs.stat(workspaceDir).catch(() => undefined) : undefined;
  if (!projectDir || !workspaceDir || !workspaceStat?.isDirectory() || !isInsideDir(projectDir, workspaceDir)) {
    return fail(`project ${project.id}: the workspace must be an existing folder inside the project`);
  }
  const worktreesDir = path.join(projectDir, WORKTREES_DIR);
  if ((await fs.lstat(worktreesDir).catch(() => undefined))?.isSymbolicLink()) {
    return fail(`project ${project.id}: the worktrees folder must be inside the project and cannot be a link`);
  }
  if (isInsideDir(worktreesDir, workspaceDir)) {
    return fail(`project ${project.id}: a card cannot start inside another card's worktree; name a folder of the project itself`);
  }
  const checkout = await deps.git.checkout(projectDir);
  if (!checkout.ok) return fail(`project ${project.id}: ${failureText(checkout)}`);
  const { root, branch: base } = checkout.value;
  const prefix = path.relative(root, workspaceDir);
  const branch = cardBranchName(spec);
  const branchNote = `This card runs in its own git worktree on branch ${branch}. Stay on this branch: do not switch branches, merge, rebase or push. Leave your changes in this folder. They are committed for you after you complete the card, and a reviewer reads the diff against ${base}.`;
  const inWorktree = (dir: string): SquadCardSpec => ({ ...spec, notes: [spec.notes, branchNote].filter(Boolean).join("\n"), workspace: { kind: "dir", path: path.resolve(dir, prefix) } });

  const list = ledger.listCardBranches;
  const save = ledger.saveCardBranch;
  return worktreeCreations.runExclusive(JSON.stringify([root, branch]), async () => {
    // A discarded branch is gone with its worktree; the card starts over on a new one.
    const history = list({ squad: manifest.id, branch }).filter((row) => row.repo === root);
    const known = history.find((row) => row.state !== "discarded");
    if (known?.state === "discarding") return fail("Finish discarding this card's previous worktree before starting it again.");
    if (known?.state === "merged") return { ok: true, cardId: known.cardId };
    if (known) return deps.create(inWorktree(known.worktree), deps.run, deps.callGateway);

    const added = await deps.git.addCard({ repo: root, folder: projectDir, branch, base });
    if (!added.ok) return fail(`project ${project.id}: could not give the card its own worktree: ${failureText(added)}`);
    const { worktree } = added.value;
    const isolated = inWorktree(worktree);
    let created = await deps.create(isolated, deps.run, deps.callGateway);
    if (!created.ok && created.uncertain) {
      // Never replay the create or remove a checkout a worker may already be using.
      const board = await (deps.board ?? workboardPort(deps.run, deps.callGateway)).listCards(spec.boardId, { includeArchived: true });
      const matches = board.ok ? board.value.filter((card) => {
        const meta = card.metadata as { automation?: { workspace?: { path?: string }; idempotencyKey?: string } } | undefined;
        return card.agentId === spec.agentId && meta?.automation?.workspace?.path === isolated.workspace!.path &&
          (!spec.idempotencyKey || meta.automation.idempotencyKey === spec.idempotencyKey);
      }) : [];
      if (matches.length !== 1 || typeof matches[0]?.id !== "string") {
        return { ...created, errors: [`${failureText(created)}. Check Workboard before retrying. Kept worktree ${worktree}.`] };
      }
      created = { ok: true, cardId: matches[0].id };
    }
    if (created.ok && history.map((row) => row.cardId).includes(created.cardId)) {
      created = fail("This workflow card was discarded. Start a new workflow run to create a replacement.");
    }
    if (!created.ok) {
      await deps.git.card(added.value).remove();
      return created;
    }
    const at = (deps.now ?? Date.now)();
    save({
      cardId: created.cardId,
      squad: manifest.id,
      project: project.id,
      member: spec.agentId,
      title: spec.title,
      repo: root,
      branch,
      base,
      worktree,
      state: "open",
      comments: [],
      files: [],
      createdAt: at,
      updatedAt: at,
    });
    return created;
  });
}
