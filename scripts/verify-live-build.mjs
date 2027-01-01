import { spawnSync } from "node:child_process";
import path from "node:path";
import { formatBuildInfo, GATEWAY_BUILD_ARGS, parseGatewayBuildOutput, readBuildInfo, sameBuild } from "../src/build-info.ts";
import { parseJsonOutput } from "../src/cli/cli-output.ts";

const [openclaw, dist, mode] = process.argv.slice(2);
const staged = readBuildInfo(dist);
if (!staged.builtAt) {
  console.error(`No build timestamp in ${path.join(dist, "build-info.json")}. Run pnpm build before installing.`);
  process.exit(1);
}
if (mode === "--check-stamp") process.exit(0);

const result = spawnSync(openclaw, GATEWAY_BUILD_ARGS, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
const live = result.status === 0 ? parseGatewayBuildOutput(result, parseJsonOutput) : { unreachable: "the squad status call failed" };
if (!live.build || !sameBuild(live.build, staged)) {
  console.error(`Expected the gateway to serve ${formatBuildInfo(staged)} built ${staged.builtAt}.`);
  if (live.build) console.error(`Gateway reported ${formatBuildInfo(live.build)} built ${live.build.builtAt}.`);
  else console.error(`Gateway build unavailable: ${live.unreachable}`);
  process.exitCode = 1;
} else {
  console.log(`   gateway running ${formatBuildInfo(live.build)} built ${live.build.builtAt}`);
}
