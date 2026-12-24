// A `role:<name>` template ref names one of the host's bundled role Templates
// (docs/reference/templates/roles/<name>), wrapped into a Template project so `templates add` takes it.

import fs from "node:fs/promises";
import path from "node:path";

import type { TemplatePackageJson } from "../templates/template-package.js";

export const AGENT_ROLES = ["coordinator", "researcher", "writer", "reviewer"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

const ROLE_REF_PREFIX = "role:";

/** The role a `role:<name>` ref names, or undefined for any other template source. */
export function parseRoleRef(template: string): AgentRole | undefined {
  if (!template.startsWith(ROLE_REF_PREFIX)) return undefined;
  const role = template.slice(ROLE_REF_PREFIX.length);
  return (AGENT_ROLES as readonly string[]).includes(role) ? (role as AgentRole) : undefined;
}

export function isRoleRef(template: string): boolean {
  return template.startsWith(ROLE_REF_PREFIX);
}

/** The running host's role catalog: the `openclaw` package root above its CLI entry, as upstream resolves it. */
export async function resolveHostRolesDir(argv1: string | undefined = process.argv[1]): Promise<string | undefined> {
  if (!argv1) return undefined;
  let dir = path.dirname(await fs.realpath(argv1).catch(() => argv1));
  for (;;) {
    const manifest = await fs.readFile(path.join(dir, "package.json"), "utf8").catch(() => undefined);
    if (manifest !== undefined) {
      try {
        if ((JSON.parse(manifest) as { name?: unknown }).name === "openclaw") {
          const roles = path.join(dir, "docs", "reference", "templates", "roles");
          return (await fs.stat(roles).catch(() => undefined))?.isDirectory() ? roles : undefined;
        }
      } catch {
        // Not JSON: keep walking.
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Copies the role into `destDir` with the package.json a Template project needs; returns the project path. */
export async function materializeRoleTemplate(role: AgentRole, rolesDir: string, destDir: string): Promise<string> {
  const project = path.join(destDir, role);
  await fs.cp(path.join(rolesDir, role), project, { recursive: true, errorOnExist: true, force: false });
  const packageJson: TemplatePackageJson = {
    name: `openclaw-role-${role}`,
    version: "0.1.0",
    private: true,
    type: "module",
    openclaw: { template: "CLAW.md" },
  };
  await fs.writeFile(path.join(project, "package.json"), `${JSON.stringify(packageJson, null, 2)}\n`);
  return project;
}
