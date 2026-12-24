import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createAgentsAddRunner } from "../../src/runners/agents-add-runner.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import type { SquadAgentAction } from "../../src/squad/lifecycle/squad-plan.js";

const roots: string[] = [];
async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-agents-add-")));
  roots.push(root);
  return root;
}
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

const ok = (stdout = "{}"): ClawCommandResult => ({ code: 0, stdout, stderr: "" });

function action(workspace: string, extra: Partial<SquadAgentAction> = {}): SquadAgentAction {
  return { kind: "agent", agentId: "member-one", tier: "coordinator", workspace, soul: "# member-one\n", ...extra };
}

describe("createAgentsAddRunner", () => {
  it("seeds SOUL.md, then runs agents add with the workspace and model, then sets the identity", async () => {
    const workspace = path.join(await tempRoot(), "member-one");
    const calls: string[][] = [];
    const add = createAgentsAddRunner(
      async (args) => {
        calls.push(args);
        if (args[1] === "add") {
          // The host only sees the seed once the add runs, so SOUL.md must already be there.
          await expect(fs.readFile(path.join(workspace, "SOUL.md"), "utf8")).resolves.toBe("# member-one\n");
        }
        return ok();
      },
      () => action(workspace, { model: "acme/one", identity: { name: "Ada", emoji: "🦉" } }),
    );
    await expect(add({ id: "member-one", workspace })).resolves.toEqual({ ok: true });
    expect(calls).toEqual([
      ["agents", "add", "member-one", "--non-interactive", "--workspace", workspace, "--model", "acme/one", "--json"],
      ["agents", "set-identity", "--agent", "member-one", "--name", "Ada", "--emoji", "🦉", "--json"],
    ]);
  });

  it("never runs set-identity for a member with no identity", async () => {
    const workspace = path.join(await tempRoot(), "member-one");
    const calls: string[][] = [];
    const add = createAgentsAddRunner(async (args) => (calls.push(args), ok()), () => action(workspace));
    await add({ id: "member-one", workspace });
    expect(calls.map((args) => args[1])).toEqual(["add"]);
  });

  it("adopts an existing workspace without touching a file already there", async () => {
    const workspace = path.join(await tempRoot(), "member-one");
    await fs.mkdir(workspace, { recursive: true });
    await fs.writeFile(path.join(workspace, "SOUL.md"), "operator edit\n");
    const add = createAgentsAddRunner(async () => ok(), () => action(workspace));
    await expect(add({ id: "member-one", workspace, adoptExistingWorkspace: true })).resolves.toEqual({ ok: true });
    await expect(fs.readFile(path.join(workspace, "SOUL.md"), "utf8")).resolves.toBe("operator edit\n");
  });

  it("copies a file avatar into the workspace at the identity path", async () => {
    const root = await tempRoot();
    const workspace = path.join(root, "member-one");
    await fs.writeFile(path.join(root, "ada.png"), "fake-png-bytes");
    const add = createAgentsAddRunner(async () => ok(), () =>
      action(workspace, {
        avatarFile: { sourcePath: path.join(root, "ada.png"), workspacePath: "avatars/avatar.png" },
        identity: { avatar: "avatars/avatar.png" },
      }),
    );
    await add({ id: "member-one", workspace });
    await expect(fs.readFile(path.join(workspace, "avatars", "avatar.png"), "utf8")).resolves.toBe("fake-png-bytes");
  });

  it("names an adopt in the host's error and stops before set-identity", async () => {
    const workspace = path.join(await tempRoot(), "member-one");
    const calls: string[][] = [];
    const add = createAgentsAddRunner(
      async (args) => (calls.push(args), { code: 1, stdout: "", stderr: '{"error":{"message":"Agent \\"member-one\\" already exists."}}' }),
      () => action(workspace, { identity: { name: "Ada" } }),
    );
    await expect(add({ id: "member-one", workspace, adoptExistingWorkspace: true })).resolves.toEqual({
      ok: false,
      errors: ['adopting "member-one" over its existing workspace failed: Agent "member-one" already exists.'],
    });
    expect(calls).toHaveLength(1);
  });

  it("reports an identity failure as such once the agent exists", async () => {
    const workspace = path.join(await tempRoot(), "member-one");
    const add = createAgentsAddRunner(
      async (args) => (args[1] === "set-identity" ? { code: 1, stdout: "", stderr: "bad avatar" } : ok()),
      () => action(workspace, { identity: { avatar: "data:image/png;base64,aGk=" } }),
    );
    await expect(add({ id: "member-one", workspace })).resolves.toEqual({
      ok: false,
      errors: ['agent "member-one" was created, but setting its identity failed: bad avatar'],
    });
  });

  it("refuses a member it has no plan for, without running anything", async () => {
    const calls: string[][] = [];
    const add = createAgentsAddRunner(async (args) => (calls.push(args), ok()), () => undefined);
    await expect(add({ id: "ghost", workspace: "/nowhere" })).resolves.toEqual({ ok: false, errors: ['no agent plan for "ghost"'] });
    expect(calls).toEqual([]);
  });
});
