import { spawnSync } from "node:child_process";
import { formatBuildInfo, readBuildInfo } from "../dist/src/build-info.js";
import { readGatewayBuild, sameBuild } from "../dist/src/squad/lifecycle/install-checks.js";

const [openclaw, dist] = process.argv.slice(2);
const staged = readBuildInfo(dist);
const live = await readGatewayBuild(async (args) => {
  const { status, stdout, stderr } = spawnSync(openclaw, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return { code: status ?? 1, stdout, stderr };
});
if (!staged.builtAt || !live.build || !sameBuild(live.build, staged)) {
  console.error(`Expected the gateway to serve ${formatBuildInfo(staged)} built ${staged.builtAt}.`);
  if (live.build) console.error(`Gateway reported ${formatBuildInfo(live.build)} built ${live.build.builtAt}.`);
  process.exitCode = 1;
} else {
  console.log(`   gateway running ${formatBuildInfo(live.build)} built ${live.build.builtAt} without a restart`);
}
