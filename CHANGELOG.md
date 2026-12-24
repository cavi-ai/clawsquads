# Changelog

## [Unreleased]

### Fixed

- Loading the member skill before the template module no longer causes a
  startup error in Node.js.

- Setup now skips missing host workspaces instead of creating them. It respects
  inherited tool restrictions and wildcard rules, and `doctor` distinguishes
  denied worker tools from missing sandbox grants.
- OpenShell now rejects creation policies that do not explicitly start offline.
  In `non-main` mode, only the attached agent's exact main session is exempt
  from the runtime policy check.
- [Restricted card dispatch](docs/dispatch-confinement.md) now explains when a
  sandbox cannot confine work to the local workspace. Workflow resume leaves
  known incompatible cards in place instead of trying to start them.

### Added

- [Profile resets](docs/profile-model-reset.md): `profile import` can now clear
  an existing profile's model override with `--reset-model`, its skill list
  with `--reset-skills`, or both. Omitting these fields alone preserves them.
- [Setup and runtime checks](docs/setup-runtime.md): `pnpm test:setup-runtime` exercises
  setup, upgrades, profile imports and dispatch with local fixtures. It does
  not verify a live Gateway or sandbox.
