// The tab's manifest edit model, as the script the page is served runs it.
import { loadTab } from "./tab-script.js";

export type SquadForm = { kind: string; id: string; isNew: boolean; fields: Record<string, string> };
export type ManifestFormHelpers = {
  formForEphemeral: (snapshot: { manifest: unknown }, id: string) => SquadForm;
  formForSquad: (snapshot: { manifest: unknown }) => SquadForm;
  formForHostAgent: (
    catalog: { agents: { ok: boolean; data?: { id: string; inSquad?: string; workspace?: string; name?: string }[] } },
    takenDomains?: Set<string>,
  ) => SquadForm;
  formForTemplate: () => SquadForm;
  buildProposedManifest: (snapshot: { manifest: unknown }, form: SquadForm, action?: string) => { manifest?: Record<string, unknown>; errors?: string[] };
};

/** The edit model of the tab script, so every branch of buildProposedManifest runs the code the page runs. */
export function loadManifestFormHelpers(): ManifestFormHelpers {
  return loadTab() as unknown as ManifestFormHelpers;
}
