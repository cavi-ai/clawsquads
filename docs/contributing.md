---
title: Contributing
description: Set up a development environment, run the checks and submit changes.
order: 12
---

# Contributing

## Setup

Requirements: Node.js 24.16 or later on 24.x, or 26.1 or later (CI runs 26), and pnpm 10.

```sh
pnpm install --frozen-lockfile
```

## Scripts

| Script | Does |
| --- | --- |
| `pnpm build` | Compiles the plugin, bundles the Control UI and writes build info |
| `pnpm typecheck` | Type-checks the plugin and the Control UI |
| `pnpm lint` | Type-checks the tab modules, then runs ESLint |
| `pnpm test` | Runs the test suite with Vitest |
| `pnpm sync:local` | Builds and installs the plugin into the local OpenClaw Gateway without restarting it |
| `pnpm tour` | Runs the scripted UI tour |
| `pnpm preview` | Builds and serves a local preview of the Control UI |

`pnpm typecheck` and `pnpm build` both report unused local variables and parameters in the root TypeScript project.

CI runs on pull requests unless every change matches an ignored path. The workflow ignores `docs/**`, root Markdown files, and `LICENSE`.

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm build
pnpm lint
pnpm test --pool=threads --maxWorkers=4 --no-isolate
```

CI also generates a package file list with `npm pack --dry-run --json` after the build and verifies it with `scripts/verify-package.mjs`. Run `pnpm typecheck` before you push.

## Project layout

| Path | Contents |
| --- | --- |
| `src/` | Plugin source: CLI, tools, manifest, workflow, ledger, library, OpenShell integration, Control UI |
| `presets/` | Bundled squad presets |
| `templates/` | Stock member templates |
| `skills/` | Skills for agents that build teams, design workflows and curate the library |
| `clawclip/` | The ClawClip browser extension |
| `docs/` | This documentation |
| `__tests__/` | Tests |
| `openclaw.plugin.json` | Plugin manifest and configuration schema |

## Engineering standards

- Zero legacy fallbacks, backwards-compatibility shims, or SQLite `ALTER TABLE` / `pragma_table_info` schema migrations in `src/` or `index.ts`.
- Every file under `src/`, `scripts/`, `bin/`, `__tests__/`, and `tour/` stays at 700 lines or fewer.
- Every function under `src/` stays at 200 lines or fewer.
- Every test proves real behavior, a failure mode, or a contract boundary. Delete tests that only cover removed code.
- Enforced automatically by `__tests__/file-size.test.ts` and CI.

## Making a change

1. Branch from `main`.
2. Keep the change focused and add or update tests that prove the behavior.
3. Run `pnpm build`, `pnpm typecheck`, `pnpm lint` and `pnpm test`.
4. Open a pull request describing what changed and why.

Docs live in `docs/` as plain Markdown with `title`, `description` and `order` front matter. Verify every command, flag and field against the code before documenting it.

## Reporting security issues

Do not open a public issue. See [SECURITY.md](../SECURITY.md).

## License

Contributions are licensed under the MIT License.
