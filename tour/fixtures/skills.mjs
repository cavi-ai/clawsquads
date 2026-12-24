// The crew's skill changes: what the host's Skill workshop lists for each member, the copies of
// SKILL.md it saved before each change, and the rows the plugin's ledger keeps of them.
const HOUR = 3600000;
const DAY = 24 * HOUR;

const head = (name, description) => "---\nname: " + name + "\ndescription: " + description + "\n---\n\n";
const TRIAGE = head("source-triage", "Rank sources before reading them") + "# Source triage\n\n";
const TRIAGE_FIRST = TRIAGE + "1. Search for the claim and collect every source that states it.\n2. Read the top three results.\n3. Record each fact with its link.\n";
const TRIAGE_SECOND = TRIAGE + "1. Search primary sources first: filings, docs and the vendor's own pages.\n2. Add commentary only where no primary source states the fact.\n3. Read the top three results.\n4. Record each fact with its link.\n";
const TRIAGE_NOW = TRIAGE + "1. Search primary sources first: filings, docs and the vendor's own pages.\n2. Add commentary only where no primary source states the fact.\n3. Check the publication date. For prices and versions, drop a source older than twelve months.\n4. Read the top three results.\n5. Record each fact with its link and its date.\n";
const CHECKLIST_NOW = head("release-checklist", "Steps before a page goes live") + "# Release checklist\n\n1. Run the form with a real address and a mistyped one.\n2. Check the page at phone width.\n3. Ask the reviewer for a pass before the link is shared.\n";

/** Newest first, as the host lists them. */
export function skillFeed(now) {
  return [
    { id: "chg-triage-3", agentId: "crew-scout", skillName: "source-triage", action: "patch", actor: "review", versionId: "triage-2", createdAtMs: now - 2 * HOUR, summary: "Added a date check: the competitor table came back with last year's prices." },
    { id: "chg-triage-2", agentId: "crew-scout", skillName: "source-triage", action: "patch", actor: "agent", versionId: "triage-1", createdAtMs: now - 3 * DAY, summary: "Primary sources first: two cards cited commentary where the vendor's page had the number." },
    { id: "chg-checklist-1", agentId: "crew-brick", skillName: "release-checklist", action: "create", actor: "agent", createdAtMs: now - 5 * DAY, summary: "Wrote down the steps of the signup form release so the next one starts from a list." },
    { id: "chg-triage-1", agentId: "crew-scout", skillName: "source-triage", action: "create", actor: "agent", createdAtMs: now - 9 * DAY, summary: "Wrote down how the pricing research card ranked its sources." },
  ];
}

const COPIES = {
  "crew-scout/source-triage/triage-1": TRIAGE_FIRST,
  "crew-scout/source-triage/triage-2": TRIAGE_SECOND,
  "crew-scout/source-triage/": TRIAGE_NOW,
  "crew-brick/release-checklist/": CHECKLIST_NOW,
};

/** SKILL.md of a member's skill as it is now, or as the host saved it under a version id. */
export function skillCopy(agentId, name, versionId) {
  return COPIES[agentId + "/" + name + "/" + (versionId ?? "")];
}

export function skillLedgerRows(now) {
  const rows = skillFeed(now).map((change) => {
    const occurredAt = new Date(change.createdAtMs).toISOString();
    const action = change.action === "create" ? "created" : "updated";
    return { id: [occurredAt, change.agentId, change.skillName, action].join(":"), agentId: change.agentId, skillName: change.skillName, action, source: "workshop", occurredAt };
  });
  const installed = new Date(now - 12 * DAY).toISOString();
  rows.push({ id: installed + ":crew-atlas:web-search:updated", agentId: "crew-atlas", skillName: "web-search", action: "updated", source: "clawhub", occurredAt: installed });
  return rows;
}
