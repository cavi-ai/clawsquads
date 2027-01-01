import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { openLedger } from "../src/ledger/store.js";

const run = promisify(execFile);
const PROJECT = path.resolve(__dirname, "..");
const INSTALLER = path.join(PROJECT, "bin", "install-local");
const roots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-install-")));
  roots.push(root);
  return root;
}

/** A dev checkout in miniature: the runtime surface plus the things that must not ship. */
async function fakeCheckout(root: string): Promise<string> {
  const src = path.join(root, "checkout");
  await fs.mkdir(path.join(src, "dist", "src"), { recursive: true });
  await fs.writeFile(path.join(src, "dist", "index.js"), "export default {};\n");
  await fs.mkdir(path.join(src, "dist", "control-ui"), { recursive: true });
  await fs.writeFile(path.join(src, "dist", "control-ui", "index.js"), "export default { id: 'clawsquads', activate() {} };\n");
  await fs.writeFile(path.join(src, "dist", "control-ui", "index.css"), ".cs-native-root {}\n");
  await fs.writeFile(path.join(src, "dist", "src", "cli.js"), "export {};\n");
  await fs.writeFile(path.join(src, "openclaw.plugin.json"), JSON.stringify({ id: "clawsquads" }));
  await fs.writeFile(
    path.join(src, "package.json"),
    JSON.stringify({
      name: "@cavi-ai/clawsquads",
      version: "0.0.0",
      private: true,
      // The host supplies openclaw at runtime (its plugin-sdk alias); the stage must never vendor it.
      peerDependencies: { openclaw: ">=2026.9.2" },
      devDependencies: { openclaw: "2026.9.2", vitest: "4.1.7" },
      scripts: { build: "tsc" },
    }),
  );
  await fs.mkdir(path.join(src, "assets"), { recursive: true });
  await fs.writeFile(path.join(src, "assets", "clawsquads-pincer.svg"), "<svg></svg>\n");
  await fs.mkdir(path.join(src, "scripts"), { recursive: true });
  await fs.copyFile(path.resolve(__dirname, "..", "scripts", "runtime-surface.json"), path.join(src, "scripts", "runtime-surface.json"));
  await fs.mkdir(path.join(src, "presets"), { recursive: true });
  await fs.writeFile(path.join(src, "presets", "media-production.json"), "{}\n");
  await fs.mkdir(path.join(src, "skins"), { recursive: true });
  await fs.writeFile(path.join(src, "skins", "arcade.json"), "{}\n");
  // A plugin-shipped skill only becomes a slash command if its directory reaches the install.
  await fs.mkdir(path.join(src, "skills", "build-a-team"), { recursive: true });
  await fs.writeFile(path.join(src, "skills", "build-a-team", "SKILL.md"), "---\nname: build-a-team\n---\n");
  await fs.mkdir(path.join(src, "skills-operator", "apply-squad"), { recursive: true });
  await fs.writeFile(path.join(src, "skills-operator", "apply-squad", "SKILL.md"), "---\nname: apply-squad\n---\n");
  await fs.mkdir(path.join(src, "templates", "builder"), { recursive: true });
  await fs.writeFile(path.join(src, "templates", "builder", "CLAW.md"), "---\n{}\n---\n");
  await fs.mkdir(path.join(src, "dashboards"), { recursive: true });
  await fs.writeFile(path.join(src, "dashboards", "overview.json"), "{}\n");
  await fs.mkdir(path.join(src, "docs"), { recursive: true });
  await fs.writeFile(path.join(src, "docs", "principles.md"), "# Canonical principles\n");
  await fs.writeFile(path.join(src, "LICENSE"), "MIT\n");
  await fs.writeFile(path.join(src, "README.md"), "# x\n");
  // Must not be staged: sources, tests, and a pnpm store the host's boundary scan refuses.
  await fs.mkdir(path.join(src, "src"), { recursive: true });
  await fs.writeFile(path.join(src, "src", "cli.ts"), "export {};\n");
  await fs.mkdir(path.join(src, "__tests__"), { recursive: true });
  await fs.writeFile(path.join(src, "__tests__", "x.test.ts"), "");
  await fs.mkdir(path.join(src, "node_modules", ".pnpm", "junk"), { recursive: true });
  return src;
}

afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

describe("bin/install-local --stage-only", () => {
  // Runs the real bin/install-local (an npm --omit=dev install into the stage): seconds on a
  // loaded CI runner, so the default 5 s test timeout is not enough.
  it("stages exactly the runtime surface, with no sources, tests, or pnpm store", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const src = await fakeCheckout(root);
    const stage = path.join(root, "stage");
    await run("bash", [INSTALLER, "--stage-only", stage, "--source", src, "--no-build"]);

    const staged = (await fs.readdir(stage)).filter((name) => !name.startsWith(".")).sort();
    expect(staged).toEqual(
      expect.arrayContaining(["LICENSE", "README.md", "assets", "dist", "docs", "openclaw.plugin.json", "package.json", "presets", "skins", "skills", "skills-operator", "templates", "dashboards"]),
    );
    expect(staged).not.toContain("src");
    expect(staged).not.toContain("__tests__");
    await expect(fs.stat(path.join(stage, "assets", "clawsquads-pincer.svg"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(stage, "docs", "principles.md"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(stage, "dist", "src", "cli.js"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(stage, "dist", "control-ui", "index.js"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(stage, "dist", "control-ui", "index.css"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(stage, "presets", "media-production.json"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(stage, "skins", "arcade.json"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(stage, "dashboards", "overview.json"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(stage, "templates", "builder", "CLAW.md"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(stage, "node_modules", ".pnpm"))).rejects.toThrow();
    await expect(fs.stat(path.join(stage, "node_modules", "openclaw"))).rejects.toThrow();
    const stagedPkg = JSON.parse(await fs.readFile(path.join(stage, "package.json"), "utf8"));
    expect(stagedPkg.devDependencies).toBeUndefined();
    expect(stagedPkg.scripts).toBeUndefined();
    expect(stagedPkg.peerDependencies).toEqual({ openclaw: ">=2026.9.2" });
  });

  it("re-stages a rebuilt dist without reinstalling unchanged dependencies", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const src = await fakeCheckout(root);
    const stage = path.join(root, "stage");
    await run("bash", [INSTALLER, "--stage-only", stage, "--source", src, "--no-build"]);
    const firstSignature = await fs.readFile(path.join(stage, ".dep-signature"), "utf8");

    await fs.writeFile(path.join(src, "dist", "index.js"), "export default { rebuilt: true };\n");
    const { stdout } = await run("bash", [INSTALLER, "--stage-only", stage, "--source", src, "--no-build"]);

    expect(await fs.readFile(path.join(stage, "dist", "index.js"), "utf8")).toContain("rebuilt");
    expect(await fs.readFile(path.join(stage, ".dep-signature"), "utf8")).toBe(firstSignature);
    expect(stdout).toContain("dependencies unchanged");
  });

  it("stages from a bare relative checkout path", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    await fakeCheckout(root);
    await run("bash", [INSTALLER, "--stage-only", "stage", "--source", "checkout", "--no-build"], { cwd: root });
    await expect(fs.readFile(path.join(root, "stage", "dist", "index.js"), "utf8")).resolves.toContain("export default");
  });

  it("refuses an unbuilt checkout by exit status", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const src = await fakeCheckout(root);
    await fs.rm(path.join(src, "dist"), { recursive: true });
    await expect(
      run("bash", [INSTALLER, "--stage-only", path.join(root, "stage"), "--source", src, "--no-build"]),
    ).rejects.toMatchObject({ code: 1 });
  });
});

describe("bin/install-local: resolve_openclaw skips node_modules/.bin", () => {
  /** pnpm's devDependency build: answers --version with exit 3, so picking it would fail loudly. */
  async function shadowOpenclaw(dir: string): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "openclaw"),
      "#!/usr/bin/env bash\necho shadow\nexit 3\n",
    );
    await fs.chmod(path.join(dir, "openclaw"), 0o755);
  }

  /** The host build: answers every call `verify()` makes on a `--no-restart` run. */
  async function hostOpenclaw(dir: string): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "openclaw"),
      [
        "#!/usr/bin/env bash",
        "set -e",
        'case "$*" in',
        '  "--version") echo "OpenClaw fake 0.0.0"; exit 0 ;;',
        '  "config file") echo "/tmp/fake-openclaw-config.json"; exit 0 ;;',
        '  "plugins doctor") exit 0 ;;',
        '  "plugins list") echo "  ClawSquads clawsquads enabled"; exit 0 ;;',
        '  "clawsquads --help") exit 0 ;;',
        '  *) echo "unhandled: $*" >&2; exit 1 ;;',
        "esac",
        "",
      ].join("\n"),
    );
    await fs.chmod(path.join(dir, "openclaw"), 0o755);
  }

  it("skips node_modules/.bin on PATH and picks the host build behind it", async () => {
    const root = await tempRoot();
    await shadowOpenclaw(path.join(root, "node_modules", ".bin"));
    await hostOpenclaw(path.join(root, "hostbin"));
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.OPENCLAW_BIN;
    env.PATH = `${path.join(root, "node_modules", ".bin")}:${path.join(root, "hostbin")}:${process.env.PATH}`;
    const { stdout } = await run("bash", [INSTALLER, "--verify-only", "--no-restart"], { env });
    expect(stdout).toContain(path.join(root, "hostbin", "openclaw"));
  });

  it("honours an explicit OPENCLAW_BIN even when it names the shadow build", async () => {
    const root = await tempRoot();
    await shadowOpenclaw(path.join(root, "node_modules", ".bin"));
    await hostOpenclaw(path.join(root, "hostbin"));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      OPENCLAW_BIN: path.join(root, "node_modules", ".bin", "openclaw"),
      PATH: `${path.join(root, "node_modules", ".bin")}:${path.join(root, "hostbin")}:${process.env.PATH}`,
    };
    await expect(
      run("bash", [INSTALLER, "--verify-only", "--no-restart"], { env }),
    ).rejects.toMatchObject({ code: 1 });
  });
});

describe("bin/install-local: live-gateway guard", () => {
  const build = { version: "0.0.0", name: "@cavi-ai/clawsquads", commit: "c0ffee123456", dirty: false, builtAt: "2026-12-20T00:00:00.000Z" };
  type Reply = { activeWork?: Record<string, number>; junk?: boolean; build?: typeof build };

  /** A host build that logs every call to <dir>/calls and answers status from <dir>/status.json. */
  async function fakeHost(dir: string, port: number, reply: Reply, ledgerPath?: string): Promise<string> {
    await fs.mkdir(dir, { recursive: true });
    const status = reply.junk ? "not json" : JSON.stringify({ shutdownBudget: { activeWork: reply.activeWork ?? {} } });
    await fs.writeFile(path.join(dir, "status.json"), status);
    await fs.writeFile(path.join(dir, "build.json"), JSON.stringify({ squads: [], build: reply.build }));
    const setting = "plugins.entries.clawsquads.config.ledgerPath";
    await fs.writeFile(path.join(dir, "ledger-config.json"), JSON.stringify(ledgerPath ?? {
      ok: false, error: { message: `Config path is valid but unset: ${setting}.` },
    }));
    const bin = path.join(dir, "openclaw");
    await fs.writeFile(
      bin,
      [
        "#!/usr/bin/env bash",
        `echo "$*" >> "${dir}/calls"`,
        'case "$*" in',
        '  "--version") echo "OpenClaw fake 0.0.0" ;;',
        '  "config file") echo "/tmp/fake-openclaw-config.json" ;;',
        `  "config get ${setting} --json") cat "${dir}/ledger-config.json"; exit ${ledgerPath === undefined ? 1 : 0} ;;`,
        `  "config get gateway.port") echo ${port} ;;`,
        `  "gateway call status --json --timeout 8000") cat "${dir}/status.json" ;;`,
        `  "gateway call clawsquads.squad.status --params {} --json") cat "${dir}/build.json" ;;`,
        '  "plugins install"*) echo "Installed plugin: clawsquads" ;;',
        '  "plugins doctor") ;;',
        '  "plugins list") echo "  ClawSquads clawsquads enabled" ;;',
        '  "clawsquads --help") ;;',
        '  *) echo "unhandled: $*" >&2; exit 1 ;;',
        "esac",
        "",
      ].join("\n"),
    );
    await fs.chmod(bin, 0o755);
    return bin;
  }

  async function listen(): Promise<{ port: number; close: () => Promise<void> }> {
    const server = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
  }

  async function freePort(): Promise<number> {
    const { port, close } = await listen();
    await close();
    return port;
  }

  async function install(root: string, bin: string, extra: string[] = [], env: NodeJS.ProcessEnv = {}, src?: string, installer = INSTALLER) {
    return run("bash", [installer, "--no-build", "--no-restart", "--source", src ?? await fakeCheckout(root), ...extra], {
      env: { ...process.env, OPENCLAW_BIN: bin, OPENCLAW_STATE_DIR: path.join(root, "state"), CLAWSQUADS_STAGE_DIR: path.join(root, "stage"), ...env },
    }).then(
      (r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }),
      (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }),
    );
  }

  const calls = async (root: string) => (await fs.readFile(path.join(root, "host", "calls"), "utf8")).trim().split("\n");

  async function stampedCheckout(root: string) {
    const src = await fakeCheckout(root);
    await fs.writeFile(path.join(src, "dist", "build-info.json"), JSON.stringify(build));
    return src;
  }

  it.each([false, true])("protects an incompatible ledger and staged installation (custom ledger path: %s)", { timeout: 120_000 }, async (custom) => {
    const root = await tempRoot();
    const ledgerPath = path.join(root, custom ? "custom" : "state/clawsquads", "ledger.sqlite");
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true });
    const db = new DatabaseSync(ledgerPath);
    db.exec(`
      CREATE TABLE agent_runs (
        run_id TEXT PRIMARY KEY, member TEXT NOT NULL, session_key TEXT,
        model TEXT, provider TEXT, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
        duration_ms INTEGER, success INTEGER NOT NULL, error TEXT, input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL, tokens INTEGER NOT NULL, calls INTEGER NOT NULL
      );
      INSERT INTO agent_runs (run_id, member, started_at, ended_at, success, input_tokens, output_tokens, tokens, calls)
        VALUES ('run-1', 'member-one', 1000, 2000, 1, 10, 5, 15, 1);
    `);
    db.close();
    const bytes = await fs.readFile(ledgerPath);

    const installedEntry = path.join(root, "stage", "dist", "index.js");
    await fs.mkdir(path.dirname(installedEntry), { recursive: true });
    await fs.writeFile(installedEntry, "export default { installed: true };\n");
    const bin = await fakeHost(path.join(root, "host"), await freePort(), {}, custom ? ledgerPath : undefined);
    const r = await install(root, bin, ["--link"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(ledgerPath);
    expect(r.stderr).toContain("agent_runs");
    expect((await calls(root)).some((c) => c.startsWith("plugins install"))).toBe(false);
    expect(await fs.readFile(installedEntry, "utf8")).toBe("export default { installed: true };\n");
    expect(await fs.readFile(ledgerPath)).toEqual(bytes);
  });

  it("installs with an existing ledger that meets the current schema", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const ledgerPath = path.join(root, "my ledger.sqlite");
    const ledger = openLedger(ledgerPath);
    expect(ledger.unavailable).toBeUndefined();
    ledger.close();

    const bin = await fakeHost(path.join(root, "host"), await freePort(), {}, ledgerPath);
    const r = await install(root, bin);
    expect(r.code).toBe(0);
    expect((await calls(root)).filter((c) => c.startsWith("plugins install"))).toHaveLength(1);
  });

  it("installs without modifying existing 1.0.2 approval receipts", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const ledgerPath = path.join(root, "ledger.sqlite");
    const database = new DatabaseSync(ledgerPath);
    database.exec(`CREATE TABLE gate_prompts (
      binding TEXT PRIMARY KEY, approval TEXT, expires INTEGER NOT NULL, attempts INTEGER NOT NULL
    )`);
    database.prepare("INSERT INTO gate_prompts VALUES (?, ?, ?, ?)").run("workflow-gate", "saved-id", 800, 1);
    database.close();
    const original = await fs.readFile(ledgerPath);

    const bin = await fakeHost(path.join(root, "host"), await freePort(), {}, ledgerPath);
    const result = await install(root, bin);
    expect(result.code).toBe(0);
    expect((await calls(root)).filter((call) => call.startsWith("plugins install"))).toHaveLength(1);
    expect(await fs.readFile(ledgerPath)).toEqual(original);
  });

  it("refuses to swap while work is in flight: exit 3, one REFUSED line, plugins install never called, files staged", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const gw = await listen();
    try {
      const bin = await fakeHost(path.join(root, "host"), gw.port, { activeWork: { rootRequests: 1, cronRuns: 0 } });
      const r = await install(root, bin);
      expect(r.code).toBe(3);
      expect(r.stderr.match(/^REFUSED: /gm)).toHaveLength(1);
      expect(r.stderr).toContain("rootRequests=1");
      expect(r.stderr).not.toContain("cronRuns");
      expect((await calls(root)).some((c) => c.startsWith("plugins install"))).toBe(false);
      await expect(fs.stat(path.join(root, "stage", "dist", "index.js"))).resolves.toBeTruthy();
    } finally {
      await gw.close();
    }
  });

  it("installs once the gateway reports no work, with no --wait and no reload", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const gw = await listen();
    try {
      const bin = await fakeHost(path.join(root, "host"), gw.port, { activeWork: { rootRequests: 0, cronRuns: 0 }, build });
      const r = await install(root, bin, [], {}, await stampedCheckout(root));
      expect(r.code).toBe(0);
      const seen = await calls(root);
      expect(seen.filter((c) => c.startsWith("plugins install"))).toHaveLength(1);
      expect(seen.join("\n")).not.toMatch(/--wait|plugins reload/);
      expect(r.stdout).toContain(`gateway running ${build.version} (${build.commit}) built ${build.builtAt}`);
    } finally {
      await gw.close();
    }
  });

  it.each([true, false])("verifies --source from an unbuilt invoking checkout (matching build: %s)", { timeout: 120_000 }, async (matches) => {
    const root = await tempRoot();
    const invoking = path.join(root, "invoking");
    await fs.mkdir(path.join(invoking, "bin"), { recursive: true });
    await fs.mkdir(path.join(invoking, "scripts"));
    await fs.mkdir(path.join(invoking, "src", "cli"), { recursive: true });
    await fs.symlink(path.join(PROJECT, "node_modules"), path.join(invoking, "node_modules"), "dir");
    const installer = path.join(invoking, "bin", "install-local");
    await fs.copyFile(INSTALLER, installer);
    for (const script of ["check-ledger.mjs", "verify-live-build.mjs"]) {
      await fs.copyFile(path.join(PROJECT, "scripts", script), path.join(invoking, "scripts", script));
    }
    await fs.copyFile(path.join(PROJECT, "src", "build-info.ts"), path.join(invoking, "src", "build-info.ts"));
    await fs.copyFile(path.join(PROJECT, "src", "cli", "cli-output.ts"), path.join(invoking, "src", "cli", "cli-output.ts"));
    await fs.writeFile(path.join(invoking, "package.json"), JSON.stringify({ type: "module" }));
    const gw = await listen();
    try {
      const liveBuild = matches ? build : { ...build, commit: "old000abcde" };
      const bin = await fakeHost(path.join(root, "host"), gw.port, { build: liveBuild });
      const result = await install(root, bin, [], {}, await stampedCheckout(root), installer);
      expect(result.code).toBe(matches ? 0 : 1);
      expect(await calls(root)).toContain("gateway call clawsquads.squad.status --params {} --json");
      if (!matches) expect(result.stderr).toContain(`Gateway reported ${liveBuild.version} (${liveBuild.commit}) built ${liveBuild.builtAt}`);
    } finally {
      await gw.close();
    }
  });

  it("refuses a live swap when the selected build has no stamp", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const gw = await listen();
    try {
      const bin = await fakeHost(path.join(root, "host"), gw.port, {});
      const result = await install(root, bin);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("build-info.json");
      expect((await calls(root)).some((call) => call.startsWith("plugins install"))).toBe(false);
    } finally {
      await gw.close();
    }
  });

  it("refuses when a gateway listens but does not report its work", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const gw = await listen();
    try {
      const bin = await fakeHost(path.join(root, "host"), gw.port, { junk: true });
      const r = await install(root, bin);
      expect(r.code).toBe(3);
      expect(r.stderr).toContain("did not report its active work");
      expect((await calls(root)).some((c) => c.startsWith("plugins install"))).toBe(false);
    } finally {
      await gw.close();
    }
  });

  it("with no gateway listening there is nothing to swap: installs without asking for status", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const bin = await fakeHost(path.join(root, "host"), await freePort(), { activeWork: { rootRequests: 9 } });
    const r = await install(root, bin);
    expect(r.code).toBe(0);
    const seen = await calls(root);
    expect(seen.some((c) => c.startsWith("gateway call status"))).toBe(false);
    expect(r.stdout).toContain("gateway offline: the tab and tools load on its next start");
    expect(seen.filter((c) => c.startsWith("plugins install"))).toHaveLength(1);
  });

  it("--unguarded is rig-only", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const bin = await fakeHost(path.join(root, "host"), await freePort(), {});
    const refused = await install(root, bin, ["--unguarded"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("proof rig only");
    const allowed = await install(root, bin, ["--unguarded"], { CLAWSQUADS_RIG: "1" });
    expect(allowed.code).toBe(0);
    expect(allowed.stdout).toContain("guard off");
  });

  it("verify-only distinguishes the panel from the gateway SPA fallback", { timeout: 120_000 }, async () => {
    let panelMode: "auth" | "public" | "missing" = "auth";
    const server = http.createServer((req, res) => {
      if (req.url === "/plugins/clawsquads/panel" && panelMode !== "missing") {
        if (panelMode === "auth") {
          res.writeHead(401, { "content-type": "application/json; charset=utf-8" });
          res.end('{"error":{"message":"Unauthorized","type":"unauthorized"}}');
        } else {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end('<!doctype html><script id="snapshot" type="application/json">{}</script><section id="view-create"></section>');
        }
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    const root = await tempRoot();
    const dir = path.join(root, "host");
    await fs.mkdir(dir, { recursive: true });
    const bin = path.join(dir, "openclaw");
    await fs.writeFile(
      bin,
      [
        "#!/usr/bin/env bash",
        'case "$*" in',
        '  "--version") echo "OpenClaw fake 2026.12.17" ;;',
        '  "config file") echo "/tmp/fake-openclaw-config.json" ;;',
        `  "config get gateway.port") echo ${port} ;;`,
        '  "config get gateway.auth.token") echo "[secret]" ;;',
        '  "gateway call health --json") echo \'{"plugins":{"loaded":["clawsquads"]}}\' ;;',
        '  "plugins doctor") ;;',
        '  "plugins list") echo "  ClawSquads clawsquads enabled" ;;',
        '  "clawsquads --help") ;;',
        '  *) echo "unhandled: $*" >&2; exit 1 ;;',
        "esac",
        "",
      ].join("\n"),
    );
    await fs.chmod(bin, 0o755);
    try {
      const verify = () => run("bash", [INSTALLER, "--verify-only"], {
        env: { ...process.env, OPENCLAW_BIN: bin },
      });
      expect((await verify()).stdout).toContain("SPA fallback 200 text/html");
      panelMode = "public";
      expect((await verify()).stdout).toContain("ClawSquads tab renders");
      panelMode = "missing";
      await expect(verify()).rejects.toMatchObject({ stderr: expect.stringContaining("did not return the ClawSquads tab") });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("strips [plugins] notices in check-ledger.mjs and verify_panel_route", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const dir = path.join(root, "host");
    await fs.mkdir(dir, { recursive: true });
    const setting = "plugins.entries.clawsquads.config.ledgerPath";
    const ledgerPath = path.join(root, "noisy-ledger.sqlite");
    const db = new DatabaseSync(ledgerPath);
    db.exec(`CREATE TABLE agent_runs (run_id TEXT PRIMARY KEY);`);
    db.close();
    const bin = path.join(dir, "openclaw");
    await fs.writeFile(
      bin,
      [
        "#!/usr/bin/env bash",
        'case "$*" in',
        `  "config get ${setting} --json") printf '[plugins] clawsquads loaded\\n%s\\n' '${JSON.stringify(ledgerPath)}' ;;`,
        '  *) echo "unhandled: $*" >&2; exit 1 ;;',
        "esac",
        "",
      ].join("\n"),
    );
    await fs.chmod(bin, 0o755);
    const checkScript = path.resolve(__dirname, "..", "scripts", "check-ledger.mjs");
    await expect(run("node", [checkScript, bin])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("agent_runs"),
    });

    await fs.writeFile(
      bin,
      [
        "#!/usr/bin/env bash",
        'case "$*" in',
        `  "config get ${setting} --json") printf '[plugins] clawsquads loaded\\n{\\n  "ok": false,\\n  "error": { "message": "Config path is valid but unset: ${setting}." }\\n}\\n'; exit 1 ;;`,
        '  *) echo "unhandled: $*" >&2; exit 1 ;;',
        "esac",
        "",
      ].join("\n"),
    );
    await fs.chmod(bin, 0o755);
    await expect(run("node", [checkScript, bin], {
      env: { ...process.env, OPENCLAW_STATE_DIR: path.join(root, "empty-state") },
    })).resolves.toBeTruthy();

    const server = http.createServer((req, res) => {
      if (req.url === "/plugins/clawsquads/panel") {
        if (req.headers.authorization === "Bearer tok-123") {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end('<!doctype html><script id="snapshot" type="application/json">{}</script><section id="view-create"></section>');
        } else {
          res.writeHead(401, { "content-type": "application/json; charset=utf-8" });
          res.end('{"error":{"message":"Unauthorized"}}');
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    await fs.writeFile(
      bin,
      [
        "#!/usr/bin/env bash",
        'case "$*" in',
        '  "--version") echo "OpenClaw fake 2026.12.17" ;;',
        '  "config file") echo "/tmp/fake-openclaw-config.json" ;;',
        `  "config get gateway.port") printf '[plugins] loaded\\n${port}\\n' ;;`,
        '  "config get gateway.auth.token") printf \'[plugins] loaded\\ntok-123\\n\' ;;',
        '  "gateway call health --json") echo \'{"plugins":{"loaded":["clawsquads"]}}\' ;;',
        '  "plugins doctor") ;;',
        '  "plugins list") echo "  ClawSquads clawsquads enabled" ;;',
        '  "clawsquads --help") ;;',
        '  *) echo "unhandled: $*" >&2; exit 1 ;;',
        "esac",
        "",
      ].join("\n"),
    );
    await fs.chmod(bin, 0o755);
    try {
      const result = await run("bash", [INSTALLER, "--verify-only"], { env: { ...process.env, OPENCLAW_BIN: bin } });
      expect(result.stdout).toContain("ClawSquads tab renders");

      await fs.writeFile(
        bin,
        [
          "#!/usr/bin/env bash",
          'case "$*" in',
          '  "--version") echo "OpenClaw fake 2026.12.23" ;;',
          '  "config file") echo "/tmp/fake-openclaw-config.json" ;;',
          `  "config get gateway.port") printf '${port}\\n' ;;`,
          '  "config get gateway.auth.token") printf \'{\\n  "source": "env",\\n  "id": "OPENCLAW_GATEWAY_TOKEN"\\n}\\n\' ;;',
          '  "gateway call health --json") echo \'{"plugins":{"loaded":["clawsquads"]}}\' ;;',
          '  "plugins doctor") ;;',
          '  "plugins list") echo "  ClawSquads clawsquads enabled" ;;',
          '  "clawsquads --help") ;;',
          '  *) echo "unhandled: $*" >&2; exit 1 ;;',
          "esac",
          "",
        ].join("\n"),
      );
      await fs.chmod(bin, 0o755);
      const secretRef = await run("bash", [INSTALLER, "--verify-only"], { env: { ...process.env, OPENCLAW_BIN: bin } });
      expect(secretRef.stdout).toContain("secret reference");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("strips [plugins] notices from gateway.port inside live_gateway_work", { timeout: 120_000 }, async () => {
    const root = await tempRoot();
    const src = await fakeCheckout(root);
    const stage = path.join(root, "stage");
    const server = http.createServer((_req, res) => { res.writeHead(200); res.end(); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    const bin = path.join(root, "openclaw");
    const setting = "plugins.entries.clawsquads.config.ledgerPath";
    await fs.writeFile(
      bin,
      [
        "#!/usr/bin/env bash",
        'case "$*" in',
        '  "--version") echo "OpenClaw fake 2026.12.23" ;;',
        '  "config file") echo "/tmp/fake-openclaw-config.json" ;;',
        `  "config get ${setting} --json") printf '{"ok":false,"error":{"message":"Config path is valid but unset: ${setting}."}}\\n'; exit 1 ;;`,
        `  "config get gateway.port") printf '[plugins] loaded\\n${port}\\n[plugins] shutdown\\n' ;;`,
        '  "gateway call status --json --timeout 8000") echo \'{"shutdownBudget":{"activeWork":{"rootRequests":1}}}\' ;;',
        '  "plugins install "*) echo "SHOULD NOT INSTALL" >&2; exit 99 ;;',
        '  *) echo "unhandled: $*" >&2; exit 1 ;;',
        "esac",
        "",
      ].join("\n"),
    );
    await fs.chmod(bin, 0o755);
    try {
      await expect(run("bash", [INSTALLER, "--source", src, "--no-build", "--no-restart"], {
        env: { ...process.env, OPENCLAW_BIN: bin, CLAWSQUADS_STAGE_DIR: stage, OPENCLAW_STATE_DIR: path.join(root, "empty-state") },
      })).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining("rootRequests=1") });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
