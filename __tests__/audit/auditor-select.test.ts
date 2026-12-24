import { describe, expect, it } from "vitest";
import {
  eliteModelRank,
  isEliteAuditorCandidate,
  selectImpartialAuditorModel,
} from "../../src/audit/auditor-select.js";
import type { CatalogModel } from "../../src/host/catalog/host-catalog.js";

function model(key: string, overrides: Partial<CatalogModel> = {}): CatalogModel {
  return {
    key,
    name: key,
    available: true,
    local: false,
    configured: true,
    isDefault: false,
    contextWindow: 200_000,
    ...overrides,
  };
}

describe("auditor-select", () => {
  it("declines both implicit and explicit remote grading in local-only mode", () => {
    const remote = model("openai/gpt-5.4");
    const pending = model("llama-cpp/pending", { local: true, available: null });
    const request = { catalog: [remote, pending], producingModels: [], modelRouting: "local-only" as const };
    expect(selectImpartialAuditorModel(request)).toBeNull();
    expect(selectImpartialAuditorModel({ ...request, explicitModel: remote.key })).toBeNull();
    expect(selectImpartialAuditorModel({ ...request, explicitModel: "llama-cpp/missing" })).toBeNull();
    expect(selectImpartialAuditorModel({ ...request, modelRouting: "prefer-local" })?.model).toBe(remote.key);
  });

  it("uses the verified local coordinator in an isolated review", () => {
    const local = model("local/assistant", { local: true });
    const catalog = [model("openai/gpt-5.4"), local];
    const request = { catalog, producingModels: [local.key], coordinatorModel: local.key };
    for (const modelRouting of ["prefer-local", "local-only"] as const) {
      expect(selectImpartialAuditorModel({ ...request, modelRouting })).toMatchObject({
        model: local.key, impartiality: "local-isolated",
      });
    }
    expect(selectImpartialAuditorModel({ ...request, modelRouting: "local-only", coordinatorModel: "local/other" })).toBeNull();
  });

  it("excludes local and lightweight/mini/flash/haiku/nano models from elite auditor candidates", () => {
    expect(isEliteAuditorCandidate(model("openai/gpt-5-mini"))).toBe(false);
    expect(isEliteAuditorCandidate(model("google/gemini-2.5-flash"))).toBe(false);
    expect(isEliteAuditorCandidate(model("anthropic/claude-haiku-4-5"))).toBe(false);
    expect(isEliteAuditorCandidate(model("openai/gpt-5-nano"))).toBe(false);
    expect(isEliteAuditorCandidate(model("mlx/qwen3-32b", { local: true }))).toBe(false);
    expect(isEliteAuditorCandidate(model("anthropic/claude-opus-4-6"))).toBe(true);
    expect(isEliteAuditorCandidate(model("openai/gpt-5.4"))).toBe(true);
    expect(isEliteAuditorCandidate(model("openai/gpt-5.4", { available: false }))).toBe(false);
    expect(isEliteAuditorCandidate(model("provider/standard"))).toBe(false);
    expect(eliteModelRank(model("anthropic/claude-opus-4-6"))).toBeGreaterThan(
      eliteModelRank(model("anthropic/claude-sonnet-4-6")),
    );
  });

  it("prefers an elite model from a different provider than the producing workflow models", () => {
    const picked = selectImpartialAuditorModel({
      catalog: [
        model("anthropic/claude-opus-4-6"),
        model("openai/gpt-5.4"),
        model("google/gemini-2.5-flash"),
      ],
      producingModels: ["anthropic/claude-sonnet-4-6"],
    });
    expect(picked).toMatchObject({
      model: "openai/gpt-5.4",
      provider: "openai",
      impartiality: "cross-provider-elite",
    });
  });

  it("falls back to same-provider-elite-isolated when only one provider offers elite models", () => {
    const picked = selectImpartialAuditorModel({
      catalog: [
        model("anthropic/claude-opus-4-6"),
        model("anthropic/claude-sonnet-4-6"),
      ],
      producingModels: ["anthropic/claude-sonnet-4-6"],
    });
    expect(picked).toMatchObject({
      model: "anthropic/claude-opus-4-6",
      provider: "anthropic",
      impartiality: "same-provider-elite-isolated",
    });
  });

  it("returns null rather than downgrading when only mini/flash/local models are available", () => {
    expect(
      selectImpartialAuditorModel({
        catalog: [
          model("openai/gpt-5-mini"),
          model("google/gemini-2.5-flash"),
          model("ollama/llama3:8b", { local: true }),
        ],
        producingModels: ["openai/gpt-5-mini"],
      }),
    ).toBeNull();
  });

  it("respects an explicit operator override", () => {
    expect(
      selectImpartialAuditorModel({
        catalog: [],
        producingModels: ["anthropic/claude-opus-4-6"],
        explicitModel: "openai/o3-pro",
      }),
    ).toMatchObject({
      model: "openai/o3-pro",
      provider: "openai",
      impartiality: "operator-override",
    });
  });

  it("leaves the producer provider unverified when the ledger records a bare model name", () => {
    expect(selectImpartialAuditorModel({
      catalog: [model("openai/gpt-5.4")],
      producingModels: ["claude-opus-4-6"],
    })?.impartiality).toBe("producer-provider-unknown");
  });
});
