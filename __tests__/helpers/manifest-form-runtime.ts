// The tab's manifest edit model, evaluated from the script the page is served.
import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { extractFunction, extractVarDecl, makeFn } from "./runtime-source.js";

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

const EDIT_MODEL_VARS = [
  "ID_PATTERN", "THINKING_VALUES", "PRIVATE_MEMORY_TOOLS", "SKIN_TOKEN_KEYS", "SKIN_SHAPE_FIELDS", "SKIN_SHAPE_DEFAULTS",
  "MEMORY_VAULT_MAX_LEN", "ABSOLUTE_PATH_RE", "ACP_ID_RE", "RUNTIME_CONTROL_CHAR_RE",
];
const EDIT_MODEL_FUNCTIONS = [
  "splitList", "capitalize", "resolveSkinShape", "manifestSpecialist", "manifestEphemeral", "formForEphemeral", "runsInOf", "applyRunsIn",
  "formForSquad", "projectRowsFromFields", "deriveDomain", "formForHostAgent", "formForTemplate", "applyMemoryFields", "applySquadForm",
  "applyMemberRuntime", "buildProposedManifest",
];

/** The edit model as PANEL_APP_SOURCE carries it, so every branch of buildProposedManifest runs the code the page runs. */
export function loadManifestFormHelpers(): ManifestFormHelpers {
  const body = [
    ...EDIT_MODEL_VARS.map((name) => extractVarDecl(PANEL_APP_SOURCE, name)),
    ...EDIT_MODEL_FUNCTIONS.map((name) => extractFunction(PANEL_APP_SOURCE, name)),
    "return { formForEphemeral: formForEphemeral, formForSquad: formForSquad, formForHostAgent: formForHostAgent, formForTemplate: formForTemplate, buildProposedManifest: buildProposedManifest };",
  ].join("\n");
  return makeFn(body)() as ManifestFormHelpers;
}
