---
name: squad-library
description: Use the squad's shared library on the Knowledge plugin — search before starting a card, remember durable facts with their source, and ask the librarian to promote a fact to the team library.
---

# Squad library

Use the Knowledge steps below only when the squad has a configured store and those tools are available.
Read `LIBRARY.md` when your current session has a shared folder. On OpenShell, use `squad_handoff`
for a declared input on your Workboard card. Keep the working copy in your private workspace.

When Knowledge is unavailable, search with `squad_memory_recall` and keep sourced facts in the
appropriate member, domain or squad scope with `squad_memory_store`. Verify with another recall.
Ask the librarian about team publication. Leave the Gateway's memory provider unchanged.

## 1. Search before you start

At the start of every card, look up what the squad already knows:

- `knowledge_lookup` resolves an exact name, id or alias.
- `knowledge_grep` searches titles, aliases and bodies by words.
- `knowledge_recall` summarises what the library holds on a subject.

Open a hit with `knowledge_record` before you rely on it. If the search finds nothing, say so in your
card comment instead of assuming.

## 2. Remember durable facts

When a card teaches you something the squad will need again (a decision, a constraint, a name, a
number), save it with `knowledge_remember`:

- Give the attribution (who or what said it) and the exact passage that supports the claim.
- Save one claim per item, in plain words, with its kind.
- Never save a guess, your own inference, or a status that will be stale tomorrow.

Read the saved record back with `knowledge_record` to confirm what was stored.

## 3. Team library or your own notes

In a team library every member's saves are visible to the whole squad, so only save what you can
source. Drafts and unverified notes stay in your own workspace files.

## 4. Ask the librarian for a promotion

To put a fact in the team library with a second check, or to ingest a file or a clip, do not publish
it yourself. Comment on the librarian's card, or assign it a card, that carries:

- the fact in one sentence,
- the source and the passage that supports it,
- why other members need it.

The librarian checks the source, looks for a duplicate and publishes it, then answers on your card
with the record id.

## 5. Report a wrong record

Name the record id, what it says and what the source says instead. The librarian corrects it so the
earlier version stays in history. Do not try to delete or overwrite it.
