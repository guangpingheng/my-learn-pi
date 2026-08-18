# my-learn-pi 设计规格

## 1. 项目目标

`my-learn-pi` 是一个中文学习型开源仓库，用 claw0 的渐进式教学风格拆解学习 Pi coding agent。

项目不复制 Pi 源码，也不把 Pi 官方包当作黑盒完成全部教程，而是先用原创的最小 TypeScript 实现解释 Agent Runtime 的关键机制，再在适合的章节使用 Pi 官方 TUI 包，最后完成一个面向个人开发环境、生产导向的 Coding Agent。

目标读者可以从一个最小的 Agent Loop 开始，逐步理解：

- OpenAI 兼容模型协议和流式事件
- 工具声明、校验和分发
- 会话持久化和上下文管理
- Coding Tools 与工作区安全边界
- 扩展生命周期和事件钩子
- TUI 与 Agent 事件流的关系
- 超时、重试、取消、预算和恢复
- 一个可在真实仓库中工作的本地 Coding Agent

项目目标仓库为 `https://github.com/guangpingheng/my-learn-pi`，创建为 Public。

## 2. 已确认的技术与范围

- 语言：TypeScript
- 运行时：Node.js 22+
- 包管理器：npm
- 测试：Vitest
- 类型检查：TypeScript strict mode
- 文档：中文为主，代码和 API 名称使用英文
- 模型：OpenAI 兼容接口优先
- 配置：`OPENAI_API_KEY`、`OPENAI_BASE_URL`、`OPENAI_MODEL`
- 学习方式：从零实现关键机制为主
- 真实模型：教程示例默认面向真实 API，不以 Mock 取代真实链路；测试使用 fake provider 或录制响应避免依赖网络
- TUI：第 8 章从零实现最小 TUI；第 9 章和第 11 章使用 `@earendil-works/pi-tui`
- 许可证：MIT

## 3. 学习路径

仓库采用 11 章路线。每章引入一个主要机制，保留完整入口、中文讲解、实验和测试。章节代码按前章概念累加，但每章仍可单独运行。

| 章节 | 主题 | 核心成果 |
| --- | --- | --- |
| `s01` | Agent Loop | 基于消息、`stop_reason` 和循环退出条件的最小 Agent |
| `s02` | OpenAI 兼容模型 | 请求、流式响应、统一模型事件和配置 |
| `s03` | Tool Use | 工具 schema、注册表、参数校验和执行分发 |
| `s04` | Sessions | JSONL 事件日志、会话恢复和会话列表 |
| `s05` | Context Management | token 预算、历史裁剪、摘要压缩和上下文重试 |
| `s06` | Coding Tools | 读写文件、搜索、目录浏览、受限命令执行 |
| `s07` | Extensions | 生命周期事件、扩展 API、日志和命令扩展 |
| `s08` | 从零实现最小 TUI | 输入、流式输出、状态展示和终端刷新原理 |
| `s09` | 使用 Pi TUI 承载 Agent 事件流 | 使用 `@earendil-works/pi-tui` 的事件适配器 |
| `s10` | Resilience | 超时、重试、退避、取消、错误分类和预算控制 |
| `s11` | Production-Oriented Coding Agent | 在真实代码仓库中完成分析、修改、测试和恢复闭环 |

章节依赖关系：

```text
s01 -> s02 -> s03 -> s04 -> s05 -> s06 -> s07 -> s08 -> s09 -> s10 -> s11
```

## 4. 仓库结构

```text
my-learn-pi/
├── README.md
├── README.zh.md
├── package.json
├── tsconfig.json
├── .env.example
├── .gitignore
├── sessions/
│   └── zh/
│       ├── s01-agent-loop/
│       │   ├── README.md
│       │   └── main.ts
│       ├── s02-openai-compatible/
│       ├── s03-tool-use/
│       ├── s04-sessions/
│       ├── s05-context-management/
│       ├── s06-coding-tools/
│       ├── s07-extensions/
│       ├── s08-minimal-tui/
│       ├── s09-pi-tui-events/
│       ├── s10-resilience/
│       └── s11-production-coding-agent/
├── src/
│   ├── config/
│   ├── llm/
│   ├── protocol/
│   └── testing/
├── projects/
│   └── my-pi/
├── references/
│   ├── pi-source-map.md
│   ├── openclaw-concept-map.md
│   └── glossary.md
├── test/
├── examples/
└── .github/
    └── workflows/
```

每个章节目录使用固定文档模板：

1. 学习目标和前置知识
2. 本章新增概念
3. 完整代码
4. 逐段解释
5. 运行方式
6. 关键实验
7. 常见错误和排查方法
8. 与 Pi 源码的对应关系
9. 本章小结和下一章预告

`src/` 只放确实跨章节复用的最小基础设施，例如配置加载、协议类型、OpenAI 兼容 provider 和测试 fake。章节的核心机制必须在章节入口中保持可见，不能因为过度抽象而变成黑盒。

## 5. 核心抽象

核心类型和边界保持小而明确：

- `Message`：表示 `system`、`user`、`assistant`、`tool` 消息。
- `StreamEvent`：表示文本增量、工具调用增量、工具结果、状态、警告和错误。
- `ToolDefinition`：包含名称、描述、JSON Schema 参数和执行函数。
- `SessionStore`：追加事件、恢复历史和读取当前上下文。
- `ModelProvider`：将 OpenAI 兼容接口转换成统一的流式事件。
- `Agent`：负责状态机、工具循环和生命周期编排。
- `Extension`：通过生命周期钩子观察或扩展 Agent，不直接修改主循环。
- `WorkspaceGuard`：规范化路径并限制工具只能访问工作区。
- `ApprovalPolicy`：根据运行模式决定是否需要用户确认。
- `ResiliencePolicy`：统一控制超时、重试、退避、取消和预算。

职责边界如下：

- LLM 层只负责请求和协议转换，不决定是否执行工具。
- Agent 层只负责循环编排，不直接访问文件系统或终端。
- Tool 层负责能力实现，并通过 `WorkspaceGuard` 约束副作用。
- Session 层负责持久化和恢复，不负责模型调用。
- UI 层只消费 `StreamEvent`，不参与 Agent 决策。
- Resilience 层包装模型和工具调用，统一处理暂时性失败和取消。

## 6. 数据流

```text
用户输入
  ↓
Session 追加 user message
  ↓
Agent Loop 请求 ModelProvider
  ↓
模型产生 text / tool_call / stop_reason
  ├── text       -> 输出事件并继续或结束
  ├── tool_call  -> Tool Registry 校验并执行
  │                  ↓
  │                tool result 写回 Session
  │                  ↓
  │                回到 Agent Loop
  └── error      -> 分类、重试、取消或返回可读错误
```

TUI、JSON 输出和测试都消费同一个 `StreamEvent` 流。这样 UI 不会与 Agent 状态机耦合，也可以在无终端环境中验证同一条执行链路。

## 7. 错误处理

错误必须被分类，而不是全部转成普通字符串：

| 类型 | 行为 |
| --- | --- |
| 配置错误 | 启动时失败，并说明缺少或无效配置 |
| 认证错误 | 不重试，提示 API Key 或 base URL |
| 限流或临时网络错误 | 使用指数退避重试，并受预算限制 |
| 模型协议错误 | 保存原始响应，终止当前轮次 |
| 工具参数错误 | 返回结构化 tool error，让模型修正 |
| 工具权限错误 | 拒绝执行并记录审计事件 |
| 用户取消 | 立即停止当前轮次，保留已产生事件 |
| 上下文过长 | 压缩或裁剪后重试 |
| 工作区越界 | 永不执行，返回明确的安全错误 |

## 8. 第 8 章：从零实现最小 TUI

第 8 章保留底层教学价值，不依赖 Pi TUI 包。实现范围限定为理解 Agent 事件展示所必需的最小能力：

- 读取用户输入
- 显示模型文本增量
- 显示工具调用开始、进行中和完成状态
- 显示错误和取消状态
- 处理基本终端刷新
- 将同一个 `StreamEvent` 流连接到一个简单交互循环

本章不实现完整组件系统、差分渲染引擎或复杂布局。目标是让读者理解“事件流如何驱动终端界面”，而不是重新实现 Pi TUI。

## 9. 第 9 章：使用 Pi TUI 承载 Agent 事件流

第 9 章直接使用固定版本的 `@earendil-works/pi-tui`，不复制或重写其内部实现。章节内容包括：

- Pi TUI 的入口、组件模型和刷新机制
- 将 `StreamEvent` 转换成文本、工具状态、错误和任务状态
- 实现一个薄的 TUI adapter
- 处理流式输出和用户取消
- 对比第 8 章自制 TUI 与官方 TUI 的职责边界
- 在 `references/pi-source-map.md` 中标注 Pi `packages/tui` 的源码入口

第 9 章的最终产物是一个可以承载前面 Agent Loop 和 Tool Use 的小型 Pi TUI 应用。

## 10. 第 10 章：Resilience

第 10 章集中讲解生产运行时的可靠性，不把这些机制隐含在最终项目中：

- 超时和 `AbortSignal` 取消传播
- 指数退避、最大重试次数和总预算
- 认证错误、限流错误、协议错误和工具错误分类
- 模型响应异常时的安全终止
- 上下文过长时的压缩和重试
- 工具失败后的结构化反馈
- 单轮最大模型请求数、工具调用数、命令时间和输出长度
- session 内修改型工具串行化
- JSONL 事件先写后更新内存状态，支持崩溃恢复

本章所有可靠性策略都使用 fake provider、临时目录和可控时钟测试，避免测试依赖真实网络。

## 11. 第 11 章：Production-Oriented Coding Agent

第 11 章是核心实战环节，使用第 9 章的 `@earendil-works/pi-tui` 作为交互层，并整合前 10 章能力。

### 11.1 目标

完成一个可以在真实代码仓库中工作的本地 Coding Agent：

```text
用户任务
  ↓
任务理解与执行计划
  ↓
读取项目上下文
  ↓
模型决定：回答 / 修改文件 / 执行命令 / 继续调查
  ↓
工具调用与权限确认
  ↓
运行检查或测试
  ↓
根据结果修复
  ↓
展示 diff、测试结果和最终总结
```

### 11.2 目录边界

```text
projects/my-pi/
├── src/
│   ├── cli.ts
│   ├── app.ts
│   ├── agent/
│   │   ├── coding-agent.ts
│   │   ├── task-loop.ts
│   │   ├── planner.ts
│   │   └── result-summary.ts
│   ├── tools/
│   │   ├── read-file.ts
│   │   ├── write-file.ts
│   │   ├── apply-patch.ts
│   │   ├── list-files.ts
│   │   ├── search-files.ts
│   │   ├── run-command.ts
│   │   └── git-tools.ts
│   ├── workspace/
│   │   ├── workspace-guard.ts
│   │   ├── ignore-rules.ts
│   │   └── snapshots.ts
│   ├── approvals/
│   │   ├── approval-policy.ts
│   │   └── terminal-prompter.ts
│   ├── session/
│   ├── tui/
│   ├── extensions/
│   └── config/
├── test/
├── README.md
└── package.json
```

### 11.3 用户能力

- 交互式 REPL：多轮任务、流式输出、工具状态和 Ctrl-C 取消。
- 非交互模式：支持 `my-pi "修复测试"`，用于脚本和 CI。
- 会话管理：`--resume` 恢复历史，保存模型消息、工具调用、审批和错误事件。
- 代码理解：读取 README、项目配置、Git 状态、相关源码和测试文件。
- 文件修改：优先使用结构化 patch，并展示修改前后的 diff。
- 搜索能力：文件名过滤、文本搜索，忽略 `.git`、`node_modules`、构建目录和敏感文件。
- 命令执行：默认要求确认，限制工作目录，捕获 stdout、stderr、退出码和超时。
- 测试闭环：修改后运行项目测试或用户指定命令，并根据失败结果继续修复。
- Git 感知：查看 status、diff、log；默认不自动 commit、不自动 push、不删除用户已有改动。

### 11.4 审批和运行模式

审批模式：

- `safe`：读操作自动执行，写文件和命令逐次确认。
- `auto-edit`：允许工作区内文件修改，命令仍需确认。
- `full-auto`：明确警告后允许自动执行，但仍禁止越界路径和危险命令。

运行模式：

- `explain`：只分析，不修改。
- `edit`：允许修改，不主动执行命令。
- `implement`：修改后自动运行检查并修复。

### 11.5 安全和可靠性

- 路径规范化和工作区根目录限制
- 符号链接检查
- 敏感文件拒绝访问
- 命令 allowlist/denylist 和危险命令阻断
- 输出截断和最大执行时间
- 所有副作用操作都有审批事件
- 配置优先级为命令行参数 > 环境变量 > 项目配置 > 默认值
- 结构化日志记录 request id、session id、tool call id、耗时和错误类别
- 同一 session 内串行执行修改型工具，避免并发写文件
- 崩溃后从 JSONL 最后一个完整事件恢复

### 11.6 端到端实战

仓库提供一个带故意缺陷的示例 TypeScript 项目，实战流程为：

1. 使用 `my-pi` 分析项目结构和失败测试。
2. 让 Agent 修改源码。
3. 要求 Agent 运行测试并处理失败。
4. 查看最终 diff、工具审计记录和测试结果。
5. 使用 `--resume` 继续一个中断的任务。
6. 切换 `explain`、`edit`、`implement` 三种模式比较行为。
7. 使用 fake provider 和临时目录运行完整集成测试。

第 11 章做到个人开发环境可用、架构接近真实 Coding Agent、关键安全边界可测试，但不实现多用户服务端、容器级沙箱、自动 Git push、完整 IDE 协议、多 Agent 协作或企业级密钥管理。

## 12. 测试和工程质量

验证分为三层：

- 静态检查：`npm run typecheck`、`npm run lint`
- 单元测试：`npm test`
- 章节冒烟测试：无 API Key 验证启动、协议转换、工具调用、持久化、TUI adapter 和错误路径

真实模型运行作为手工验证，不放入 CI。CI 只依赖 fake provider、临时工作区和确定性 fixture。

重点测试场景包括：

- 流式文本和 tool call 协议转换
- stop reason 驱动的 Agent 状态机
- 工具 schema 和无效参数
- JSONL session 追加、恢复和损坏尾记录
- 上下文裁剪和摘要触发条件
- 工作区越界、符号链接和敏感文件拦截
- 命令确认、超时、取消和输出截断
- 重试次数、退避和不可重试错误
- 修改型工具串行执行
- TUI adapter 对所有主要 `StreamEvent` 的展示
- 第 11 章完整任务闭环

## 13. 上游参考和许可证

README 和 `references/` 中明确链接：

- Pi：`https://github.com/earendil-works/pi`
- claw0：`https://github.com/shareAI-lab/claw0`

`references/pi-source-map.md` 记录教学概念与 Pi 官方包、目录和源码入口的对应关系；`references/openclaw-concept-map.md` 记录与 OpenClaw 风格的概念映射。

本项目使用 MIT License。文档明确声明：本项目是原创学习实现，不是 Pi 官方项目，不复制 Pi 或 claw0 的源码。

## 14. 交付和发布

实施完成后执行：

1. 初始化 Git 仓库并提交设计、代码、文档和测试。
2. 检查 `.env`、API Key、session 数据和构建产物没有进入 Git。
3. 执行 `npm run check`、`npm test` 和章节冒烟测试。
4. 检查 GitHub Actions 配置和 README 快速开始路径。
5. 使用 GitHub CLI 创建 `guangpingheng/my-learn-pi` Public 仓库。
6. 推送默认分支并返回仓库 URL。

若本机没有 GitHub CLI 登录权限，必须明确报告授权阻塞，不声称仓库已创建或代码已推送。

## 15. 验收标准

- 新用户可按 README 在 Node.js 22+ 环境安装并运行至少一个章节。
- 11 个章节目录、文档、入口和依赖关系完整。
- `s08` 展示从零实现的最小 TUI 原理。
- `s09` 使用 `@earendil-works/pi-tui` 完成 Agent 事件流适配。
- `s10` 独立覆盖 Resilience 机制并有确定性测试。
- `s11` 使用 Pi TUI 完成真实 Coding Agent 闭环。
- 无 API Key 时，类型检查、Lint、单元测试和冒烟测试仍可通过。
- 文件和命令工具具备可测试的工作区安全边界和审批策略。
- README、源码索引、术语表、许可证和上游引用完整。
- 不提交密钥、个人 session、依赖缓存或构建产物。
- 目标 Public GitHub 仓库创建并成功推送，或明确报告权限阻塞。
