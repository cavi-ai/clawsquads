export const MEMBER_SKILL_NAME = "clawsquads-member";
/** Package-relative folder of the `clawsquads-member` skill. */
export const MEMBER_SKILL_BUNDLE = `skills/${MEMBER_SKILL_NAME}`;
/** Relative path of a `clawsquads-member` SKILL.md file. */
export const MEMBER_SKILL_PATH = `${MEMBER_SKILL_BUNDLE}/SKILL.md`;

/** The `name:` of a SKILL.md's frontmatter, or undefined when there is none. */
export function skillFrontmatterName(contents: string): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(contents);
  if (!match) return undefined;
  const name = /^name:\s*(.+?)\s*$/m.exec(match[1]);
  return name ? name[1].replace(/^["']|["']$/g, "") : undefined;
}
