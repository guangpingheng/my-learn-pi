# my-learn-pi Pi Runtime Coverage Enhancement

## 1. 背景与目标

当前 `my-learn-pi` 已完成 S01-S11，覆盖 Agent Loop、OpenAI 兼容模型、工具、线性 JSONL session、基础 context compaction、Coding Tools、简化 Extension、最小 TUI、Pi TUI adapter、Resilience 和本地 Coding Agent。

对照 Pi `main` 当前源码树和 `@earendil-works/pi-coding-agent@0.84.2` 文档后，发现教程还缺少 Pi 作为 coding harness 的关键运行时能力：

- 树形 session、分支、fork、clone 和 Pi-compatible JSONL 格式
- `AGENTS.md`、`CLAUDE.md`、`SYSTEM.md` 上下文文件
- Skills、Project Trust、资源发现和 Prompt Templates
- 完整 Extension API、可拦截事件、自定义工具/命令/UI
- Provider/Model/Auth registry、Usage、Cost 和 Telemetry
- JSON/RPC/SDK 三种集成方式
- 并行工具执行和 source-order 结果持久化
- MCP 和容器隔离的正确定位

本增强采用“兼容协议的教学 Runtime”方案：保留已有 S01-S11 作为历史教学链路，新增 S12-S14 三章，建立可测试、可运行、可对照 Pi 源码的 `src/pi-runtime/`。S11 最终实战接入这些稳定接口，但不把所有新机制隐藏回旧章节。

本规格不复制 Pi 源码，也不承诺成为 Pi 的替代品。Pi 的源代码和文档只作为架构、协议和行为参考。

## 2. 上游审查基线

审查基于 Pi 仓库当前 `main`，源码树 SHA：`b7bb00b936dbe21b8e160b3e89efdec361846699`，并参考版本 `0.84.2` 的 coding-agent、agent、ai 和 tui 包。

重点上游资料：

- `packages/coding-agent/docs/skills.md`
- `packages/coding-agent/docs/extensions.md`
- `packages/coding-agent/docs/sessions.md`
- `packages/coding-agent/docs/session-format.md`
- `packages/coding-agent/docs/compaction.md`
- `packages/coding-agent/docs/settings.md`
- `packages/coding-agent/docs/packages.md`
- `packages/coding-agent/docs/prompt-templates.md`
- `packages/coding-agent/docs/json.md`
- `packages/coding-agent/docs/rpc.md`
- `packages/coding-agent/docs/sdk.md`
- `packages/coding-agent/docs/providers.md`
- `packages/coding-agent/docs/models.md`
- `packages/coding-agent/docs/security.md`
- `packages/coding-agent/docs/containerization.md`
- `packages/agent/src/harness/session/*`
- `packages/agent/src/harness/compaction/*`
- `packages/agent/src/harness/skills.ts`
- `packages/agent/src/harness/system-prompt.ts`

## 3. 章节路线

已有章节保持不变：

- S01-S11：作为第一阶段的 Agent 和 Coding Agent 基础教程

新增章节：

| 章节 | 主题 | 结果 |
| --- | --- | --- |
| S12 | Runtime Compatibility | Pi-compatible session、context files、Skills、Trust |
| S13 | Resource and Extension Platform | ResourceLoader、Prompt、Extension、Package、Settings |
| S14 | Integration Runtime | Provider/Auth、Usage、JSON/RPC/SDK、并行工具、MCP、容器 |

S11 作为最终实战增强，不改变章节编号：它将从旧的自包含 runtime 迁移到 S12-S14 暴露的稳定接口，并增加跨资源、分支、RPC 和并行工具的完整任务。

## 4. Runtime 架构

新增教学 Runtime 放在共享协议和测试设施之外，但不侵入旧章节：

```text
src/pi-runtime/
├── protocol/
│   ├── messages.ts
│   ├── entries.ts
│   └── events.ts
├── session/
│   ├── session-manager.ts
│   ├── session-tree.ts
│   ├── jsonl-codec.ts
│   ├── migrations.ts
│   └── context-builder.ts
├── context/
│   ├── context-files.ts
│   ├── compaction.ts
│   └── branch-summary.ts
├── resources/
│   ├── resource-loader.ts
│   ├── skills.ts
│   ├── prompts.ts
│   ├── extensions.ts
│   ├── packages.ts
│   ├── settings.ts
│   ├── themes.ts
│   └── trust.ts
├── providers/
│   ├── provider-registry.ts
│   ├── model-registry.ts
│   ├── auth-store.ts
│   └── usage.ts
├── transport/
│   ├── json-events.ts
│   ├── rpc-server.ts
│   └── sdk.ts
├── tools/
│   ├── executor.ts
│   ├── parallel-batch.ts
│   └── execution-lanes.ts
└── testing/
    ├── fake-provider.ts
    ├── fake-mcp-server.ts
    └── fixtures.ts
```

边界规则：

- S01-S11 的教学实现继续留在对应章节目录。
- `src/pi-runtime` 只承载 S12-S14 和增强 S11 需要的稳定协议。
- `projects/my-pi` 通过接口依赖 Runtime，不直接读取 Runtime 内部状态。
- Pi TUI、JSON、RPC 和 SDK 都消费同一套事件和 session API。
- 资源加载、信任、工具审批和 OS/container 隔离是不同层次，不能互相冒充。

## 5. S12：Runtime Compatibility

### 5.1 Pi-compatible Session JSONL

实现显式版本的 session codec 和迁移器，支持：

- session header、version、session id、cwd、parent session
- entry 的 `id`、`parentId`、timestamp
- `message`
- `compaction`
- `branch_summary`
- `model_change`
- `thinking_level_change`
- `custom`
- `custom_message`
- `label`

支持 v1 线性格式到 v2 树形格式，以及 v3 `custom` 角色迁移。未知 entry 必须保留或产生可诊断错误，不能静默破坏有效前缀。

### 5.2 Session Tree

`SessionManager` 提供：

- `create`
- `open`
- `continueRecent`
- `inMemory`
- `list`
- `listAll`
- `appendMessage`
- `appendCompaction`
- `appendCustomEntry`
- `appendCustomMessageEntry`
- `appendLabelChange`
- `getLeafId`
- `getBranch`
- `getChildren`
- `getTree`
- `branch`
- `createBranchedSession`
- `fork`
- `clone`
- `buildContextEntries`
- `buildSessionContext`

树模型保证：

- 每个 entry 只有一个 parent，根 entry 的 parent 为 null。
- active leaf 决定当前模型上下文。
- `/tree` 在同一文件中切换分支。
- `/fork` 创建新 session 并恢复指定用户消息。
- `/clone` 复制当前 active branch。
- session name、resume、switch 和 list 具有稳定测试行为。

### 5.3 Context Builder 和 Compaction

Context Builder 从 active leaf 构建模型消息：

- `message` entry 进入上下文。
- `custom_message` 进入上下文。
- `custom` 只用于扩展状态，不进入上下文。
- `compaction` 生成 summary message，并使用 `retainedTail` 重建最新上下文。
- `branch_summary` 保留被放弃分支的重要上下文。

Compaction entry 必须记录：

- summary
- `firstKeptEntryId`
- `tokensBefore`
- `retainedTail`
- summary usage（如果有）
- details 和来源标记

自动 compaction 分为 threshold 和 overflow recovery；手动 `/compact` 使用相同的持久化 checkpoint。压缩失败、取消和重试都必须进入 session audit。

### 5.4 Context Files

从 cwd 向父目录查找并按稳定顺序拼接：

- 全局 `~/.pi/agent/AGENTS.md`
- 父目录到当前目录的 `AGENTS.md`
- `CLAUDE.md` 兼容文件
- 同目录 `AGENTS.override.md` 覆盖 `AGENTS.md`
- 全局和项目 `SYSTEM.md` / `APPEND_SYSTEM.md`

实现 `--no-context-files`。每个加载文件包含 path、source、trust 状态和内容摘要，便于 system prompt 审计。

### 5.5 Skills

实现 Agent Skills 兼容的 `SKILL.md`：

- frontmatter 的 name/description
- global、user、project、package、CLI 路径发现
- 递归发现和重复名称诊断
- 非法名称和缺失 description 的明确错误
- `/skill:name` 展开
- progressive disclosure：启动只注入 name/description，真正使用时加载完整内容
- skill 内容作为 prompt/context 输入，不自动执行其附带命令

### 5.6 Project Trust

Project Trust 独立于 tool approval：

- `ask`
- `always`
- `never`
- `--approve`
- `--no-approve`
- `~/.pi/agent/trust.json`

未信任项目不加载项目级 settings、skills、extensions 和 packages。非交互 JSON/RPC 模式不能弹 trust UI，必须使用明确策略并记录决定来源。

## 6. S13：Resource and Extension Platform

### 6.1 ResourceLoader

统一发现并合并：

- global resources
- `.agents/` 和 `.pi/` project resources
- CLI 显式资源
- Pi package resources

资源类型为 skills、prompts、extensions、themes、settings。每个资源携带 source path、trust、priority、name 和 content hash。加载失败只隔离当前资源，不阻断不相关资源。

支持 `reload`，reload 必须先 shutdown 旧资源，再加载新资源，并清理 timers、processes、watchers 和 listeners。

### 6.2 Prompt Templates

- Markdown + frontmatter
- `/template` 展开
- positional/named arguments
- 固定展开顺序：raw input -> extension command -> skill -> prompt template -> Agent
- 展开结果进入 session，便于恢复和审计

### 6.3 Extension API

实现以下注册能力：

- custom tool
- command
- shortcut
- flag
- provider
- event handler

支持以下重要事件：

- `project_trust`
- `session_start`
- `session_shutdown`
- `resources_discover`
- `before_agent_start`
- `context`
- `before_provider_headers`
- `before_provider_request`
- `after_provider_response`
- `tool_execution_start`
- `tool_call`
- `tool_execution_update`
- `tool_result`
- `tool_execution_end`
- `session_before_compact`
- `session_compact`
- `session_before_tree`
- `input`

每个 hook 明确是否可以修改 payload、阻止操作、返回替代结果、取消和传播错误。扩展状态通过 `appendEntry` 持久化，custom entry 不进入模型上下文。

`ctx.ui` 提供 notify、status、widget、select、confirm、input 和 custom UI；在 print/JSON/RPC 模式中必须有无 UI 的降级行为。

### 6.4 Pi Packages

支持 `package.json` 中的 `pi` manifest：

- extensions
- skills
- prompts
- themes

实现本地 npm/git source 解析、manifest 验证、project/global 安装位置、版本固定和安全审计。教学实现不执行真实远程安装，而是使用 local package fixture 和 fake installer 验证协议。

### 6.5 Settings、Themes、Keybindings

- 全局和项目 settings merge
- CLI 覆盖 settings
- `--no-*` 资源开关
- keybinding schema 和冲突诊断
- theme discovery 和 TUI adapter 注入
- reload 后设置和资源生效

## 7. S14：Integration Runtime

### 7.1 Provider / Model / Auth

实现：

- ProviderRegistry
- ModelRegistry
- model capability metadata
- `models.json` custom provider
- API key、OAuth、environment、auth profile resolution
- model switching 和 scoped models
- provider-specific retry、pricing、usage 和 error mapping

OpenAI-compatible provider 仍作为主教学路径，但 S14 增加一个非 OpenAI 协议 fake provider，证明 provider 抽象不是 baseURL 字符串替换。

### 7.2 Usage、Cost、Telemetry

统计 input/output/cacheRead/cacheWrite tokens、context usage、model cost 和 session totals。Telemetry 只记录 schema contract，不发送 prompt、文件、API key 或 session 内容。默认关闭或显式 opt-in，并提供 deterministic adapter test。

### 7.3 JSON、RPC、SDK

JSON mode 输出可重放、无丢失的事件流。RPC 使用严格 LF-delimited JSONL：

- request id
- response/error
- notification
- prompt
- abort
- session/model/settings/resource 查询
- steering/follow-up queue

SDK 提供：

- `createAgentSession`
- in-memory session
- event subscription
- provider/resource loader injection
- runtime replacement

三种方式共享同一 Runtime，不能分别实现三套 Agent Loop。

### 7.4 Parallel Tool Executor

- 默认只读工具可并行。
- 写、patch、Git mutation 进入 serial lane。
- execution start 按 assistant source order。
- update/end 可按完成顺序到达。
- 最终 result 按 source order 持久化。
- 支持 per-tool execution mode、termination hint、batch cancellation。

### 7.5 MCP 和容器

Pi 明确不内置 MCP、sub-agent、plan mode、todo 和 permission popups。本教程将其作为设计哲学和外部适配案例：

- fake MCP server 只在 S14 测试中运行。
- MCP client 作为 Extension/Package adapter。
- tool namespace、schema、timeout、cancel、disconnect、approval 和 audit 都由 adapter 负责。
- Docker adapter 展示 workspace mount、network policy、user mapping 和 timeout。
- OpenShell/Gondolin 作为架构对照，不作为默认依赖。
- 明确区分 application guard、approval 和 OS/container isolation。

## 8. S11 增强实战

S11 使用 S12-S14 稳定接口，实战工作区包含：

- `AGENTS.md`：项目规范
- `.pi/SYSTEM.md`：项目系统提示
- `.pi/skills/test-repair/SKILL.md`：测试修复 skill
- `.pi/prompts/review.md`：代码审查模板
- `.pi/extensions/ask-question.ts`：可交互工具和审批 hook
- `my-pi.config.json`：无凭据项目设置

端到端任务：

1. 读取并展示上下文文件来源。
2. 通过 trust 决定是否加载项目资源。
3. 使用 skill 分析失败测试。
4. 模型产生多个只读 tool call，验证并行执行。
5. 通过 extension tool 触发审批。
6. 修改文件并运行测试。
7. 触发 compaction，保存 checkpoint 和 retained tail。
8. `/fork` 出两条修复路线，使用 `/tree` 对比。
9. 通过 JSON/RPC 客户端继续同一个 session。
10. 输出 diff、usage、cost、session id 和 audit entries。

## 9. 兼容性、错误和安全

- S01-S11 原入口保持可运行，不被 S12-S14 强制迁移。
- S12 codec 使用显式版本和 migration，不静默丢弃有效 entry。
- 损坏 session 保留有效前缀并返回诊断错误。
- 资源错误按资源隔离。
- RPC 请求错误不终止整个进程。
- Provider 错误分类为 auth、rate-limit、transient、protocol、context、tool、cancelled。
- 未信任资源不能进入 system prompt 或工具注册表。
- Skill、Extension、Package 和 MCP 都被视为不可信代码/指令源，文档必须明确安全边界。
- 应用层路径 guard 不能宣称替代 OS/container sandbox。

## 10. 测试策略

所有测试默认不需要 API Key 或网络：

- Pi JSONL v1/v2/v3 codec、migration、未知 entry 和损坏尾记录
- tree branch、fork、clone、resume、switch、labels、session list
- compaction checkpoint、retained tail、branch summary 和 overflow retry
- context file precedence、override、disable、source tracking
- skill frontmatter、discovery、duplicate、progressive loading、trust filtering
- ResourceLoader priority、reload、cleanup、package manifest
- Extension hook ordering、block/transform/replace/cancel、custom UI fallback
- Provider/model/auth registry 和 usage/cost/telemetry redaction
- JSON replay、RPC framing、request isolation、steering/follow-up
- parallel read tools、serial mutation tools、result ordering、batch cancellation
- fake MCP lifecycle、schema mapping、approval、disconnect
- fake container adapter mount/network/timeout policy
- S11 完整跨资源 session 实战

真实 provider、真实 interactive TUI、Docker/OpenShell 只做手工 smoke test，不进入 CI。

## 11. 文档和验收

README 新增“Pi 能力覆盖矩阵”，每个能力标注：

- 已实现教学版本
- 对应 S12/S13/S14
- 对应 Pi 包和源码路径
- 与官方行为的差异
- 安全和兼容性边界

修正当前过宽表述：

- “production-oriented” 改为“production-oriented composition exercise”。
- OpenAI-compatible provider portability 明确只适用于协议兼容 endpoint。
- `--resume` 明确区分旧线性 session 和 S12 Pi-compatible tree session。
- TUI 使用 `StreamEvent` 加 `ApplicationEvent` 两条明确协议，不再声称只有一条事件流。
- 凭据只能放环境变量或 auth store，不写入项目配置。

最终验收：

- S12-S14 每章都有完整中文 README、可运行入口和 deterministic tests。
- 旧 S01-S11 入口不回归。
- `AGENTS.md`/Skills/Trust 能改变并可追踪最终 system prompt。
- Pi-compatible session 能 tree/fork/clone/compact/recover。
- S13 能 discovery/reload/disable/audit resources。
- S14 能 CLI/JSON/RPC/SDK 驱动同一个 runtime。
- MCP/container 作为外部适配，不污染核心 Agent Loop。
- S11 完成跨资源、跨分支、跨传输方式的完整 coding task。
- `npm run check`、`npm test`、`npm run smoke`、`npm run docs:smoke` 通过。
