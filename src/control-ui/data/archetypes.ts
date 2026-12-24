// Archetypes for the SELECT view's add-member flow. Presets bake in ids (atlas appears in every
// preset), so the tab offers the *shape* of a member — tier, role, domain, or purpose — and the
// operator types the id. New preset file = new members, no code.
import { listPresetNames, loadPreset, type PresetShape } from "../../templates/presets.js";

export type Archetype = {
  key: string;
  tier: "specialist" | "ephemeral";
  role?: string;
  domain?: string;
  purpose?: string;
  emoji?: string;
  source: string;
};

export type ListArchetypesDeps = {
  names?: () => Promise<string[]>;
  load?: (name: string) => Promise<PresetShape>;
};

function identity(a: Archetype): string {
  return [a.tier, a.role ?? "", a.domain ?? "", a.purpose ?? ""].join("\u0000");
}

export async function listArchetypes(deps: ListArchetypesDeps = {}): Promise<Archetype[]> {
  const names = await (deps.names ?? listPresetNames)();
  const load = deps.load ?? loadPreset;
  const specialists: Archetype[] = [];
  const ephemerals: Archetype[] = [];
  const seen = new Set<string>();

  for (const name of names) {
    let preset: PresetShape;
    try {
      preset = await load(name);
    } catch {
      // A preset that does not load is left out of the list.
      continue;
    }
    (preset.specialists ?? []).forEach((specialist, index) => {
      const a: Archetype = {
        key: `${name}:specialist:${index}`, tier: "specialist", source: name,
        ...(specialist.role ? { role: specialist.role } : {}), ...(specialist.domain ? { domain: specialist.domain } : {}),
        ...(specialist.identity?.emoji ? { emoji: specialist.identity.emoji } : {}),
      };
      if (!seen.has(identity(a))) { seen.add(identity(a)); specialists.push(a); }
    });
    (preset.ephemerals ?? []).forEach((eph, index) => {
      const a: Archetype = {
        key: `${name}:ephemeral:${index}`, tier: "ephemeral", purpose: eph.purpose, source: name,
        ...(eph.identity?.emoji ? { emoji: eph.identity.emoji } : {}),
      };
      if (!seen.has(identity(a))) { seen.add(identity(a)); ephemerals.push(a); }
    });
  }
  return [
    ...specialists,
    ...ephemerals,
    { key: "custom:specialist", tier: "specialist", source: "custom" },
    { key: "custom:ephemeral", tier: "ephemeral", source: "custom" },
  ];
}
