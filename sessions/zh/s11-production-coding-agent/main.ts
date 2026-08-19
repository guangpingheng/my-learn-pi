import { pathToFileURL } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelProvider } from "../../../src/llm/provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import { createApp } from "../../../projects/my-pi/src/app.js";
import { resolveConfig } from "../../../projects/my-pi/src/config/config.js";

export function printUsage(): void {
  console.log(`S11 Production-Oriented Coding Agent

用法:
  npm run s11 -- --help

本章展示 projects/my-pi 的生产导向核心：配置解析、会话事件持久化、
计划上下文、有限任务循环、工具注册边界、测试反馈修复和结构化总结。
最终工具、审批和 TUI 组合在 Task 13 注入，不在本章隐藏实现。
`);
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) {
    printUsage();
  } else {
    const workspace = await mkdtemp(join(tmpdir(), "my-learn-pi-s11-demo-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-learn-pi-s11-sessions-"));
    try {
      const provider: ModelProvider = {
        async *stream(): AsyncIterable<StreamEvent> {
          yield { type: "text-delta", text: "S11 deterministic example" };
          yield { type: "done", reason: "stop" };
        },
      };
      const app = createApp({
        config: resolveConfig(["--workspace", workspace, "--session-root", sessions]),
        provider,
      });
      for await (const event of app.run("run deterministic example")) {
        if (event.type === "text-delta" && !event.text.startsWith("{")) {
          process.stdout.write(`${event.text}\n`);
        }
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  }
}
