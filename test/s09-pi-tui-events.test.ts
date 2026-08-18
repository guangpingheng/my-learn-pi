import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StreamEvent } from "../src/protocol/events.js";

const tuiState = vi.hoisted(() => ({
  inputs: [] as Array<{ onSubmit?: (value: string) => void }>,
  texts: [] as Array<{ value: string; setText: (value: string) => void }>,
  tui: undefined as
    | {
        inputListener?: (data: string) => unknown;
        stopCalls: number;
        renderCalls: number;
        renderNowCalls: number;
      }
    | undefined,
}));

vi.mock("@earendil-works/pi-tui", () => {
  class FakeProcessTerminal {}

  class FakeText {
    public value: string;

    public constructor(value = "") {
      this.value = value;
      tuiState.texts.push(this);
    }

    public setText(value: string): void {
      this.value = value;
    }

    public invalidate(): void {}

    public render(): string[] {
      return [this.value];
    }
  }

  class FakeInput {
    public onSubmit?: (value: string) => void;

    public constructor() {
      tuiState.inputs.push(this);
    }

    public invalidate(): void {}

    public render(): string[] {
      return [""];
    }

    public handleInput(): void {}
  }

  class FakeContainer {
    public children: unknown[] = [];

    public addChild(child: unknown): void {
      this.children.push(child);
    }

    public invalidate(): void {}

    public render(): string[] {
      return [];
    }
  }

  class FakeTui {
    public children: unknown[] = [];
    public stopCalls = 0;
    public renderCalls = 0;
    public renderNowCalls = 0;
    public inputListener?: (data: string) => unknown;

    public constructor() {
      tuiState.tui = this;
    }

    public addChild(child: unknown): void {
      this.children.push(child);
    }

    public setFocus(): void {}

    public start(): void {}

    public stop(): void {
      this.stopCalls += 1;
    }

    public requestRender(): void {
      this.renderCalls += 1;
    }

    public renderNow(): void {
      this.renderNowCalls += 1;
    }

    public addInputListener(listener: (data: string) => unknown): () => void {
      this.inputListener = listener;
      return () => {
        this.inputListener = undefined;
      };
    }

    public removeInputListener(): void {
      this.inputListener = undefined;
    }
  }

  return {
    Container: FakeContainer,
    Input: FakeInput,
    Key: { ctrl: (key: string) => `ctrl+${key}` },
    ProcessTerminal: FakeProcessTerminal,
    Text: FakeText,
    TuiMainScreen: FakeTui,
    matchesKey: (data: string, key: string) => data === key,
  };
});

import { PiTuiAdapter } from "../sessions/zh/s09-pi-tui-events/pi-tui-adapter.js";

function textValues(): string[] {
  return tuiState.texts.map((text) => text.value);
}

describe("S09 Pi TUI adapter", () => {
  beforeEach(() => {
    tuiState.inputs.length = 0;
    tuiState.texts.length = 0;
    tuiState.tui = undefined;
  });

  it("maps every StreamEvent variant onto official TUI components", async () => {
    const handle = await PiTuiAdapter.mount();

    const events: StreamEvent[] = [
      { type: "text-delta", text: "你好" },
      { type: "text-delta", text: "，世界" },
      { type: "status", status: "运行中" },
      {
        type: "tool-call",
        id: "call-1",
        name: "read-file",
        arguments: '{"path":"README.md"}',
      },
      { type: "tool-result", id: "call-1", result: "内容" },
      {
        type: "tool-result",
        id: "call-2",
        result: "读取失败",
        isError: true,
      },
      { type: "usage", inputTokens: 10, outputTokens: 4 },
      {
        type: "retry",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 10,
        errorKind: "rate-limit",
        message: "busy",
      },
      { type: "done", reason: "stop" },
    ];

    for (const event of events) {
      handle.consume(event);
    }

    expect(textValues()).toEqual([
      "你好，世界",
      "[status] 运行中",
      '[tool-call] read-file {"path":"README.md"}',
      "[tool-result] 内容",
      "[tool-error] 读取失败",
      "[usage] input=10 output=4",
      "[retry] attempt=1/3 delay=10ms kind=rate-limit busy",
      "[done] stop",
    ]);
    expect(tuiState.tui?.renderCalls).toBe(events.length);

    handle.close();
  });

  it("renders errors, resolves prompt input, and propagates Ctrl-C", async () => {
    const onAbort = vi.fn();
    const handle = await PiTuiAdapter.mount({ onAbort });
    const prompt = handle.prompt();

    tuiState.inputs[0]?.onSubmit?.("用户输入");
    await expect(prompt).resolves.toBe("用户输入");

    handle.consume({ type: "error", message: "请求失败", retryable: true });
    expect(textValues()).toContain("[error] 请求失败 (可重试)");

    const abortedPrompt = handle.prompt();
    tuiState.tui?.inputListener?.("ctrl+c");

    await expect(abortedPrompt).resolves.toBeNull();
    expect(onAbort).toHaveBeenCalledOnce();
    expect(tuiState.tui?.stopCalls).toBe(1);
  });

  it("stops on external abort and makes close idempotent", async () => {
    const controller = new AbortController();
    const handle = await PiTuiAdapter.mount({ signal: controller.signal });
    const prompt = handle.prompt();

    controller.abort();

    await expect(prompt).resolves.toBeNull();
    expect(tuiState.tui?.stopCalls).toBe(1);

    handle.close();
    handle.close();
    expect(tuiState.tui?.stopCalls).toBe(1);
  });

  it("flushes final output before closing a piped S09 process", async () => {
    const repositoryRoot = resolve(fileURLToPath(import.meta.url), "../..");
    const tsx = resolve(repositoryRoot, "node_modules/.bin/tsx");
    const entrypoint = resolve(repositoryRoot, "sessions/zh/s09-pi-tui-events/main.ts");
    const child = spawn(process.execPath, [tsx, entrypoint], {
      cwd: repositoryRoot,
      env: { ...process.env, TERM: "xterm-256color" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    const exitCode = await new Promise<number | null>((resolveExit) => {
      child.once("close", resolveExit);
      child.stdin.end("piped input\n");
    });

    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
    expect(stdout).toContain("收到输入: piped input");
    expect(stdout).toContain("这是官方 Pi TUI 适配层示例。");
    expect(stdout).toContain("[done] stop");
  });
});
