# Setup and runtime checks

With the project dependencies installed, run `pnpm test:setup-runtime` from the repository root.
This runs the Vitest suites whose paths contain `setup-runtime`. To reproduce just
the lifecycle checks, run `pnpm exec vitest run setup-runtime-lifecycle`.

## What runs locally

The lifecycle suite uses a new temporary directory for each test. It runs the
plugin's setup, manifest writer, registry, provisioning policy, workflow and
Workboard adapters against disposable data.

- **Install and upgrade:** A denied tool prevents setup. With access already
  available, setup installs the packaged skill, replaces an outdated copy and
  leaves an up-to-date copy alone. Applying a squad plan again preserves edits
  to the shared charter.
- **Concurrent changes:** Four competing patch upgrades must produce four distinct
  versions. Readers check complete snapshots. A stale edit must fail without
  adding a revision. The registry must pick up an equal-size edit with the same
  timestamp after invalidation. The concurrency case times out after eight seconds.
- **Dispatch:** A two-step workflow starts only the parent. Repeating the request
  reuses the cards. After the parent finishes, the child can start once, through
  either workflow resume or board dispatch.
- **Sandbox behavior:** Docker uses a shared mount. OpenShell uses attachment
  names instead of the mount. A known restricted OpenShell card must remain queued
  with a workspace confinement diagnostic and no start request.

## What is simulated

The host roster and configuration are fixtures. A file-backed stand-in handles
board requests, stores the cards sent by the plugin and simulates worker state
changes. The related suites also exercise profile imports, tool policies and
OpenShell checks with local fixtures. No live Gateway, deployed agents, container
daemon or OpenShell service is required. Passing these checks does not verify
package installation on a host, container isolation or live policy enforcement.
