import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import type { ModelProvider } from "../../../src/llm/provider.js";
import type { ModelStreamEvent, StreamEvent } from "../../../src/protocol/events.js";
import { parseCliArgs, runCli, type CliDependencies } from "../src/cli.js";

async function* events(...values: StreamEvent[]): AsyncIterable<StreamEvent> {
  yield* values;
}

function provider(): ModelProvider {
  return {
    stream: async function* (): AsyncIterable<ModelStreamEvent> {
      yield { type: "text-delta", text: "ok" };
      yield { type: "done", reason: "stop" };
    },
  };
}

function fakeApp(
  values: StreamEvent[],
  capture: { task?: string; options?: { sessionId?: string; resume?: boolean } } = {},
) {
  return {
    run: (task: string, options?: { sessionId?: string; resume?: boolean }) => {
      capture.task = task;
      capture.options = options;
      return events(...values);
    },
  } as never;
}

function output(): { stdout: PassThrough; stderr: PassThrough } {
  return { stdout: new PassThrough(), stderr: new PassThrough() };
}

describe("my-pi CLI arguments", () => {
  it("uses the current directory and safe explain defaults", () => {
    expect(
      parseCliArgs(["inspect the workspace"], { cwd: "/tmp/project" }),
    ).toMatchObject({
      task: "inspect the workspace",
      workspaceRoot: "/tmp/project",
      mode: "explain",
      approval: "safe",
      json: false,
    });
  });

  it("parses resume, mode, approval, and JSON output", () => {
    expect(
      parseCliArgs(
        [
          "--resume",
          "session-42",
          "continue the repair",
          "--mode",
          "implement",
          "--approval",
          "full-auto",
          "--json",
        ],
        { cwd: "/tmp/project" },
      ),
    ).toMatchObject({
      task: "continue the repair",
      resume: "session-42",
      mode: "implement",
      approval: "full-auto",
      json: true,
    });
  });

  it("rejects invalid modes and missing tasks", () => {
    expect(() => parseCliArgs(["--mode", "fast", "task"], { cwd: "/tmp" })).toThrow(
      "mode must be one of",
    );
    expect(() => parseCliArgs([], { cwd: "/tmp" })).toThrow("task is required");
    expect(() => parseCliArgs(["--json=true", "task"], { cwd: "/tmp" })).toThrow(
      "does not accept a value",
    );
  });
});

describe("my-pi CLI composition", () => {
  it("maps missing provider credentials to configuration exit code 2", async () => {
    await expect(
      runCli(["task"], {
        env: {},
        ...output(),
        interactive: false,
      }),
    ).resolves.toBe(2);
  });

  it("forwards a resumed session and writes one JSON record per stream event", async () => {
    const capture: {
      task?: string;
      options?: { sessionId?: string; resume?: boolean };
    } = {};
    const io = output();
    const chunks: Buffer[] = [];
    io.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    const dependencies: CliDependencies = {
      cwd: "/tmp/project",
      provider: provider(),
      createApp: () => fakeApp([{ type: "done", reason: "stop" }], capture),
      stdout: io.stdout,
      stderr: io.stderr,
      interactive: false,
    };

    await expect(
      runCli(["--resume", "session-42", "continue", "--json"], dependencies),
    ).resolves.toBe(0);
    expect(capture).toMatchObject({
      task: "continue",
      options: { sessionId: "session-42", resume: true },
    });
    expect(JSON.parse(Buffer.concat(chunks).toString("utf8"))).toEqual({
      type: "done",
      reason: "stop",
    });
  });

  it("fails closed when safe approval is requested without an interactive terminal", async () => {
    let approvalPrompter:
      { confirm(operation: { kind: "write" }): Promise<boolean> } | undefined;
    const dependencies: CliDependencies = {
      cwd: "/tmp/project",
      provider: provider(),
      createApp: (options) => {
        approvalPrompter = options.approvalPrompter as typeof approvalPrompter;
        return fakeApp([{ type: "done", reason: "stop" }]);
      },
      ...output(),
      interactive: false,
    };

    await expect(
      runCli(["--mode", "edit", "--approval", "safe", "edit"], dependencies),
    ).resolves.toBe(0);
    await expect(approvalPrompter?.confirm({ kind: "write" })).resolves.toBe(false);
  });

  it("returns task failure when a tool operation is denied", async () => {
    const dependencies: CliDependencies = {
      provider: provider(),
      createApp: () =>
        fakeApp([
          {
            type: "tool-result",
            id: "write-1",
            result: "Approval denied for write:src/slugify.ts",
            isError: true,
            metadata: { kind: "tool-error" },
          },
          { type: "done", reason: "stop" },
        ]),
      ...output(),
      interactive: false,
    };

    await expect(runCli(["edit the fixture"], dependencies)).resolves.toBe(1);
  });

  it.each([
    ["stop", 0],
    ["failed", 1],
    ["provider-error", 1],
    ["aborted", 130],
  ] as const)("maps terminal reason %s to exit code %d", async (reason, expected) => {
    const dependencies: CliDependencies = {
      provider: provider(),
      createApp: () => fakeApp([{ type: "done", reason }]),
      ...output(),
      interactive: false,
    };
    await expect(runCli(["task"], dependencies)).resolves.toBe(expected);
  });

  it("closes the TUI and removes Ctrl-C handling in finally", async () => {
    const signals = { added: 0, removed: 0 };
    const handle = {
      consume: () => undefined,
      confirm: async () => true,
      prompt: async () => null,
      close: () => undefined,
    };
    const dependencies: CliDependencies = {
      provider: provider(),
      createApp: () => fakeApp([{ type: "done", reason: "stop" }]),
      mountTui: async () => handle,
      signalHandlers: {
        on: () => {
          signals.added += 1;
        },
        off: () => {
          signals.removed += 1;
        },
      },
      ...output(),
      interactive: true,
    };

    await expect(runCli(["task"], dependencies)).resolves.toBe(0);
    expect(signals).toEqual({ added: 1, removed: 1 });
  });
});
