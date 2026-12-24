---
name: apply-squad
description: Apply a squad plan another agent filed with ClawSquads. Ask the operator to approve it with squad_apply, then prove and report the new squad.
---

# Apply a squad

Another agent planned a squad with the user and filed it as a ClawSquads proposal. You ask the operator to approve it and ClawSquads creates it. Never write `squad.json`, add agents or edit config by hand for a proposal, and never say the squad exists before ClawSquads tells you it was created.

## Gather

- The proposal id and the squad id, from the message that started this turn.
- The squads this gateway already serves:

```
openclaw clawsquads list --json
```

## Mutate

Call `squad_apply` with `proposalId`. The operator gets an approval prompt that lists the members and the config changes. Nothing changes before they allow it.

- Allowed: the tool answers "Approved". End your turn. ClawSquads creates the squad when the turn ends and sends you the result in this session.
- Denied or timed out: nothing changed. Say so and stop. The proposal stays pending in the ClawSquads tab.
- Approval unavailable: no approval surface is connected, so nothing changed. Say that the operator approves the proposal in the ClawSquads tab, and stop.
- Refused before the prompt: report the reason as written. Do not retry with another id.

## Repair

When the result says the squad was not applied, read its reasons.

- `gateway has work in flight`: the gateway was busy and the proposal is still pending. The operator can approve it in the ClawSquads tab once the gateway is idle.
- `is no longer pending`: the operator approved or rejected it in the ClawSquads tab. Run the Prove commands and report whether the squad exists.
- A member failed to install: the command below names what is missing. Report its findings; change nothing unless the operator asks.

```
openclaw clawsquads doctor --squad <id>
```

## Prove

After the result says the squad was created:

```
openclaw clawsquads status --squad <id> --json
openclaw clawsquads doctor --squad <id>
```

Every member is installed and doctor reports no error. If a command is unavailable, report that exact blocker.

## Report

The squad id and name, each member and how it was added, what the operator approved, the doctor result, and anything left for the operator. Say that the squad opens in the ClawSquads tab.
