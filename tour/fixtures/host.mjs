// The host CLI as the plugin's command runner sees it: each command the panel issues is answered
// from the fixtures. Anything else fails the way an unconfigured key or missing command does.
import { CREW_HISTORIES, crewCards, devCards } from "./cards.mjs";
import { skillCopy, skillFeed } from "./skills.mjs";

const ok = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
const unset = (key) => ({ code: 1, stdout: JSON.stringify({ ok: false, error: { message: "config path " + key + " is valid but unset" } }), stderr: "" });
export const GATEWAY_SANDBOX = { mode: "all", backend: "openshell" };
export const OPENSHELL_PLUGIN = { enabled: true, config: { mode: "mirror" } };
const MODELS = ["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5"];
const SKILLS = [
  { name: "workboard", description: "Read and update cards on the squad board", emoji: "📋", eligible: true, source: "openclaw-bundled", bundled: true },
  { name: "knowledge", description: "Look up and record shared facts", emoji: "📚", eligible: true, source: "openclaw-bundled", bundled: true },
  { name: "web-search", description: "Search the web and read pages", emoji: "🔎", eligible: true, source: "openclaw-bundled", bundled: true },
];

/** `state.roster` and `state.stores` are filled in by the home builder once the squads exist. */
export function createHost(now = Date.now) {
  const state = { roster: [], stores: {}, delegation: {}, config: {} };
  const boards = { crew: () => crewCards(now()), dev: () => devCards(now()) };

  const run = async (args) => {
    const [cmd, sub, third] = args;
    if (cmd === "agents" && sub === "list") return ok(state.roster);
    if (cmd === "models" && sub === "list") return ok({ count: MODELS.length, models: MODELS.map((key) => ({ key, name: key.split("/")[1], available: true, local: false, tags: [] })) });
    if (cmd === "skills" && sub === "list") return ok({ skills: SKILLS, workspaceDir: state.roster.find((a) => a.id === args[args.indexOf("--agent") + 1])?.workspace });
    if (cmd === "workboard" && sub === "list") {
      const cards = boards[args[args.indexOf("--board") + 1]];
      return ok({ cards: cards ? cards() : [] });
    }
    if (cmd === "workboard" && sub === "show") {
      const found = Object.values(boards).flatMap((cards) => cards()).find((c) => c.id === third);
      return found ? ok({ card: found }) : { code: 1, stdout: "", stderr: "card " + third + " not found" };
    }
    if (cmd === "gateway" && sub === "call" && third === "chat.history") {
      const { sessionKey } = JSON.parse(args[args.indexOf("--params") + 1]);
      return ok({ messages: CREW_HISTORIES[sessionKey] ?? [] });
    }
    if (cmd === "gateway" && sub === "call" && third === "skills.workshop.changes") {
      const { agentId } = JSON.parse(args[args.indexOf("--params") + 1]);
      return ok({ changes: skillFeed(now()).filter((change) => change.agentId === agentId) });
    }
    if (cmd === "gateway" && sub === "call" && third === "skills.workshop.read") {
      const { agentId, name, versionId } = JSON.parse(args[args.indexOf("--params") + 1]);
      const content = skillCopy(agentId, name, versionId);
      if (content === undefined) return { code: 1, stdout: "", stderr: 'Skill "' + name + '" has no version "' + versionId + '".' };
      return ok({ name, filePath: "SKILL.md", content, files: ["SKILL.md"] });
    }
    if (cmd === "skills" && sub === "workshop" && third === "changes") {
      return ok({ changes: skillFeed(now()).filter((change) => change.agentId === args[args.indexOf("--agent") + 1]) });
    }
    if (cmd === "gateway" && sub === "call" && third === "workboard.boards.list") {
      return ok({ boards: [{ id: "crew", name: "Crew" }, { id: "dev", name: "Dev" }] });
    }
    if (cmd === "config" && sub === "get") {
      const key = third;
      if (key === "agents.entries") return ok(state.delegation);
      if (key === "plugins.entries.clawsquads.hooks") return ok({ allowConversationAccess: true });
      if (key === "plugins.slots.memory") return ok("knowledge");
      if (key === "plugins.entries.knowledge.enabled") return ok(true);
      if (key === "plugins.entries.knowledge.config.stores") return ok(state.stores);
      if (key === "agents.defaults.sandbox") return ok(GATEWAY_SANDBOX);
      if (key === "plugins.entries.openshell") return ok(OPENSHELL_PLUGIN);
      if (key === "agents.defaults.model") return ok({ primary: MODELS[1] });
      const value = key.split(".").reduce((entry, part) => entry && Object.hasOwn(entry, part) ? entry[part] : undefined, state.config);
      if (value !== undefined) return ok(value);
      return unset(key);
    }
    return { code: 1, stdout: "", stderr: "preview: \"" + args.join(" ") + "\" is not available without a gateway" };
  };
  return { run, state };
}
