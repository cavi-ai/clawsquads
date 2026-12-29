import { describe, expect, it } from "vitest";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { resolveEphemeralProfile } from "../../src/profiles/ephemeral/ephemeral-profile.js";
import { ephemeralToPortableProfile, portableProfileToEphemeral } from "../../src/profiles/profile-bundle.js";
import { proposalManifestObject, squadProposalInputSchema } from "../../src/squad/proposals/squad-proposals.js";
import { buildProposedManifest, formForEphemeral } from "../../src/tab-rules/edit-model.js";
import { tabFn } from "../helpers/tab-script.js";

function loadUiHelpers() {
    return (snapshot: unknown, live: unknown = {}) =>
    tabFn("SNAPSHOT", "state", "return { memberCard, cardRoleLine, displayNameOf };")(
      snapshot,
      { live },
    ) as {
      memberCard: (snap: unknown, lv: unknown, catalog: unknown[], id: string) => Record<string, unknown> | null;
      cardRoleLine: (card: Record<string, unknown>) => string;
      displayNameOf: (id: string) => string;
    };
}

describe("ephemeral personal names and roles", () => {
  it("accepts identity.name and role across manifest, proposal, resolver, and portable profile bundle", () => {
    const proposal = squadProposalInputSchema.safeParse({
      goal: "Ship dev squad",
      squad: {
        id: "dev",
        name: "Dev",
        coordinator: { id: "atlas", role: "planner", source: "host", why: "Leads dev" },
        specialists: [],
        ephemerals: [
          {
            id: "nova",
            name: "Nova",
            emoji: "🧐",
            role: "Frontend",
            purpose: "React 19, Vite, Tailwind, shadcn/ui portal UI.",
            model: "openai/gpt-6.2-sol",
            modelWhy: "Strong UI engineering",
          },
        ],
      },
    });
    expect(proposal.success).toBe(true);
    if (!proposal.success) return;

    const manifestObj = proposalManifestObject(proposal.data.squad, {
      sharedDir: "/tmp/dev/shared",
      privateRoot: "/tmp/dev/private",
    });
    const parsed = parseSquadManifest(manifestObj);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const eph = parsed.manifest.ephemerals[0]!;
    expect(eph.identity).toEqual({ name: "Nova", emoji: "🧐" });
    expect(eph.role).toBe("Frontend");
    expect(resolveEphemeralProfile(parsed.manifest, eph).role).toBe("Frontend");
    expect(resolveEphemeralProfile(parsed.manifest, eph).identity).toEqual({ name: "Nova" });

    const portable = ephemeralToPortableProfile(eph);
    expect(portable.role).toBe("Frontend");
    expect(portableProfileToEphemeral(portable).role).toBe("Frontend");
  });

  it("round-trips name, emoji, role, domain, and purpose through formForEphemeral and buildProposedManifest", () => {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "dev",
      sharedDir: "/tmp/dev/shared",
      privateRoot: "/tmp/dev/private",
      coordinator: { id: "atlas", role: "planner", source: "host" },
      specialists: [],
      ephemerals: [
        {
          id: "cipher",
          role: "Blockchain",
          purpose: "Solidity, Foundry, Base L2 contracts.",
          identity: { name: "Cipher", emoji: "⛓️" },
        },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const snapshot = { manifest: parsed.manifest, members: [], ephemerals: [], skin: {} };
    const form = formForEphemeral(snapshot, "cipher");
    expect(form.fields).toMatchObject({
      name: "Cipher",
      emoji: "⛓️",
      role: "Blockchain",
      purpose: "Solidity, Foundry, Base L2 contracts.",
    });

    const edited = buildProposedManifest(snapshot, {
      ...form,
      fields: { ...form.fields, name: "Cipher Prime", role: "Smart Contracts", domain: "web3" },
    });
    expect("manifest" in edited).toBe(true);
    if (!("manifest" in edited)) return;
    expect(edited.manifest.ephemerals[0]).toMatchObject({
      id: "cipher",
      role: "Smart Contracts",
      domain: "web3",
      identity: { name: "Cipher Prime", emoji: "⛓️" },
    });
  });

  it("renders personal name and role instead of 'Spawns on demand' in memberCard, cardRoleLine, and displayNameOf", () => {
    const snapshot = {
      manifest: {
        coordinator: { id: "atlas" },
        specialists: [],
        ephemerals: [
          {
            id: "cipher",
            role: "Blockchain",
            purpose: "Solidity, Foundry, Base L2 contracts.",
            identity: { name: "Cipher" },
          },
          {
            id: "kestrel",
            purpose: "DevOps: AKS, Kustomize, GitHub Actions. Skill reference: /tmp/kestrel/SKILL.md",
          },
        ],
      },
      members: [],
      ephemerals: [
        {
          id: "cipher",
          role: "Blockchain",
          purpose: "Solidity, Foundry, Base L2 contracts.",
          identity: { name: "Cipher" },
          applied: { model: "openai/gpt-6.2-sol" },
        },
        {
          id: "kestrel",
          purpose: "DevOps: AKS, Kustomize, GitHub Actions. Skill reference: /tmp/kestrel/SKILL.md",
          applied: { model: "openai/gpt-6.2-sol" },
        },
      ],
    };
    const { memberCard, cardRoleLine, displayNameOf } = loadUiHelpers()(snapshot);

    expect(displayNameOf("cipher")).toBe("Cipher");
    expect(displayNameOf("kestrel")).toBe("Kestrel");

    const cipherCard = memberCard(snapshot, {}, [], "cipher")!;
    expect(cipherCard.name).toBe("Cipher");
    expect(cardRoleLine(cipherCard)).toBe("Blockchain");

    const kestrelCard = memberCard(snapshot, {}, [], "kestrel")!;
    expect(kestrelCard.name).toBe("Kestrel");
    expect(cardRoleLine(kestrelCard)).toBe("DevOps");
    expect(cardRoleLine(kestrelCard)).not.toContain("Spawns on demand");
  });

  it("keeps an explicit ephemeral name that matches its ID", () => {
    const snapshot = { members: [], ephemerals: [{ id: "cipher", identity: { name: "cipher" } }] };
    const { memberCard, displayNameOf } = loadUiHelpers()(snapshot);

    expect(memberCard(snapshot, {}, [], "cipher")?.name).toBe("cipher");
    expect(displayNameOf("cipher")).toBe("cipher");
  });
});
