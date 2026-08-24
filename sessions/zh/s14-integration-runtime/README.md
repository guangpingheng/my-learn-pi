# S14：Integration Runtime

本章把 S11 的 Production Coding Agent 接到已经公开的 Runtime interfaces，使用一个离线
fixture 验证完整边界：

- `createRuntimeApp` 组合 `SessionManager`、`ResourceLoader`、`ProviderRegistry`、`ExtensionHost`、`ToolExecutor` 和 JSON event sink。
- `ProviderRegistry` 使用需要 auth 的 `offline` provider 和临时内存 profile；profile 只含合成凭据，`UsageTracker` 生成 token、cost 和 context usage summary，并对 telemetry 做 redaction。
- JSON event writer、两次 JSON-RPC 请求和 SDK subscription 都驱动同一个 `RuntimeApp`。
- `ToolExecutor` 的两个 read calls 并行执行，fake MCP 验证 namespace/discovery/call，container policy 只渲染 argv。
- Core Agent Loop 不使用 MCP、sub-agent 或 plan mode；外部 adapter 只在显式边界被调用。

## 运行

```bash
npm run s14 -- --help
npm run s14
npm test -- projects/my-pi/test/runtime-integration.test.ts
```

默认命令只创建临时目录和合成内存凭据，不读取外部凭据、不访问网络、不启动进程、Docker/OpenShell 或 TUI。
输出和 fixture 都是确定性的，适合离线 CI。

## 手工 Smoke 边界

真实 provider smoke 需要人工设置对应 API key、明确 provider/model，并确认请求目标；它不
属于默认 lesson 或测试。

Pi TUI smoke 需要交互式终端，通过项目 CLI 单独启动；S14 核心流程只验证事件和 transport
接口，不伪造终端能力。

Docker/OpenShell smoke 需要人工提供 daemon、镜像、隔离工作区和显式 runner。lesson 只验证
network、mount、user、timeout 和 capabilities 的 policy argv，不声称应用层 policy 是
操作系统 sandbox。
