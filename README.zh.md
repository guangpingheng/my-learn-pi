# my-learn-pi：从零学习 Pi Coding Agent

`my-learn-pi` 是一个独立的 TypeScript 学习仓库，用 14 个可运行章节从
零搭建本地 Coding Agent：S01-S11 先建立线性 Agent 教学，再由 S12-S14
加入兼容性的 teaching Runtime、资源与扩展平台，以及最终 Integration Runtime。

本项目不是 Pi 官方代码，也不是 OpenClaw 或 claw0 的实现。`src/pi-runtime`
是本仓库原创的 teaching Runtime，不等于 upstream Pi Runtime；这里只借鉴公开
的架构边界和渐进式教学方式，不复制上游源码。

## 快速开始

环境要求：

- Node.js `>=22.19.0`
- npm
- 真实模型示例才需要 API Key；测试和冒烟检查使用确定性的 fake provider，
  不需要凭据或网络。

```bash
npm ci
npm run check
npm test
npm run smoke
npm run docs:smoke
```

根测试套件会明确排除故意损坏的 S11 fixture。单独运行
`npm run fixture:test` 时应该失败，这是交给 S11 Agent 修复的练习；复制到
临时工作区并修复后，fixture 测试才应通过。

## 架构

```text
OpenAI-compatible provider / FakeProvider
                  │
                  ▼
       StreamEvent / Message 协议
                  │
                  ▼
                Agent Loop
        ┌─────────┼─────────┐
        ▼         ▼         ▼
       Tools    Sessions  Extensions
        │         │         │
        └─────────┼─────────┘
                  ▼
       Context、resilience、审批
                  │
                  ▼
       最小 TUI 或固定版本 Pi TUI adapter
```

最终应用把模型编排、文件工具、工作区守卫、审批、会话持久化和 UI 适配
保持在独立边界内；所有 UI 都消费同一份 `StreamEvent` 协议。

## 14 步学习路径

| 章节 | 主题 | 命令 |
| --- | --- | --- |
| S01 | Agent Loop 与退出条件 | `npm run s01 -- --help` |
| S02 | OpenAI-compatible HTTP/SSE | `npm run s02 -- --help` |
| S03 | Tool schema 与 dispatch | `npm run s03 -- --help` |
| S04 | JSONL 会话与恢复 | `npm run s04 -- --help` |
| S05 | 上下文预算与压缩 | `npm run s05 -- --help` |
| S06 | 受守卫的 Coding Tools | `npm run s06 -- --help` |
| S07 | Extension 生命周期 | `npm run s07 -- --help` |
| S08 | 最小事件驱动 TUI | `npm run s08 -- --help` |
| S09 | Pi TUI 事件适配 | `npm run s09 -- --help` |
| S10 | retry、timeout、budget、lane | `npm run s10 -- --help` |
| S11 | 生产导向 Coding Agent | `npm run s11 -- --help` |
| S12 | Runtime compatibility：context、skills、Project Trust | `npm run s12 -- --help` |
| S13 | ResourceLoader 与 ExtensionHost 平台 | `npm run s13 -- --help` |
| S14 | RuntimeApp、transport 与 adapter 集成 | `npm run s14 -- --help` |

命令去掉 `--help` 后会运行对应的确定性章节示例。章节测试位于
`test/s01-...test.ts` 到 `test/s14-...test.ts`；S11 和 S14 集成测试也位于
`projects/my-pi/test`。`npm run docs:smoke` 会执行 S12、S13、S14 的默认示例。

## Capability Coverage Matrix

状态值固定为 `covered`、`partial`、`manual`、`not-in-core`。`Teaching
implementation` 说明本仓库实际实现，`Pi source path` 只是 upstream Pi 的
导航链接，不表示代码共用；`Security boundary` 说明教学边界和安全限制。

| Capability | Status | Teaching implementation | Pi source path | Difference / Security boundary |
| --- | --- | --- | --- | --- |
| Agent loop、tools、sessions、resume、context | covered | S01-S06、S12-S14；`SessionManager`、`ContextFileLoader` 和 JSONL `--resume` | [`packages/agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/agent)、[`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | 这是有界的 teaching contract；`resume` 只读取本仓库 session 格式，不承诺 upstream session 兼容。工作区守卫和审批是应用层检查。 |
| Resources、Skills、settings、themes、Project Trust | covered | S12-S13；`ResourceLoader`、`SkillRegistry`、`TrustStore` | [`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | 只有 trust 允许时才加载 package 和 extension；这不是 OS sandbox，也不证明任意 package 安全。 |
| Extension hooks、custom tools、commands、UI fallback | covered | S13 `ExtensionHost`，含确定性清理和无 UI 降级 | [`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | teaching API 有意更小；不执行不受信任的 extension，真实进程、timer 和 installer 隔离不在本章。 |
| Provider registry、auth profiles、usage、redaction、JSON/RPC/SDK transport | covered | S14 `ProviderRegistry`、内存 synthetic profile、`UsageTracker`、`JsonEventWriter`、`RpcServer` 和 SDK subscription | [`packages/ai`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/ai)、[`packages/agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/agent) | 默认使用 offline fake provider；redaction 是防御性应用逻辑，不替代 secret management 或 upstream provider 保证。 |
| OpenAI-compatible real provider | partial | S02/S11 实现 HTTP/SSE teaching boundary；S14 只使用 `offline` | [`packages/ai`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/ai) | 真实 provider 请求需要明确 API key、model、endpoint，只能 manual；不进入测试和 docs smoke。 |
| Pi TUI integration | partial | S09/S11 使用固定版本的 chapter-local `pi-tui` adapter；测试 mock terminal lifecycle | [`packages/tui`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui) | 交互式 raw-mode TUI smoke 只能 manual；teaching Runtime 不是完整 upstream Pi TUI 应用。 |
| Real provider、TUI、Docker/OpenShell release smoke | manual | 由人工提供 provider、terminal、daemon、image 和隔离 workspace | [`packages/ai`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/ai)、[`packages/tui`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui) | 这些检查需要人工凭据和宿主机设施。S14 只渲染 container policy argv，不启动 Docker/OpenShell，也不声称 OS sandbox。 |
| Sub-agents、plan mode、todo、permission popup | not-in-core | core Agent Loop 没有实现 | 本仓库没有 core source path；只有 external/UI boundary | 这些是有意排除的外部或 UI 边界。MCP 仍是 partial external adapter，真实 MCP 和 permission UI smoke 仍是 manual；不声称 teaching Runtime 编排它们。 |

## Runtime And Smoke Boundaries

S12、S13、S14 默认命令只在临时目录创建 fixture，并使用 fake 或 offline
provider；不会读取 home 配置或外部凭据、访问网络、启动子进程、启动
Docker/OpenShell，也不会进入交互式 TUI raw mode。`npm run docs:smoke` 会执行
这三个默认命令，并检查输出 marker、命令引用、source map link、忽略的产物路径
和 secret pattern。

S14 的 `offline` provider 虽然设置为需要 auth，是为了演示 provider resolution；
profile 只含合成的内存值。真实 provider smoke 只能 manual。S14 的 fake MCP 和
container command 只演示 adapter 与 policy 边界，不是生产集成。S11 是
production-oriented teaching composition，不是 production readiness 认证。凭据
只能放在环境变量中，不能放入项目资源或提交的文档。

## OpenAI-Compatible 配置

S02 和 S11 共用以下环境变量：

```dotenv
OPENAI_API_KEY=replace-with-your-key
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4o-mini
```

本地真实运行时复制 `.env.example` 为 `.env` 并填写凭据；`.env` 已被 Git
忽略。OpenAI、DeepSeek、Qwen、Moonshot 等兼容服务只需替换
`OPENAI_BASE_URL` 和 `OPENAI_MODEL`，教程不增加 provider-specific 分支。

最终 Agent 会从工作区根目录的 `my-pi.config.json` 读取项目配置，优先级为
命令行参数 > 环境变量 > 项目配置 > 默认值。凭据应放在环境变量中，不要写入
项目配置文件。

S09 和 S11 固定使用 `@earendil-works/pi-tui@0.84.2`。该 TUI 的关键生命
周期包括 `ProcessTerminal`、`TuiMainScreen`、`Container`、`Text` 和
`Input`；包特定 import 只存在于 adapter 中。详见
[`references/pi-source-map.md`](references/pi-source-map.md)。

## S11 动手流程

先观察仓库中故意失败的 fixture：

```bash
npm run fixture:test
```

使用 `explain` 模式只读分析：

```bash
export OPENAI_API_KEY='replace-with-your-key'
export OPENAI_MODEL='gpt-4o-mini'
npm run my-pi -- --workspace examples/buggy-ts-project --mode explain \
  "解释 slugify 的失败原因，不要修改文件"
```

审阅计划后进入编辑和测试循环：

```bash
npm run my-pi -- --workspace examples/buggy-ts-project \
  --mode implement --approval auto-edit --repair-budget 2 \
  "修复 slugify，运行测试，并报告最终 diff"
```

完成后人工检查 diff，再运行 fixture 测试。`--resume <session>` 可以继续
JSONL 会话，`--json` 输出逐行 JSON 事件；`explain`、`edit`、`implement`
分别对应只读分析、人工批准编辑和完整的 inspect-edit-test-repair 流程。
没有 API Key 时，fake-provider 集成测试仍可运行：

```bash
npm test -- projects/my-pi/test/cli.test.ts projects/my-pi/test/coding-agent.test.ts
```

## 安全声明

本仓库演示的是安全边界，不是容器沙箱或生产级安全产品。最终 Agent 会
拒绝工作区越界、敏感文件、危险 Git 变更和未批准操作，但真实部署仍需要
操作系统级隔离、最小权限凭据、审计、资源限制和人工复查。Agent 不会自动
commit、push、reset，也不会丢弃用户已有的 Git 改动。

## 上游和参考

- [Pi](https://github.com/earendil-works/pi)：上游项目及其包边界参考。
- [claw0](https://github.com/shareAI-lab/claw0)：渐进式学习章节的参考，
  本仓库不复制其代码。
- [`references/pi-source-map.md`](references/pi-source-map.md)：Pi 包和源码
  入口映射。
- [`references/openclaw-concept-map.md`](references/openclaw-concept-map.md)：
  OpenClaw 风格概念映射。
- [`references/glossary.md`](references/glossary.md)：中英术语表。

## 贡献

每个章节应能无 Key 启动、测试可重复、只聚焦一个边界。行为变化先补测试，
然后运行 `npm run check`、`npm test`、`npm run smoke` 和
`npm run docs:smoke`。不要提交凭据、session 数据、依赖缓存或生成目录；
版本说明和上游链接应对应明确的 release。

English overview: [`README.md`](README.md)。
