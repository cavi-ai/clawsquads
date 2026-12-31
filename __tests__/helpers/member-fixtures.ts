// Members as tests name them: a proposed specialist, and a first-class member by id.
import { type SquadManifest, type SquadFirstClassMember, listFirstClassMembers } from "../../src/manifest/squad-manifest.js";

export const specialist = (id: string, role: "builder" | "reviewer", domain: string | undefined, extra: Record<string, unknown> = {}) => ({
  id,
  name: id.replace(/-/g, " "),
  role,
  ...(domain ? { domain } : {}),
  template: `stock:${role}`,
  why: `the squad needs a ${role}`,
  ...extra,
});

export function member(m: SquadManifest, id: string): SquadFirstClassMember {
  const found = listFirstClassMembers(m).find((entry) => entry.id === id);
  if (!found) throw new Error(`no member ${id}`);
  return found;
}
