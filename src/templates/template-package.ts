// Emits an OpenClaw Template package per standing squad member, so a squad's members can be saved,
// versioned, built with `openclaw templates build`, and added again with `openclaw templates add`.
//
// A Template is one agent and Add is one-way, so the squad itself (membership, domains, shared
// mount, delegation) stays in the squad manifest; the package carries only what Add can apply.
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { MEMBER_SKILL_BUNDLE, MEMBER_SKILL_NAME, MEMBER_SKILL_PATH } from "../profiles/member/member-skill-paths.js";
import { renderMemberSkill } from "../profiles/member/member-skill.js";
import { PROFILE_PERSONA_FILE } from "../profiles/profile-skills.js";
import type { SquadFirstClassMember, SquadManifest } from "../manifest/squad-manifest.js";
import { resolveBundledPortrait } from "./bundled-portraits.js";
import { isStockRef, resolveStockTemplate } from "./stock-templates.js";

export const TEMPLATE_SCHEMA_VERSION = 1;
export { MEMBER_SKILL_BUNDLE };

// Mirrors upstream's local-avatar allowlist (src/shared/avatar-policy.ts) and payload limit
// (src/shared/avatar-limits.ts). Neither is exported through the plugin SDK.
const AVATAR_FILE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const AVATAR_DATA_URI_PATTERN = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,/;

/** The CLAW.md frontmatter fields this plugin writes; the body becomes the agent's SOUL.md. */
export type TemplateManifest = {
  schemaVersion: 1;
  agent: {
    id: string;
    name: string;
    description?: string;
    /** Cosmetic only. `avatar` is a data URI or a `workspace.files` destination. */
    identity?: { name?: string; theme?: string; emoji?: string; avatar?: string };
    /** A preference only: Add uses it when the host offers that exact model, else the host default. */
    model?: string;
    /**
     * One container per session, not per agent: Workboard dispatches a worker only into a sandbox
     * exclusive to that worker session (upstream `sandbox/workspace-authority.ts`).
     */
    sandbox?: { mode: "all"; scope: "session"; workspaceAccess: "rw" };
  };
  workspace: { bootstrapFiles: Record<string, never>; files: { source: string; path: string }[] };
  skills: { path: string }[];
  plugins: never[];
  mcpServers: Record<string, never>;
  automations: never[];
};

export type TemplatePackageJson = {
  name: string;
  version: string;
  private: true;
  type: "module";
  openclaw: { template: "CLAW.md" };
};

export type TemplatePackageFile =
  | { /** Package-relative path. */ path: string; contents: string }
  | { /** Package-relative path. */ path: string; /** Absolute host path, copied byte for byte. */ sourcePath: string };

export type TemplatePackage = { agentId: string; files: TemplatePackageFile[] };

/**
 * A standing member's bootstrap: the CLAW.md body of its Template, the seeded SOUL.md of an agent.
 * It is written once and never refreshed, so it names nothing that changes with the squad.
 */
export function memberSoul(member: Pick<SquadFirstClassMember, "id">): string {
  return [
    `# ${member.id}`,
    "",
    `When you are on a squad, your system prompt has a \`## Squad context\` block and your workspace has the \`${MEMBER_SKILL_NAME}\` skill (\`${MEMBER_SKILL_PATH}\`). They name your squad, your role and your teammates; follow the skill for squad work. When neither is there, you are not on a squad.`,
    "",
    `If your workspace has a \`${PROFILE_PERSONA_FILE}\`, read it: it is your operating persona.`,
    "",
    "Keep drafts in your own workspace.",
    "",
  ].join("\n");
}

function isWithinDir(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Source path for a file avatar, confined to `manifestDir`. */
function resolveAvatarSourcePath(memberId: string, avatar: string, manifestDir: string | undefined): string {
  if (!manifestDir) {
    if (path.isAbsolute(avatar)) {
      throw new Error(
        `Squad member "${memberId}" avatar "${avatar}" is an absolute path outside any manifest directory.`,
      );
    }
    throw new Error(
      `Squad member "${memberId}" avatar "${avatar}" is a relative path, but no manifest directory ` +
        "was given to resolve it against.",
    );
  }
  const root = path.resolve(manifestDir);
  const resolved = path.isAbsolute(avatar) ? path.resolve(avatar) : path.resolve(root, avatar);
  if (!isWithinDir(root, resolved)) {
    throw new Error(`Squad member "${memberId}" avatar "${avatar}" escapes manifest directory ${root}.`);
  }
  return resolved;
}

export type MemberAvatar =
  | { kind: "data"; avatarValue: string }
  | { kind: "url"; avatarValue: string }
  | { kind: "file"; avatarValue: string; assetPath: string; sourcePath: string };

/**
 * Resolves one member's `identity.avatar`: a data URI or https URL passes through unchanged; a file path is
 * validated (confined to `manifestDir`, exists, allowed extension, size within the upstream limit)
 * and mapped to the package-relative asset and workspace paths it ships under. A bad file is a
 * thrown error naming the member and the resolved path, never a silent drop.
 */
export function resolveMemberAvatar(memberId: string, avatar: string, manifestDir: string | undefined): MemberAvatar {
  if (AVATAR_DATA_URI_PATTERN.test(avatar)) {
    return { kind: "data", avatarValue: avatar };
  }
  if (/^https:\/\//i.test(avatar)) {
    return { kind: "url", avatarValue: avatar };
  }
  const bundled = resolveBundledPortrait(avatar);
  const candidatePath = bundled ?? resolveAvatarSourcePath(memberId, avatar, manifestDir);
  let sourcePath = candidatePath;
  if (!bundled) {
    let realRoot: string;
    try {
      realRoot = realpathSync(path.resolve(manifestDir!));
      sourcePath = realpathSync(candidatePath);
    } catch {
      throw new Error(`Squad member "${memberId}" avatar file not found: ${candidatePath}`);
    }
    if (!isWithinDir(realRoot, sourcePath)) {
      throw new Error(`Squad member "${memberId}" avatar "${avatar}" escapes manifest directory ${realRoot}.`);
    }
  }
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(sourcePath);
  } catch {
    throw new Error(`Squad member "${memberId}" avatar file not found: ${sourcePath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Squad member "${memberId}" avatar file not found: ${sourcePath}`);
  }
  const ext = path.extname(sourcePath).toLowerCase();
  if (!AVATAR_FILE_EXTENSIONS.has(ext)) {
    throw new Error(`Squad member "${memberId}" avatar file has an unsupported extension: ${sourcePath}`);
  }
  if (stat.size > AVATAR_MAX_BYTES) {
    throw new Error(`Squad member "${memberId}" avatar file is larger than ${AVATAR_MAX_BYTES} bytes: ${sourcePath}`);
  }
  return { kind: "file", avatarValue: `avatars/avatar${ext}`, assetPath: `assets/avatar${ext}`, sourcePath };
}

/** Serializes CLAW.md: JSON frontmatter (valid YAML, dependency-free, byte-deterministic), then the SOUL.md body. */
function buildTemplateMarkdown(manifest: TemplateManifest, body: string): string {
  return `---\n${JSON.stringify(manifest, null, 2)}\n---\n${body}`;
}

/**
 * The Template package for one standing member: `package.json`, `CLAW.md`, the bundled
 * `clawsquads-member` skill, and a file avatar when the member has one. A sandboxed squad declares
 * the session sandbox under `agent.sandbox`. `manifestDir` resolves a relative avatar path.
 */
export function buildMemberTemplatePackage(
  manifest: SquadManifest,
  member: SquadFirstClassMember,
  manifestDir?: string,
): TemplatePackage {
  const packageJson: TemplatePackageJson = {
    name: `${manifest.id}-${member.id}`,
    version: manifest.version,
    // Squad packages are built locally and added by path; publishing is a separate ClawHub step.
    private: true,
    type: "module",
    openclaw: { template: "CLAW.md" },
  };
  const identity = member.identity;
  const avatar =
    identity?.avatar !== undefined ? resolveMemberAvatar(member.id, identity.avatar, manifestDir) : undefined;
  const templateManifest: TemplateManifest = {
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
    agent: {
      id: member.id,
      name: identity?.name ?? member.id,
      ...(member.role ? { description: member.role } : {}),
      ...(identity
        ? {
            identity: {
              ...(identity.name ? { name: identity.name } : {}),
              ...(identity.theme ? { theme: identity.theme } : {}),
              ...(identity.emoji ? { emoji: identity.emoji } : {}),
              ...(avatar ? { avatar: avatar.avatarValue } : {}),
            },
          }
        : {}),
      ...(member.model ? { model: member.model } : {}),
      ...(manifest.sandbox.enabled
        ? { sandbox: { mode: "all" as const, scope: "session" as const, workspaceAccess: "rw" as const } }
        : {}),
    },
    workspace: {
      bootstrapFiles: {},
      files: [
        ...(avatar?.kind === "file" ? [{ source: avatar.assetPath, path: avatar.avatarValue }] : []),
        ...(member.persona ? [{ source: PROFILE_PERSONA_FILE, path: PROFILE_PERSONA_FILE }] : []),
      ],
    },
    skills: [{ path: MEMBER_SKILL_BUNDLE }],
    plugins: [],
    mcpServers: {},
    automations: [],
  };
  const files: TemplatePackageFile[] = [
    { path: "package.json", contents: `${JSON.stringify(packageJson, null, 2)}\n` },
    { path: "CLAW.md", contents: buildTemplateMarkdown(templateManifest, memberSoul(member)) },
    { path: MEMBER_SKILL_PATH, contents: renderMemberSkill(manifest, member) },
  ];
  if (avatar?.kind === "file") {
    files.push({ path: avatar.assetPath, sourcePath: avatar.sourcePath });
  }
  if (member.persona) {
    files.push({ path: PROFILE_PERSONA_FILE, contents: `${member.persona.trimEnd()}\n` });
  }
  return { agentId: member.id, files };
}

/**
 * A member's `template` as `templates add` takes it: a path (absolute, or starting with `./` or
 * `../`, resolved against the manifest's directory) becomes absolute; anything else is a ClawHub
 * reference and passes through unchanged.
 */
export function resolveTemplateSource(template: string, manifestDir: string | undefined): string {
  if (isStockRef(template)) {
    const stock = resolveStockTemplate(template);
    return stock.ok ? stock.dir : template;
  }
  if (path.isAbsolute(template)) return template;
  if (template.startsWith("./") || template.startsWith("../")) {
    return path.resolve(manifestDir ?? process.cwd(), template);
  }
  return template;
}
