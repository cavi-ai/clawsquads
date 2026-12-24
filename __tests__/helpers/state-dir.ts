// Every test file gets its own OpenClaw state directory, so no test writes under the real one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";

// CI reuses worker threads and the host SDK. Reload project modules for each file's state directory.
vi.resetModules();
process.env.OPENCLAW_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-state-"));
