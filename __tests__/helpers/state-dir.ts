// Every test file gets its own OpenClaw state directory, so no test writes under the real one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.OPENCLAW_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-state-"));
