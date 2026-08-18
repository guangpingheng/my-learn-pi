# S11：生产导向 Coding Agent 核心

本章把前面章节的协议契约组合成一个可注入的本地 Coding Agent 核心。它不复制 Pi 源码，也不把前面章节的循环、工具注册表或会话实现作为隐藏依赖。

## 本章目标

- 用命令行、环境变量、项目配置和默认值解析运行配置。
- 由 `Planner` 建立任务、项目元数据、Git 状态和允许工具的初始上下文。
- 由 `TaskLoop` 在预算范围内请求模型，并通过应用拥有的 `ToolRegistry` 分发工具调用。
- 在发布每个 `StreamEvent` 前先写入 JSONL 会话文件。
- 把非零测试结果作为结构化诊断返回模型，执行有限修复。
- 用 JSON 结构输出最终任务、测试和剩余失败摘要。

## 运行

```bash
npm run s11 -- --help
npm test -- projects/my-pi/test/coding-agent.test.ts
```

测试完全使用 fake provider 和临时工作区，不需要 API Key 或网络。

## 边界

本任务只交付核心组合。文件工具、命令工具、审批策略和 Pi TUI 必须通过 `ToolRegistry`、运行选项和事件流注入，留给 Task 13。核心 Agent 不直接访问文件系统或终端来执行模型请求。

生产使用时仍应在应用层提供工作区守卫、审批、命令限制和独立进程沙箱；本章的 JSONL 会话和预算不是容器级安全边界。
