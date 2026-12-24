// A squad's own version: three numbers, as a Template package has. Member Template packages are
// built with it and ledger stamps record it.
export const SQUAD_VERSION_DEFAULT = "0.1.0";
export const SQUAD_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const SQUAD_VERSION_PARTS = ["major", "minor", "patch"] as const;
export type SquadVersionPart = (typeof SQUAD_VERSION_PARTS)[number];

export const isSquadVersionPart = (value: unknown): value is SquadVersionPart =>
  SQUAD_VERSION_PARTS.includes(value as SquadVersionPart);

/** The version after raising one part; the parts after it start again at 0. */
export function bumpSquadVersion(version: string, part: SquadVersionPart): string {
  const match = SQUAD_VERSION_PATTERN.exec(version);
  if (!match) throw new Error(`${JSON.stringify(version)} is not a version like "1.2.0"`);
  const [major, minor, patch] = match.slice(1).map(BigInt) as [bigint, bigint, bigint];
  if (part === "major") return `${major + 1n}.0.0`;
  if (part === "minor") return `${major}.${minor + 1n}.0`;
  return `${major}.${minor}.${patch + 1n}`;
}
