// The panel's action handler on a fake host: one squad, a recording runner, and the deps each action reads.
import { vi } from "vitest";
import type { PanelActionDeps } from "../../src/control-ui/panel/panel-actions.js";
import { type SquadManifest, parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import type { SetMemberIdentityResult } from "../../src/runners/identity-set.js";

export function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one" },
    specialists: [{ id: "member-two", domain: "delivery" }],
    ephemerals: [{ id: "scout", purpose: "read-only survey" }],
    workflows: [
      {
        id: "wf1",
        steps: [
          { id: "plan", title: "Plan the launch", runner: "member-two" },
          { id: "gather", title: "Gather intel", runner: "scout", needs: ["plan"] },
          { id: "build", title: "Build it", runner: "member-one", needs: ["plan"] },
          { id: "review", title: "Review it", runner: "member-two", needs: ["build"] },
        ],
      },
    ],
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

export const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });

export const fail = (stdout: string, stderr = ""): ClawCommandResult => ({ code: 1, stdout, stderr });

export const ledgerRoots: string[] = [];

export function harness(overrides: Partial<PanelActionDeps> = {}, m: SquadManifest | null = manifest()) {
  const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(ok("{}"));
  const identitySet = vi.fn(async (): Promise<SetMemberIdentityResult> => ({
    ok: true,
    manifest: m ?? manifest(),
    host: "skipped: not provisioned",
  }));
  const createCard = vi.fn(async () => ({ ok: true as const, cardId: "card-1" }));
  const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: "card-1" }));
  const upsertBoard = vi.fn(async () => ({ ok: true as const, board: { id: "squad-alpha", name: "Squad Alpha" } }));
  const mkdir = vi.fn(async (dir: string) => dir);
  const writeNewFile = vi.fn(async () => undefined);
  const getLiveCards = vi.fn(async () => [] as { id: string; title: string; status: string }[]);
  const deps: PanelActionDeps = {
    run,
    getManifest: () => m,
    manifestPath: "/s/squad.json",
    identitySet,
    createCard,
    createLinkedCard,
    upsertBoard,
    mkdir,
    writeNewFile,
    getLiveCards,
    ...overrides,
  };
  return {
    deps,
    run: deps.run,
    identitySet: deps.identitySet,
    createCard: deps.createCard,
    createLinkedCard: deps.createLinkedCard,
    upsertBoard: deps.upsertBoard,
    mkdir: deps.mkdir,
    writeNewFile: deps.writeNewFile,
    getLiveCards: deps.getLiveCards,
  };
}

/** Builds a `PanelActionDeps` from just the two deps a workflow-start test usually varies, with
 * everything else defaulted the way `harness()` does. */
export function deps(run: PanelActionDeps["run"], createLinkedCard: PanelActionDeps["createLinkedCard"]): PanelActionDeps {
  return harness({ run, createLinkedCard }).deps;
}

/** Wraps `card` as a `workboard list` document carrying it — the fixture shape a fake `run` returns
 * for `["workboard", "list", ...]` in the workflow-start tests. */
export function boardList(...cards: Record<string, unknown>[]): ClawCommandResult {
  return ok(JSON.stringify({ cards }));
}
