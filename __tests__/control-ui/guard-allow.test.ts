import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runGuardAllow, type GuardAllowDeps } from "../../src/control-ui/guard-allow.js";
import { writeManifestAtomic } from "../../src/manifest/manifest-write.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

const REQUEST = { member: "dev", sandbox: "sb-dev", host: "example.com", port: 443, binary: "/usr/bin/curl" };

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-guard-allow-"));
  roots.push(root);
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "os-squad",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [{ id: "dev", role: "builder", domain: "code", openshellPolicy: { presets: ["github"] } }],
    sandbox: { enabled: true, backend: "openshell" },
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const manifestPath = path.join(root, "squad.json");
  await writeManifestAtomic(manifestPath, parsed.manifest);
  const registry = createStaticRegistry([{ id: "os-squad", path: manifestPath, manifest: parsed.manifest }]);
  const ledger = openLedger(path.join(root, "ledger.sqlite"));
  ledger.recordGuardDenials([{ ...REQUEST, at: 1_000, reason: "transparent_tcp_policy_denied" }]);
  const request = { ...REQUEST, denialId: ledger.listGuardDenials(["dev"], 0)[0]!.id };
  const execCalls: string[][] = [];
  const expireLive = vi.fn();
  const invalidateAgents = vi.fn();
  const actors: Array<string | undefined> = [];
  const deps = {
    registry,
    ledger,
    readHostConfig: () => ({}),
    run: async () => ({ code: 0, stderr: "", stdout: JSON.stringify({ containers: [{ containerName: "sb-dev", backendId: "openshell", sessionKey: "agent:dev:main", running: true }] }) }),
    exec: async (_file: string, argv: string[]) => {
      execCalls.push(argv);
      return { stdout: argv.includes("get") ? JSON.stringify({ policy: { version: 1 } }) : "", stderr: "" };
    },
    writeManifest: async (target: string, next: SquadManifest, change?: { actor?: string }) => {
      actors.push(change?.actor);
      await writeManifestAtomic(target, next);
    },
    expireLive,
    enforcement: { invalidateAgents },
  } as unknown as GuardAllowDeps;
  const written = async () => JSON.parse(await fs.readFile(manifestPath, "utf8")) as { specialists: Array<{ openshellPolicy?: { allowEndpoints?: unknown[] } }> };
  return { deps, manifest: parsed.manifest, registry, ledger, execCalls, expireLive, invalidateAgents, actors, written, request };
}

describe("an allow decided outside the tab", () => {
  it("once opens the endpoint on the running sandbox, records the decision and leaves the manifest as it was", async () => {
    const t = await setup();
    expect(await runGuardAllow(t.deps, t.manifest, { ...t.request, scope: "once" })).toEqual({ ok: true, scope: "once" });
    expect(t.execCalls).toEqual([["policy", "update", "sb-dev", "--binary", "/usr/bin/curl", "--add-endpoint", "example.com:443:read-only:rest:enforce", "--wait"]]);
    expect(t.ledger.listGuardDenials(["dev"], 0).map((row) => row.decision)).toEqual(["allowed-once"]);
    expect((await t.written()).specialists[0]!.openshellPolicy?.allowEndpoints).toBeUndefined();
    expect(t.expireLive).toHaveBeenCalledTimes(1);
    expect(t.registry.invalidations).toBe(0);
    expect(t.invalidateAgents).not.toHaveBeenCalled();
  });

  it("always writes the endpoint into the member's policy as a prompt decision and has the member's sessions take the new policy", async () => {
    const t = await setup();
    expect(await runGuardAllow(t.deps, t.manifest, { ...t.request, scope: "always" })).toMatchObject({ ok: true, scope: "always" });
    expect((await t.written()).specialists[0]!.openshellPolicy?.allowEndpoints).toEqual([
      { host: "example.com", binaries: ["/usr/bin/curl"], port: 443, protocol: "rest", access: "read-only" },
    ]);
    expect(t.actors).toEqual(["prompt"]);
    expect(t.ledger.listGuardDenials(["dev"], 0).map((row) => row.decision)).toEqual(["allowed-always"]);
    expect(t.registry.invalidations).toBe(1);
    expect(t.invalidateAgents).toHaveBeenCalledWith(["dev"]);
  });

  it("changes nothing for a connection OpenShell never refused", async () => {
    const t = await setup();
    const result = await runGuardAllow(t.deps, t.manifest, { ...t.request, host: "other.example.com", scope: "always" });
    expect(result).toEqual({ ok: false, errors: ["This blocked connection changed after the approval was requested."] });
    expect(t.execCalls).toEqual([]);
    expect(t.expireLive).not.toHaveBeenCalled();
    expect(t.registry.invalidations).toBe(0);
  });

  it("rejects a prompt replay after a separate approval has decided the denial", async () => {
    const t = await setup();
    t.ledger.decideGuardDenials(REQUEST, "allowed-once", 1_500);
    expect(await runGuardAllow(t.deps, t.manifest, { ...t.request, scope: "always" })).toMatchObject({ ok: false });
    expect(t.execCalls).toEqual([]);
    expect(t.actors).toEqual([]);
  });
});
