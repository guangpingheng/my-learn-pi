import { pathToFileURL } from "node:url";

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

if (isMainModule && process.argv.includes("--help")) {
  printUsage();
}
