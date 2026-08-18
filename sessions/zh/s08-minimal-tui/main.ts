import { pathToFileURL } from "node:url";

import { FakeProvider } from "../../../src/testing/fake-provider.js";
import { runAgentLoop } from "../s01-agent-loop/main.js";
import { MinimalTerminal } from "./minimal-terminal.js";

export async function runMinimalTerminalExample(
  terminal = new MinimalTerminal(),
): Promise<void> {
  try {
    const prompt = await terminal.readLine();
    if (prompt === null) {
      return;
    }

    const provider = new FakeProvider([
      { type: "status", status: `收到输入: ${prompt}` },
      { type: "text-delta", text: "这是一个最小的事件驱动终端示例。" },
      { type: "done", reason: "stop" },
    ]);
    await runAgentLoop(provider, [{ role: "user", content: prompt }], {
      onEvent: (event) => terminal.render(event),
    });
  } finally {
    terminal.close();
  }
}

function printUsage(): void {
  console.log(`S08 Minimal Teaching TUI

用法:
  npm run s08 -- --help
  printf '你好\\n' | npm run s08

本章从零实现一个只理解 StreamEvent 的最小终端渲染器。
示例使用 FakeProvider，不读取凭据，也不会访问网络。
`);
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) {
    printUsage();
  } else {
    runMinimalTerminalExample().catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
  }
}
