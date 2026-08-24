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

  it("resolves OpenAI-compatible and non-OpenAI adapters without conflating protocols", async () => {
    const auth = new AuthStore({
      env: { OPENAI_API_KEY: "openai-env", FAKE_JSON_ACCESS_TOKEN: "oauth-token" },
    });
    const modelRegistry = new ModelRegistry(models);
    const fakeSeen: { protocol?: string; token?: string } = {};
    const registry = new ProviderRegistry(modelRegistry, auth);
    registry.register({
      id: "openai",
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
    expect(fakeSeen).toEqual({ protocol: "fake-json-v1", token: "oauth-token" });
    expect(fake.capabilities).toEqual(models[1]!.capabilities);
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
      apiKey: "profile-secret",
    };
    const store = new AuthStore({
      env: { FAKE_JSON_API_KEY: "env-secret" },
      profiles: [profile],
    });
    const envResolved = await store.resolve("fake-json");
    expect(envResolved).toMatchObject({ type: "api-key", apiKey: "env-secret" });
    expect(JSON.stringify(envResolved)).not.toContain("env-secret");

    const oauthResolved = await new AuthStore({
      env: {},
      oauth: {
        async resolve(provider) {
          return provider === "fake-json"
            ? { id: "oauth-1", provider, type: "oauth", accessToken: "oauth-secret" }
            : undefined;
        },
      },
    }).resolve("fake-json");
    expect(oauthResolved).toMatchObject({ type: "oauth", accessToken: "oauth-secret" });
    expect(JSON.stringify(oauthResolved)).not.toContain("oauth-secret");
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
      pricing: models[0]!.capabilities.pricing,
      metadata: { prompt: "do not retain", apiKey: "secret" },
    });
    tracker.record({
      provider: "openai",
      model: "gpt-teaching",
      sessionId: "session-1",
      inputTokens: 10,
      outputTokens: 5,
      contextTokens: 700,
      contextWindow: 1_000,
      pricing: models[0]!.capabilities.pricing,
    });

    expect(tracker.summary("session-1")).toEqual({
      inputTokens: 13,
      outputTokens: 9,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
      totalTokens: 25,
      cost: {
        input: 0.000033,
        output: 0.00009,
        cacheRead: 0.000002,
        cacheWrite: 0.000001,
        total: 0.000126,
      },
      context: { latestTokens: 700, contextWindow: 1_000, utilization: 0.7 },
    });

    const telemetry = tracker.redactedTelemetry();
    expect(telemetry).toHaveLength(2);
    expect(JSON.stringify(telemetry)).not.toContain("do not retain");
    expect(JSON.stringify(telemetry)).not.toContain("secret");
    expect(telemetry[0]).toMatchObject({ provider: "openai", model: "gpt-teaching" });
  });

  it("redacts secrets and session content recursively from telemetry payloads", () => {
    const redacted = redactTelemetry({
      provider: "fake-json",
      apiKey: "sk-test",
      authorization: "Bearer token",
      prompt: "private prompt",
      files: ["/private/file"],
      nested: { accessToken: "oauth-secret", content: "session content", ok: true },
    });

    expect(redacted).toEqual({
      provider: "fake-json",
      apiKey: "[REDACTED]",
      authorization: "[REDACTED]",
      prompt: "[REDACTED]",
      files: "[REDACTED]",
      nested: { accessToken: "[REDACTED]", content: "[REDACTED]", ok: true },
    });
  });
});
