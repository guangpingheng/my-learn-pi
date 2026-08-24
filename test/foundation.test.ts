import { describe, expect, it } from "vitest";

import { loadEnv } from "../src/config/env.js";
import type { ModelStreamEvent } from "../src/protocol/events.js";
import { FakeProvider } from "../src/testing/fake-provider.js";

describe("runtime foundation", () => {
  it("rejects an environment without an API key", () => {
    expect(() => loadEnv({ OPENAI_MODEL: "gpt-test" })).toThrow("OPENAI_API_KEY");
  });

  it("rejects an environment without a model", () => {
    expect(() => loadEnv({ OPENAI_API_KEY: "fixture-value-a" })).toThrow(
      "OPENAI_MODEL",
    );
  });

  it("uses the OpenAI base URL default and copies only supported settings", () => {
    expect(
      loadEnv({
        OPENAI_API_KEY: "fixture-value-a",
        OPENAI_MODEL: "gpt-test",
        UNRELATED_SETTING: "ignored",
      }),
    ).toEqual({
      apiKey: "fixture-value-a",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-test",
    });
  });

  it("yields a configured event sequence in order", async () => {
    const sequence: ModelStreamEvent[] = [
      { type: "text-delta", text: "Hello" },
      { type: "status", status: "complete" },
      { type: "done", reason: "stop" },
    ];
    const provider = new FakeProvider(sequence);
    const received: ModelStreamEvent[] = [];

    for await (const event of provider.stream({ messages: [] })) {
      received.push(event);
    }

    expect(received).toEqual(sequence);
  });

  it("stops yielding when the caller aborts", async () => {
    const controller = new AbortController();
    const provider = new FakeProvider([
      { type: "text-delta", text: "first" },
      { type: "text-delta", text: "second" },
    ]);
    const received: ModelStreamEvent[] = [];

    for await (const event of provider.stream({ messages: [] }, controller.signal)) {
      received.push(event);
      controller.abort();
    }

    expect(received).toEqual([{ type: "text-delta", text: "first" }]);
  });
});
