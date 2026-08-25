import { describe, expect, it } from "vitest";

import {
  AuthenticationError,
  ProviderRegistry,
  createOpenAICompatibleAdapter,
  type ProviderAdapter,
} from "../src/pi-runtime/providers/provider-registry.js";
import {
  ModelRegistry,
  type ModelDefinition,
} from "../src/pi-runtime/providers/model-registry.js";
import { AuthStore, type AuthProfile } from "../src/pi-runtime/providers/auth-store.js";
import { UsageTracker, redactTelemetry } from "../src/pi-runtime/providers/usage.js";
import type { ModelProvider, ModelRequest } from "../src/llm/provider.js";

const textRequest: ModelRequest = {
  messages: [{ role: "user", content: "hello" }],
};

const models: ModelDefinition[] = [
  {
    provider: "openai",
    id: "gpt-teaching",
    capabilities: {
      inputTypes: ["text", "image"],
      toolCalling: true,
      thinking: false,
      contextWindow: 128_000,
      maxTokens: 4_096,
      pricing: {
        inputPerMillion: 2.5,
        outputPerMillion: 10,
        cacheReadPerMillion: 1,
        cacheWritePerMillion: 1,
      },
    },
    metadata: { family: "teaching", tier: "standard" },
  },
  {
    provider: "fake-json",
    id: "reasoner",
    capabilities: {
      inputTypes: ["text"],
      toolCalling: false,
      thinking: true,
      contextWindow: 16_000,
      maxTokens: 2_000,
      pricing: {
        inputPerMillion: 1,
        outputPerMillion: 2,
        cacheReadPerMillion: 0.5,
        cacheWritePerMillion: 0.5,
      },
    },
  },
  {
    provider: "fake-json",
    id: "tool-user",
    capabilities: {
      inputTypes: ["text"],
      toolCalling: true,
      thinking: false,
      contextWindow: 8_000,
      maxTokens: 1_000,
      pricing: {
        inputPerMillion: 1,
        outputPerMillion: 2,
        cacheReadPerMillion: 0.5,
        cacheWritePerMillion: 0.5,
      },
    },
  },
];

function fakeJsonAdapter(seen: { protocol?: string; token?: string }): ProviderAdapter {
  return {
    protocol: "fake-json-v1",
    create({ auth }) {
      seen.protocol = "fake-json-v1";
      seen.token = auth?.accessToken;
      const provider: ModelProvider = {
        async *stream() {
          yield { type: "status", status: "fake-json-adapter" };
          yield { type: "done", reason: "stop" };
        },
      };
      return provider;
    },
  };
}

describe("S14 provider runtime", () => {
  it("looks up capabilities and selects models within provider scope", () => {
    const registry = new ModelRegistry(models);

    expect(registry.list({ provider: "fake-json", toolCalling: true })).toEqual([
      models[2],
    ]);
    expect(registry.scope("fake-json")).toEqual([models[1], models[2]]);
    expect(
      registry.select({
        provider: "fake-json",
        thinking: true,
        inputType: "text",
      }),
    ).toEqual(models[1]);
    expect(registry.select({ provider: "fake-json", id: "missing" })).toBeUndefined();
  });

  it("validates, exposes, and freezes provider and model metadata", () => {
    const modelMetadata = { family: "immutable", nested: { version: 1 } };
    const model: ModelDefinition = {
      provider: "metadata-provider",
      id: "metadata-model",
      metadata: modelMetadata,
      capabilities: {
        inputTypes: ["text"],
        toolCalling: false,
        thinking: false,
        contextWindow: 1_000,
        maxTokens: 100,
        pricing: {},
      },
    };
    const registry = new ModelRegistry([model]);
    const providerMetadata = {
      family: "metadata-provider",
      nested: { region: "local" },
    };
    const providerRegistry = new ProviderRegistry(registry, new AuthStore({ env: {} }));
    providerRegistry.register({
      id: "metadata-provider",
      metadata: providerMetadata,
      requiresAuth: false,
      adapter: fakeJsonAdapter({}),
    });

    modelMetadata.family = "mutated";
    modelMetadata.nested.version = 2;
    providerMetadata.family = "mutated";
    model.capabilities.inputTypes.push("image");
    model.id = "mutated-id";

    expect(registry.list()).toEqual([
      expect.objectContaining({
        id: "metadata-model",
        metadata: { family: "immutable", nested: { version: 1 } },
      }),
    ]);
    expect(providerRegistry.list()[0]).toEqual(
      expect.objectContaining({
        id: "metadata-provider",
        metadata: { family: "metadata-provider", nested: { region: "local" } },
      }),
    );
    expect(Object.isFrozen(registry.list()[0])).toBe(true);
    expect(Object.isFrozen(providerRegistry.list()[0])).toBe(true);

    return providerRegistry
      .resolveRequest({
        provider: "metadata-provider",
        model: "metadata-model",
        request: textRequest,
      })
      .then((resolved) => {
        expect(resolved.modelMetadata).toEqual({
          family: "immutable",
          nested: { version: 1 },
        });
        expect(resolved.providerMetadata).toEqual({
          family: "metadata-provider",
          nested: { region: "local" },
        });
      });
  });

  it("resolves OpenAI-compatible and non-OpenAI adapters without conflating protocols", async () => {
    const auth = new AuthStore({
      env: {
        OPENAI_API_KEY: "fixture-value-env",
        FAKE_JSON_ACCESS_TOKEN: "fixture-value-oauth",
      },
    });
    const modelRegistry = new ModelRegistry(models);
    const fakeSeen: { protocol?: string; token?: string } = {};
    const registry = new ProviderRegistry(modelRegistry, auth);
    registry.register({
      id: "openai",
      metadata: { family: "openai-compatible" },
      adapter: createOpenAICompatibleAdapter({ baseUrl: "https://example.invalid" }),
    });
    registry.register({ id: "fake-json", adapter: fakeJsonAdapter(fakeSeen) });

    const openai = await registry.resolveRequest({
      provider: "openai",
      model: "gpt-teaching",
      request: textRequest,
    });
    const fake = await registry.resolveRequest({
      provider: "fake-json",
      model: "reasoner",
      request: textRequest,
    });

    expect(openai.modelProvider.constructor.name).toBe("OpenAICompatibleProvider");
    expect(fake.modelProvider).not.toBe(openai.modelProvider);
    expect(fakeSeen).toEqual({
      protocol: "fake-json-v1",
      token: "fixture-value-oauth",
    });
    expect(fake.capabilities).toEqual(models[1]!.capabilities);
    expect(openai.providerMetadata).toEqual({ family: "openai-compatible" });
    expect(openai.modelMetadata).toEqual(models[0]!.metadata);
  });

  it("reports provider, model, and authentication resolution errors", async () => {
    const registry = new ProviderRegistry(
      new ModelRegistry(models),
      new AuthStore({ env: {} }),
    );
    registry.register({ id: "fake-json", adapter: fakeJsonAdapter({}) });

    await expect(
      registry.resolveRequest({
        provider: "missing",
        model: "reasoner",
        request: textRequest,
      }),
    ).rejects.toMatchObject({ code: "provider-not-found" });
    await expect(
      registry.resolveRequest({
        provider: "fake-json",
        model: "missing",
        request: textRequest,
      }),
    ).rejects.toMatchObject({ code: "model-not-found" });
    await expect(
      registry.resolveRequest({
        provider: "fake-json",
        model: "reasoner",
        request: textRequest,
      }),
    ).rejects.toBeInstanceOf(AuthenticationError);
  });

  it("uses environment credentials before profiles and keeps OAuth behind an injected boundary", async () => {
    const profile: AuthProfile = {
      id: "profile-1",
      provider: "fake-json",
      type: "api-key",
      apiKey: "fixture-value-profile",
    };
    const store = new AuthStore({
      env: { FAKE_JSON_API_KEY: "fixture-value-env" },
      profiles: [profile],
    });
    const envResolved = await store.resolve("fake-json");
    expect(envResolved).toMatchObject({ type: "api-key", apiKey: "fixture-value-env" });
    expect(JSON.stringify(envResolved)).not.toContain("fixture-value-env");

    const oauthResolved = await new AuthStore({
      env: {},
      oauth: {
        async resolve(provider) {
          return provider === "fake-json"
            ? {
                id: "oauth-1",
                provider,
                type: "oauth",
                accessToken: "fixture-value-oauth",
              }
            : undefined;
        },
      },
    }).resolve("fake-json");
    expect(oauthResolved).toMatchObject({
      type: "oauth",
      accessToken: "fixture-value-oauth",
    });
    expect(JSON.stringify(oauthResolved)).not.toContain("fixture-value-oauth");
  });

  it("aggregates token, cache, rounded cost, and context-window telemetry", () => {
    const tracker = new UsageTracker({ costPrecision: 6, telemetryEnabled: true });
    tracker.record({
      provider: "openai",
      model: "gpt-teaching",
      sessionId: "session-1",
      inputTokens: 3,
      outputTokens: 4,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
      contextTokens: 900,
      contextWindow: 1_000,
      updateMode: "delta",
      pricing: models[0]!.capabilities.pricing,
      metadata: { prompt: "do not retain", apiKey: "fixture-value-metadata" },
    });
    tracker.record({
      provider: "openai",
      model: "gpt-teaching",
      sessionId: "session-1",
      inputTokens: 10,
      outputTokens: 5,
      contextTokens: 700,
      contextWindow: 1_000,
      updateMode: "delta",
      pricing: models[0]!.capabilities.pricing,
    });

    expect(tracker.summary("session-1")).toEqual({
      inputTokens: 13,
      outputTokens: 9,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
      totalTokens: 25,
      cost: {
        input: (3 * 2.5) / 1_000_000 + (10 * 2.5) / 1_000_000,
        output: 0.00009,
        cacheRead: 0.000002,
        cacheWrite: 0.000001,
        total: 0.000126,
        unknown: false,
        diagnostics: [],
      },
      context: {
        latestTokens: 700,
        contextWindow: 1_000,
        utilization: 0.7,
        overflow: false,
        overflowTokens: 0,
      },
    });

    const telemetry = tracker.redactedTelemetry();
    expect(telemetry).toHaveLength(2);
    expect(JSON.stringify(telemetry)).not.toContain("do not retain");
    expect(JSON.stringify(telemetry)).not.toContain("fixture-value-metadata");
    expect(telemetry[0]).toMatchObject({ provider: "openai", model: "gpt-teaching" });
  });

  it("keeps unknown prices explicit and preserves valid zero prices", () => {
    const registry = new ModelRegistry([
      {
        provider: "unknown-price",
        id: "free-or-unknown",
        capabilities: {
          inputTypes: ["text"],
          toolCalling: false,
          thinking: false,
          contextWindow: 1_000,
          maxTokens: 100,
          pricing: {},
        },
      },
    ]);
    expect(
      registry.select({ provider: "unknown-price", id: "free-or-unknown" }),
    ).toEqual(
      expect.objectContaining({
        capabilities: expect.objectContaining({ pricing: {} }),
      }),
    );

    const tracker = new UsageTracker();
    tracker.record({
      provider: "unknown-price",
      model: "free-or-unknown",
      inputTokens: 10,
      outputTokens: 5,
      pricing: { inputPerMillion: 0 },
    });
    expect(tracker.summary().cost).toEqual({
      input: 0,
      output: undefined,
      cacheRead: undefined,
      cacheWrite: undefined,
      total: undefined,
      unknown: true,
      diagnostics: [
        "output price is unknown",
        "cacheRead price is unknown",
        "cacheWrite price is unknown",
      ],
    });
  });

  it("uses idempotent snapshots and duplicate-safe deltas for request updates", () => {
    const tracker = new UsageTracker();
    const pricing = models[0]!.capabilities.pricing;
    tracker.record({
      requestId: "snapshot-1",
      updateMode: "snapshot",
      provider: "openai",
      model: "gpt-teaching",
      inputTokens: 10,
      outputTokens: 2,
      contextTokens: 100,
      contextWindow: 200,
      pricing,
    });
    tracker.record({
      requestId: "snapshot-1",
      updateMode: "snapshot",
      provider: "openai",
      model: "gpt-teaching",
      inputTokens: 12,
      contextTokens: 120,
      pricing,
    });
    tracker.record({
      requestId: "snapshot-1",
      updateMode: "snapshot",
      provider: "openai",
      model: "gpt-teaching",
      inputTokens: 12,
      pricing,
    });
    tracker.record({
      requestId: "delta-1",
      updateMode: "delta",
      provider: "openai",
      model: "gpt-teaching",
      inputTokens: 3,
      outputTokens: 1,
      pricing,
    });
    tracker.record({
      requestId: "delta-1",
      updateMode: "delta",
      provider: "openai",
      model: "gpt-teaching",
      inputTokens: 3,
      outputTokens: 1,
      pricing,
    });

    expect(tracker.summary()).toMatchObject({
      inputTokens: 15,
      outputTokens: 3,
      totalTokens: 18,
      context: { latestTokens: 120, contextWindow: 200, overflow: false },
    });
  });

  it("rounds only the final total and reports context overflow", () => {
    const tracker = new UsageTracker({ costPrecision: 0 });
    tracker.record({
      provider: "rounding",
      model: "low-precision",
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 1,
      cacheWriteTokens: 1,
      contextTokens: 1_200,
      contextWindow: 1_000,
      pricing: {
        inputPerMillion: 600_000,
        outputPerMillion: 600_000,
        cacheReadPerMillion: 0,
        cacheWritePerMillion: 0,
      },
    });

    expect(tracker.summary()).toMatchObject({
      cost: { input: 0.6, output: 0.6, cacheRead: 0, cacheWrite: 0, total: 1 },
      context: {
        latestTokens: 1_200,
        contextWindow: 1_000,
        utilization: 1,
        overflow: true,
        overflowTokens: 200,
      },
    });
  });

  it("redacts secrets and session content recursively from telemetry payloads", () => {
    const redacted = redactTelemetry({
      provider: "fake-json",
      apiKey: "fixture-value-a",
      APIKEY: "fixture-value-b",
      authToken: "fixture-value-c",
      refreshToken: "fixture-value-d",
      token: "fixture-value-e",
      authHeader: "Bearer fixture-value-m",
      authorization: "Bearer fixture-value-f",
      SECRET: "fixture-value-g",
      Password: "fixture-value-n",
      key: "fixture-value-o",
      headers: {
        "x-api-key": "fixture-value-h",
        Authorization: "fixture-value-i",
      },
      prompt: "private prompt",
      files: ["/private/file"],
      sessionPrivate: { content: "session content", note: "private note" },
      nested: {
        accessToken: "fixture-value-j",
        credential: { token: "fixture-value-k" },
        credentials: { apiKey: "fixture-value-l" },
        content: "session content",
        ok: true,
      },
    });

    expect(redacted).toEqual({
      provider: "fake-json",
      apiKey: "[REDACTED]",
      APIKEY: "[REDACTED]",
      authToken: "[REDACTED]",
      refreshToken: "[REDACTED]",
      token: "[REDACTED]",
      authHeader: "[REDACTED]",
      authorization: "[REDACTED]",
      SECRET: "[REDACTED]",
      Password: "[REDACTED]",
      key: "[REDACTED]",
      headers: "[REDACTED]",
      prompt: "[REDACTED]",
      files: "[REDACTED]",
      sessionPrivate: "[REDACTED]",
      nested: {
        accessToken: "[REDACTED]",
        credential: "[REDACTED]",
        credentials: "[REDACTED]",
        content: "[REDACTED]",
        ok: true,
      },
    });
  });

  it("redacts cyclic metadata and bearer/token-shaped free-form strings", () => {
    const cyclic: Record<string, unknown> = {
      note: "Authorization: Bearer fixture-free-form-token",
      nested: { note: "ordinary fixture sk-X" },
    };
    cyclic.self = cyclic;

    const redacted = redactTelemetry(cyclic) as Record<string, unknown>;

    expect(redacted.note).toBe("Authorization: Bearer [REDACTED]");
    expect((redacted.nested as Record<string, unknown>).note).toBe(
      "ordinary fixture [REDACTED]",
    );
    expect(redacted.self).toBe("[Circular]");
  });
});
