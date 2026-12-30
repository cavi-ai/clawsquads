---
title: Presets and templates
description: The bundled squad presets and stock member templates.
order: 7
---

# Presets and templates

## Presets

List them with `openclaw clawsquads presets`. Build a squad from one:

```sh
openclaw clawsquads init --id <squad-id> --preset <name> --name "<Display name>" --up
```

Without `--preset` or an explicit coordinator, `init` builds `starter-squad`. Pass `--coordinator <agent-id>` with `--preset` to have an existing host agent lead the preset's squad. Guarded Delivery and Media Studio enable OpenShell. The other bundled presets use the host runtime unless you select a sandbox with `--backend openshell` or `--backend docker`.

| Preset | Use it to | Members | Workflows |
| --- | --- | --- | --- |
| `guarded-crew` | Research, build, review and prepare an approved release handoff, each member with its own network allowlist | planner; researcher, builder, reviewer | `ship-change` |
| `engineering-studio` | Audit a repository, build in isolation, review artifacts and polish UI | lead; builder, reviewer; ephemerals `auditor`, `hygiene`, `ui-craft` | `spec-build-audit-ship`, `repo-health-audit` |
| `starter-squad` | Plan, build and review a small task with stock templates | atlas; brick, hawk, scout | `plan-build-review` |
| `knowledge-lab` | Turn clips and source material into a verified executive brief | lead; librarian, analyst, synthesizer; ephemerals `clip-triage`, `fact-checker` | `ingest-to-brief` |
| `marketing-growth` | Prepare a campaign and deliver an approved launch packet | lead; strategist, copywriter, analyst; ephemerals `trend-scout`, `seo-auditor`, `ad-variant-writer` | `campaign-launch` |
| `media-production` | Coordinate music, voice, visuals, captions and release with configured media tools and verified artifact handoffs | lead; ephemerals `music`, `voice`, `visuals`, `captions`, `release` | `short-form-production`, `music-video-production` |
| `media-studio` | Produce and review episodes of an ongoing series, with private continuity notes for each lead | producer; audio, mixer, video, editor; ephemerals `sound-notes`, `cut-notes` | `episode-production`, `episode-review` |
| `librarian` | Run a fleet librarian that sanitizes clippings, routes candidates to domain leads and maintains team libraries | librarian; ephemerals `intake-elf`, `routing-elf`, `tidy-elf` | `clip-intake-and-route`, `promotion-and-curation`, `library-maintenance` |

### Guarded Delivery in detail

| Member | Role | Network |
| --- | --- | --- |
| `planner` | Coordinator | Policy default (denied) |
| `researcher` | Stages the upstream source and notes the change | `github` preset |
| `builder` | Implements the change | `npm` preset |
| `reviewer` | Reviews the result | None |

The `ship-change` workflow runs `research → build → review → release`; the release step waits for your approval.

## Stock templates

Five templates ship in `templates/`. Each is a package with a `CLAW.md` (identity, description, recommended prompts, tool grants) and assets.

| Reference | Name | Role |
| --- | --- | --- |
| `stock:coordinator` | Atlas | Plans work, splits it into Workboard cards, hands each card to the right member and checks the proof before closing it |
| `stock:builder` | Brick | Makes the change a card asks for, runs the checks and attaches the result as proof |
| `stock:reviewer` | Hawk | Reviews finished work and recorded checks against the card's acceptance criteria and records a verdict |
| `stock:researcher` | Scout | Finds and reads sources for a card and reports sourced findings |
| `stock:librarian` | Sage | Ingests and sanitizes clippings, deduplicates, promotes verified facts and maintains team libraries |

Use one on a member in the manifest:

```json
{ "id": "sage", "role": "librarian", "domain": "library", "source": "template", "template": "stock:librarian" }
```

Review a template's tool grants before use. Commands that provision template members accept `--acknowledge-template-risk` to acknowledge the host's trust warnings for local template projects.
