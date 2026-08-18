import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StreamEvent } from "../../../src/protocol/events.js";

const state = vi.hoisted(() => ({
  texts: [] as Array<{ value: string; setText(value: string): void }>,
  inputs: [] as Array<{ onSubmit?: (value: string) => void }>,
  tui: undefined as
    | { renders: number; stops: number; listener?: (data: string) => unknown }
    | undefined,
}));

vi.mock("@earendil-works/pi-tui", () => {
  class Text {
    public value: string;
    public constructor(value = "") {
      this.value = value;
      state.texts.push(this);
    }
    public setText(value: string): void {
      this.value = value;
    }
    public invalidate(): void {}
    public render(): string[] {
      return [this.value];
    }
  }
  class Input {
    public onSubmit?: (value: string) => void;
    public constructor() {
      state.inputs.push(this);
    }
    public invalidate(): void {}
    public render(): string[] {
      return [""];
    }
    public handleInput(): void {}
  }
  class Container {
    public addChild(): void {}
    public invalidate(): void {}
    public render(): string[] {
      return [];
    }
  }
  class TuiMainScreen {
    public constructor() {
      state.tui = { renders: 0, stops: 0 };
    }
    public addChild(): void {}
    public setFocus(): void {}
    public start(): void {}
    public stop(): void {
      state.tui!.stops += 1;
    }
    public requestRender(): void {
      state.tui!.renders += 1;
    }
    public renderNow(): void {}
    public addInputListener(listener: (data: string) => unknown): () => void {
      state.tui!.listener = listener;
      return () => {
        state.tui!.listener = undefined;
      };
    }
  }
  class ProcessTerminal {}
  return {
    Container,
    Input,
    Key: { ctrl: (key: string) => `ctrl+${key}` },
    ProcessTerminal,
    Text,
    TuiMainScreen,
    matchesKey: (data: string, key: string) => data === key,
  };
});

import { PiTuiAdapter } from "../src/tui/pi-tui-adapter.js";

describe("project Pi TUI adapter", () => {
  beforeEach(() => {
    state.texts.length = 0;
    state.inputs.length = 0;
    state.tui = undefined;
  });

  it("renders stream, approval, progress, diff, and final events", async () => {
    const handle = await PiTuiAdapter.mount();
    const events: Array<
      | StreamEvent
      | { type: "approval-request"; operation: string }
      | { type: "tool-progress"; message: string }
      | { type: "diff-summary"; summary: string }
      | { type: "final-result"; summary: string }
    > = [
      { type: "text-delta", text: "answer" },
      { type: "approval-request", operation: "write source.ts" },
      { type: "tool-progress", message: "writing" },
      { type: "diff-summary", summary: "1 file changed" },
      { type: "final-result", summary: "completed" },
    ];
    for (const event of events) handle.consume(event);

    expect(state.texts.map((text) => text.value)).toEqual([
      "answer",
      "[approval] write source.ts",
      "[tool] writing",
      "[diff] 1 file changed",
      "[final] completed",
    ]);
    expect(state.tui?.renders).toBe(events.length);
    handle.close();
  });

  it("resolves prompts, propagates Ctrl-C, and closes idempotently", async () => {
    const onAbort = vi.fn();
    const handle = await PiTuiAdapter.mount({ onAbort });
    const prompt = handle.prompt();
    state.inputs[0]?.onSubmit?.("hello");
    await expect(prompt).resolves.toBe("hello");

    const cancelled = handle.prompt();
    state.tui?.listener?.("ctrl+c");
    await expect(cancelled).resolves.toBeNull();
    expect(onAbort).toHaveBeenCalledOnce();
    handle.close();
    expect(state.tui?.stops).toBe(1);
  });

  it("returns approval decisions through an injected prompter", async () => {
    const confirm = vi.fn(
      async (operation: { kind: string }) => operation.kind === "read",
    );
    const handle = await PiTuiAdapter.mount({
      approvalPrompter: { confirm },
    });

    await expect(
      handle.confirm({ kind: "read", description: "read source.ts" }),
    ).resolves.toBe(true);
    await expect(
      handle.confirm({ kind: "write", description: "write source.ts" }),
    ).resolves.toBe(false);
    expect(confirm).toHaveBeenNthCalledWith(1, {
      kind: "read",
      description: "read source.ts",
    });
    handle.close();
  });
});
