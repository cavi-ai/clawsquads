import { describe, expect, it } from "vitest";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { resolveEphemeralProfile } from "../../src/profiles/ephemeral/ephemeral-profile.js";
import { ephemeralToPortableProfile, portableProfileToEphemeral } from "../../src/profiles/profile-bundle.js";
import { proposalManifestObject, squadProposalInputSchema } from "../../src/squad/proposals/squad-proposals.js";
import { buildProposedManifest, formForEphemeral } from "../../src/tab-rules/edit-model.js";
import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { extractFunction } from "../helpers/runtime-source.js";

function loadUiHelpers() {
  const code = [
    "esc",
    "capitalize",
    "humanizeId",
    "faceMarkup",
    "creatureFace",
    "quantizeChannel",
    "manifestSpecialist",
    "workspaceBasename",
    "findMember",
    "displayNameOf",
    "memberCard",
    "cardRoleLine",
  ]
    .map((name) => extractFunction(PANEL_APP_SOURCE, name))
    .join("\n");
  return (snapshot: unknown, live: unknown = {}) =>
    new Function("SNAPSHOT", "state", `${code}\nreturn { memberCard, cardRoleLine, displayNameOf };`)(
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
        coordinator: { id: "bobby-digital", role: "planner", source: "host", why: "Leads dev" },
        specialists: [],
        ephemerals: [
          {
            id: "method-man",
            name: "Method Man",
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
    expect(eph.identity).toEqual({ name: "Method Man", emoji: "🧐" });
    expect(eph.role).toBe("Frontend");
    expect(resolveEphemeralProfile(parsed.manifest, eph).role).toBe("Frontend");
    expect(resolveEphemeralProfile(parsed.manifest, eph).identity).toEqual({ name: "Method Man" });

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
      coordinator: { id: "bobby-digital", role: "planner", source: "host" },
      specialists: [],
      ephemerals: [
        {
          id: "gza",
          role: "Blockchain",
          purpose: "Solidity, Foundry, Base L2 contracts.",
          identity: { name: "GZA", emoji: "⛓️" },
        },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const snapshot = { manifest: parsed.manifest, members: [], ephemerals: [], skin: {} };
    const form = formForEphemeral(snapshot, "gza");
    expect(form.fields).toMatchObject({
      name: "GZA",
      emoji: "⛓️",
      role: "Blockchain",
      purpose: "Solidity, Foundry, Base L2 contracts.",
    });

    const edited = buildProposedManifest(snapshot, {
      ...form,
      fields: { ...form.fields, name: "The GZA", role: "Smart Contracts", domain: "web3" },
    });
    expect("manifest" in edited).toBe(true);
    if (!("manifest" in edited)) return;
    expect(edited.manifest.ephemerals[0]).toMatchObject({
      id: "gza",
      role: "Smart Contracts",
      domain: "web3",
      identity: { name: "The GZA", emoji: "⛓️" },
    });
  });

  it("renders personal name and role instead of 'Spawns on demand' in memberCard, cardRoleLine, and displayNameOf", () => {
    const snapshot = {
      manifest: {
        coordinator: { id: "bobby-digital" },
        specialists: [],
        ephemerals: [
          {
            id: "gza",
            role: "Blockchain",
            purpose: "Solidity, Foundry, Base L2 contracts.",
            identity: { name: "GZA" },
          },
          {
            id: "ghostface",
            purpose: "DevOps: AKS, Kustomize, GitHub Actions. Skill reference: /tmp/ghostface/SKILL.md",
          },
        ],
      },
      members: [],
      ephemerals: [
        {
          id: "gza",
          role: "Blockchain",
          purpose: "Solidity, Foundry, Base L2 contracts.",
          identity: { name: "GZA" },
          applied: { model: "openai/gpt-6.2-sol" },
        },
        {
          id: "ghostface",
          purpose: "DevOps: AKS, Kustomize, GitHub Actions. Skill reference: /tmp/ghostface/SKILL.md",
          applied: { model: "openai/gpt-6.2-sol" },
        },
      ],
    };
    const { memberCard, cardRoleLine, displayNameOf } = loadUiHelpers()(snapshot);

    expect(displayNameOf("gza")).toBe("GZA");
    expect(displayNameOf("ghostface")).toBe("Ghostface");

    const gzaCard = memberCard(snapshot, {}, [], "gza")!;
    expect(gzaCard.name).toBe("GZA");
    expect(cardRoleLine(gzaCard)).toBe("Blockchain");

    const ghostCard = memberCard(snapshot, {}, [], "ghostface")!;
    expect(ghostCard.name).toBe("Ghostface");
    expect(cardRoleLine(ghostCard)).toBe("DevOps");
    expect(cardRoleLine(ghostCard)).not.toContain("Spawns on demand");
  });

  it("keeps an explicit ephemeral name that matches its ID", () => {
    const snapshot = { members: [], ephemerals: [{ id: "gza", identity: { name: "gza" } }] };
    const { memberCard, displayNameOf } = loadUiHelpers()(snapshot);

    expect(memberCard(snapshot, {}, [], "gza")?.name).toBe("gza");
    expect(displayNameOf("gza")).toBe("gza");
  });
});
