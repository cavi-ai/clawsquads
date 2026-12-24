import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";

export function tempShared(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "swarm-test-"));
}

/** A squad with a coordinator, one specialist, one profile lane, and a gated four-step workflow. */
export function swarmManifest(sharedDir: string, extra: Record<string, unknown> = {}): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "video-studio",
    name: "Video Studio",
    sharedDir,
    privateRoot: path.join(sharedDir, "private"),
    sharedMount: "/squad",
    coordinator: { id: "director", role: "producer", model: "model-lead", effort: "high" },
    specialists: [{ id: "composer", role: "audio", domain: "audio", skills: ["mixing"] }],
    ephemerals: [
      { id: "visuals", purpose: "Scene renders", owner: "director", model: "model-fast", thinking: "low", tools: { allow: ["read", "exec"] }, skills: ["render"] },
    ],
    sandbox: { enabled: false },
    workflows: [
      {
        id: "release-video",
        name: "Release Video",
        goal: "Produce a short video with parallel audio and visual lanes",
        steps: [
          { id: "brief", title: "Lock brief", runner: "director", outputs: ["out/brief.md"] },
          { id: "audio", title: "Compose track", runner: "composer", needs: ["brief"], inputs: ["out/brief.md"], outputs: ["out/audio.wav"], check: "Waveform has no clipping" },
          { id: "scenes", title: "Render scenes", runner: "director", ephemeral: "visuals", needs: ["brief"], inputs: ["out/brief.md"], outputs: ["out/scenes.json"] },
          { id: "approve", title: "Final approval", runner: "director", needs: ["audio", "scenes"], approval: { prompt: "Approve final video?" } },
        ],
      },
    ],
    ...extra,
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}
