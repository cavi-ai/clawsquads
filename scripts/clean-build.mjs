import { rmSync } from "node:fs";

// Rebuild the generated source tree so renamed modules and tab chunks do not ship twice.
rmSync(new URL("../dist/src/", import.meta.url), { recursive: true, force: true });
