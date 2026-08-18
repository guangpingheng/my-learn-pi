import { Readable } from "node:stream";

import { describe, expect, it } from "vitest";

import { MinimalTerminal } from "../sessions/zh/s08-minimal-tui/minimal-terminal.js";

function createOutput(): { chunks: string[]; write: (chunk: string) => boolean } {
  const chunks: string[] = [];
  return {
    chunks,
    write: (chunk: string) => {
      chunks.push(chunk);
      return true;
    },
  };
}

describe("S08 minimal terminal", () => {
  it("renders text deltas incrementally and finishes the current line on done", () => {
    const output = createOutput();
    const terminal = new MinimalTerminal({ output });

    terminal.render({ type: "text-delta", text: "你好" });
    terminal.render({ type: "text-delta", text: "，世界" });
    terminal.render({ type: "done", reason: "stop" });
    terminal.close();

    expect(output.chunks).toEqual(["你好", "，世界", "\n"]);
  });

  it("replaces an active line for status and tool results, then resets it", () => {
    const output = createOutput();
    const terminal = new MinimalTerminal({ output });

    terminal.render({ type: "text-delta", text: "partial" });
    terminal.render({ type: "status", status: "正在调用工具" });
    terminal.render({ type: "status", status: "工具仍在运行" });
    terminal.render({
      type: "tool-result",
      id: "call-1",
      result: "42",
    });
    terminal.render({ type: "text-delta", text: "完成" });
    terminal.render({ type: "done", reason: "stop" });
    terminal.close();

    expect(output.chunks).toEqual([
      "partial",
      "\n[status] 正在调用工具",
      "\r\x1b[2K[status] 工具仍在运行",
      "\r\x1b[2K[tool-result] 42",
      "\n完成",
      "\n",
    ]);
  });

  it("refreshes consecutive status events without appending completed lines", () => {
    const output = createOutput();
    const terminal = new MinimalTerminal({ output });

    terminal.render({ type: "status", status: "连接中" });
    terminal.render({ type: "status", status: "等待响应" });
    terminal.render({ type: "done", reason: "stop" });
    terminal.close();

    expect(output.chunks).toEqual([
      "[status] 连接中",
      "\r\x1b[2K[status] 等待响应",
      "\n",
    ]);
  });

  it("renders an error by clearing only the active line and ignores later events", () => {
    const output = createOutput();
    const terminal = new MinimalTerminal({ output });

    terminal.render({ type: "text-delta", text: "未完成" });
    terminal.render({ type: "error", message: "请求失败" });
    terminal.render({ type: "text-delta", text: "不应显示" });
    terminal.render({ type: "done", reason: "error" });
    terminal.close();

    expect(output.chunks).toEqual(["未完成", "\n[error] 请求失败\n"]);
  });

  it("reads standard input lines and returns null at EOF", async () => {
    const terminal = new MinimalTerminal({
      input: Readable.from(["第一行\n", "第二行\n"]),
      output: createOutput(),
    });

    await expect(terminal.readLine()).resolves.toBe("第一行");
    await expect(terminal.readLine()).resolves.toBe("第二行");
    await expect(terminal.readLine()).resolves.toBeNull();
    terminal.close();
  });
});
