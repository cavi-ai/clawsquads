import { loadPreset, type PresetShape } from "../../src/templates/presets.js";

export async function privateStudio(): Promise<PresetShape> {
  const preset = await loadPreset("media-studio");
  preset.sandbox = { enabled: true, backend: "openshell" };
  preset.ephemerals = ([["audio", "sound-notes"], ["video", "cut-notes"]] as const).map(([owner, id]) => ({
    id, owner, purpose: "Recall series continuity decisions.", memory: "private",
    tools: { allow: ["read", "write", "memory_search", "memory_get"] }, identity: { avatar: "stock-avatar:" + id },
  }));
  for (const workflow of preset.workflows!) {
    for (const step of workflow.steps) {
      const profile = preset.ephemerals.find(entry => entry.owner === step.runner);
      if (profile) {
        step.ephemeral = profile.id;
        step.ephemeralMode = "context";
      }
    }
  }
  return preset;
}
