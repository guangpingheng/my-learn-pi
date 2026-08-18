import { pathToFileURL } from "node:url";

import { FakeProvider } from "../../../src/testing/fake-provider.js";
import { runAgentLoop } from "../s01-agent-loop/main.js";
import { PiTuiAdapter } from "./pi-tui-adapter.js";

export async function runPiTuiExample(): Promise<void> {
  const controller = new AbortController();
  const handle = await PiTuiAdapter.mount({
    signal: controller.signal,
    onAbort: () => controller.abort(),
  });

  try {
    const prompt = await handle.prompt();
    if (prompt === null) {
      return;
    }

    const provider = new FakeProvider([
      { type: "status", status: `收到输入: ${prompt}` },
      { type: "text-delta", text: "这是官方 Pi TUI 适配层示例。" },
      { type: "done", reason: "stop" },
    ]);
    await runAgentLoop(provider, [{ role: "user", content: prompt }], {
      signal: controller.signal,
      onEvent: (event) => handle.consume(event),
    });
  } finally {
    handle.close();
  }
}

function printUsage(): void {
  console.log(`S09 Pi TUI events

用法:
  npm run s09 -- --help
  npm run s09

本章只在 pi-tui-adapter.ts 中导入官方 @earendil-works/pi-tui。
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
    runPiTuiExample().catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
  }
}
