import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function scriptedProvider(responses: StreamEvent[][]): ModelProvider {
  let response = 0;
  return {
    stream: async function* (): AsyncIterable<ModelStreamEvent> {
      yield* responses[response++] ?? [];
    },
  };
}

function capturedJson(chunks: Buffer[]): unknown[] {
  return (
    Buffer.concat(chunks)
      .toString("utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown) ?? []
  );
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

  it("fails safe noninteractive writes with exit code 1 and denial output", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "my-pi-safe-cli-"));
    try {
      await writeFile(join(workspace, "source.ts"), "before\n", "utf8");
      const io = output();
      const chunks: Buffer[] = [];
      io.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      const exitCode = await runCli(
        [
          "--workspace",
          workspace,
          "--mode",
          "edit",
          "--approval",
          "safe",
          "--json",
          "edit source",
        ],
        {
          provider: scriptedProvider([
            [
              {
                type: "tool-call",
                id: "write-1",
                name: "write_file",
                arguments: JSON.stringify({ path: "source.ts", content: "after\n" }),
              },
              { type: "done", reason: "tool_calls" },
            ],
            [
              { type: "text-delta", text: "denied" },
              { type: "done", reason: "stop" },
            ],
          ]),
          stdout: io.stdout,
          stderr: io.stderr,
          interactive: false,
        },
      );

      expect(exitCode).toBe(1);
      expect(await readFile(join(workspace, "source.ts"), "utf8")).toBe("before\n");
      expect(capturedJson(chunks)).toContainEqual(
        expect.objectContaining({
          type: "tool-result",
          isError: true,
          result: expect.stringContaining("Approval denied"),
        }),
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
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

  it("repairs a copied fixture through the real CLI and tool stack", async () => {
    const fixture = join(process.cwd(), "examples/buggy-ts-project");
    const fixtureFiles = [
      "package.json",
      "tsconfig.json",
      "src/slugify.ts",
      "test/slugify.test.ts",
    ];
    const originalFiles = new Map<string, string>(
      await Promise.all(
        fixtureFiles.map(
          async (file) => [file, await readFile(join(fixture, file), "utf8")] as const,
        ),
      ),
    );
    const original = originalFiles.get("src/slugify.ts")!;
    const temporaryRoot = await mkdtemp(join(tmpdir(), "my-pi-fixture-e2e-"));
    const workspace = join(temporaryRoot, "buggy-ts-project");
    try {
      await cp(fixture, workspace, { recursive: true });
      await symlink(
        join(process.cwd(), "node_modules"),
        join(workspace, "node_modules"),
        "dir",
      );
      const io = output();
      const chunks: Buffer[] = [];
      io.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      const exitCode = await runCli(
        [
          "--workspace",
          workspace,
          "--session-root",
          join(temporaryRoot, "sessions"),
          "--mode",
          "implement",
          "--approval",
          "full-auto",
          "--json",
          "repair slugify",
        ],
        {
          provider: scriptedProvider([
            [
              {
                type: "tool-call",
                id: "write-1",
                name: "write_file",
                arguments: JSON.stringify({
                  path: "src/slugify.ts",
                  content:
                    'export function slugify(value: string): string {\n  return value.trim().toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "");\n}\n',
                }),
              },
              { type: "done", reason: "tool_calls" },
            ],
            [
              {
                type: "tool-call",
                id: "test-1",
                name: "run_command",
                arguments: JSON.stringify({ command: "npm test" }),
              },
              { type: "done", reason: "tool_calls" },
            ],
            [
              { type: "text-delta", text: "repaired" },
              { type: "done", reason: "stop" },
            ],
          ]),
          stdout: io.stdout,
          stderr: io.stderr,
          interactive: false,
        },
      );

      expect(exitCode).toBe(0);
      for (const [file, contents] of originalFiles) {
        expect(await readFile(join(fixture, file), "utf8")).toBe(contents);
      }
      expect(await readFile(join(workspace, "src/slugify.ts"), "utf8")).not.toBe(
        original,
      );
      const emitted = capturedJson(chunks);
      expect(emitted).toContainEqual(
        expect.objectContaining({
          type: "tool-result",
          result: expect.stringContaining("Wrote src/slugify.ts"),
        }),
      );
      const summaryEvent = emitted.find(
        (event): event is { type: "text-delta"; text: string } =>
          typeof event === "object" &&
          event !== null &&
          (event as { type?: unknown }).type === "text-delta" &&
          typeof (event as { text?: unknown }).text === "string" &&
          (event as { text: string }).text.startsWith("{"),
      );
      expect(JSON.parse(summaryEvent?.text ?? "{}")).toMatchObject({
        status: "completed",
        tests: { passed: true },
        remainingFailures: [],
      });
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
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

  it("aborts on SIGINT and cleans up handlers and TUI resources", async () => {
    const signals = { added: 0, removed: 0 };
    let triggerSigint: (() => void) | undefined;
    let receivedSignal: AbortSignal | undefined;
    let closed = 0;
    const handle = {
      consume: () => undefined,
      confirm: async () => true,
      prompt: async () => null,
      close: () => {
        closed += 1;
      },
    };
    const dependencies: CliDependencies = {
      provider: provider(),
      createApp: () =>
        ({
          run: (_task: string, options?: { signal?: AbortSignal }) => {
            receivedSignal = options?.signal;
            return (async function* (): AsyncIterable<StreamEvent> {
              await new Promise<void>((resolve) => {
                options?.signal?.addEventListener("abort", () => resolve(), {
                  once: true,
                });
              });
              yield { type: "done", reason: "aborted" };
            })();
          },
        }) as never,
      mountTui: async () => handle,
      signalHandlers: {
        on: (_signal, listener) => {
          signals.added += 1;
          triggerSigint = listener;
        },
        off: () => {
          signals.removed += 1;
        },
      },
      ...output(),
      interactive: true,
    };

    const running = runCli(["task"], dependencies);
    await new Promise<void>((resolve) => setImmediate(resolve));
    triggerSigint?.();
    await expect(running).resolves.toBe(130);
    expect(receivedSignal?.aborted).toBe(true);
    expect(signals).toEqual({ added: 1, removed: 1 });
    expect(closed).toBe(1);
  });
});
