# S11：生产导向 Coding Agent 核心

本章把协议、工具、审批、会话、预算和 Pi TUI 组合成一个可运行的本地 Coding Agent。命令入口是 `projects/my-pi/src/cli.ts`；lesson walkthrough 使用 `createRuntimeApp`、`ResourceLoader`、tree session、transport 和 `ToolExecutor` 的 public interfaces，不复制 Pi 源码。

## 本章目标

- 用命令行、环境变量和默认值解析工作区、模式、审批、模型和会话配置。
- 从工作区根目录 `my-pi.config.json` 读取项目配置，优先级为 CLI > env > project > defaults。
- 由 `Planner` 建立任务、项目元数据、Git 状态和允许工具的初始上下文。
- 由 `TaskLoop` 在预算范围内请求模型，并通过应用拥有的 `ToolRegistry` 分发工具调用。
- 在发布每个 `StreamEvent` 前先写入 JSONL 会话文件。
- 把非零测试结果作为结构化诊断返回模型，执行有限次数的修复。
- 用 TUI 或逐行 JSON 输出过程，并用明确的退出码结束任务。
- 用临时 fixture 验证 `AGENTS.md`、`.pi/SYSTEM.md`、Skills、extension、trust、fork、compaction、JSON/RPC/SDK 和并行读取。

## 先确认 CLI

```bash
npm run my-pi -- --help
npm test -- projects/my-pi/test/cli.test.ts
npm test -- projects/my-pi/test/coding-agent.test.ts
npm run s11
```

没有 API Key 的情况下，以上测试完全使用 fake provider 和临时工作区，不访问网络。配置错误退出码为 `2`，任务失败为 `1`，用户按 Ctrl-C 为 `130`，成功完成为 `0`。

## 端到端练习：修复 slugify

仓库中的 `examples/buggy-ts-project` 是一个故意有 bug 的小 TypeScript 项目。先直接观察失败：

```bash
npm run fixture:test
```

失败值应为 `hello,-typescript!-2026`，期望值是 `hello-typescript-2026`。不要先改文件，把这个失败交给 Agent。

### 1. Discovery：发现问题

默认 `explain` 模式只允许读取和只读 Git 查询，适合先让 Agent 阅读项目：

```bash
export OPENAI_API_KEY='replace-with-your-key'
export OPENAI_MODEL='gpt-4o-mini'
npm run my-pi -- \
  --workspace examples/buggy-ts-project \
  --mode explain \
  "阅读 slugify 实现和失败测试，解释失败原因，不要修改文件"
```

Agent 会先读取 `src/slugify.ts`、测试和项目状态，再输出解释。`explain` 不会因为审批模式较宽而获得写权限。

### 2. Plan：提出计划

仍然保持 `explain`，要求输出可检查的最小计划：

```bash
npm run my-pi -- \
  --workspace examples/buggy-ts-project \
  --mode explain \
  --json \
  "给出修复 slugify 的最小计划，列出要改的文件和验证命令，不要执行修改"
```

`--json` 每行输出一个 JSON 事件，适合保存日志或交给 `jq`：

```bash
npm run my-pi -- --workspace examples/buggy-ts-project --json "检查 slugify" | tee /tmp/my-pi-s11.jsonl
```

### 3. Approval：批准编辑

进入 `edit` 模式并使用默认的 `safe` 审批。读取会自动通过，写文件会在交互式终端中逐次询问：

```bash
npm run my-pi -- \
  --workspace examples/buggy-ts-project \
  --mode edit \
  --approval safe \
  "按测试期望修复 slugify，先说明计划，再请求批准"
```

安全模式在非交互环境中不会假装得到批准。没有可用确认输入时，写入会被拒绝，任务返回失败退出码 `1`，而不是卡住或默认同意。CI 中应使用 `--json` 收集失败事件，或使用 fake provider 做集成测试。

### 4. Edit、Test、Repair：修改并验证

需要允许 Agent 自动写入、但仍要求命令确认时，可以使用 `auto-edit`：

```bash
npm run my-pi -- \
  --workspace examples/buggy-ts-project \
  --mode implement \
  --approval auto-edit \
  --repair-budget 2 \
  "修复 slugify，运行 npm test；如果失败，读取诊断后最多修复两次并再次测试"
```

TaskLoop 会把 `run_command` 的非零结果作为结构化测试诊断，消耗有限的 repair budget，然后把诊断带回模型。成功的测试结果会清空剩余失败；预算耗尽仍失败时，最终事件会说明失败原因。

### 5. Diff Review：人工复查

Agent 不会自动提交或改变 Git 历史。完成后始终人工复查：

```bash
git -C examples/buggy-ts-project diff -- src/slugify.ts test/slugify.test.ts
git -C examples/buggy-ts-project status --short
npm run fixture:test
```

CLI 提供的 `git_status`、`git_diff` 和 `git_log` 只是只读工具。命令策略也拒绝 `git commit`、`git push`、`git reset`、`git clean` 等 Git 变更；需要提交时由人明确执行。

### 6. Resume：从会话继续

每个会话写入 `workspace/.my-pi/sessions/<session>.jsonl`。指定稳定的会话名后，可以在中断或失败后恢复模型消息和事件：

```bash
npm run my-pi -- \
  --workspace examples/buggy-ts-project \
  --session-root .my-pi/sessions \
  --mode implement \
  --approval safe \
  --resume slugify-repair \
  "继续修复并运行测试"
```

`--resume <session>` 会把 `resume: true` 传给 Agent；如果只想继续已有上下文，也可以省略任务文字。

## 三种运行模式

### `explain`

只读发现、解释和计划。写文件、补丁和命令执行都会被拒绝，适合代码审查和变更前分析。

### `edit`

允许编辑文件，但命令执行仍需要确认。适合人工批准每个修改并让人运行测试的工作流。

### `implement`

允许完整的 inspect-edit-test-repair 循环，仍受审批模式、命令安全策略和预算限制。

## 三种审批模式

### `safe`

只自动批准读取。写文件和命令在交互式终端中询问；非交互环境中确认失败并安全拒绝。

### `auto-edit`

自动批准写文件和补丁，命令仍需确认。适合已经审阅计划、但不希望逐文件确认的修复。

### `full-auto`

自动批准普通工作区操作，但危险命令仍被命令策略阻止。它不是容器或操作系统沙箱，生产环境仍应使用独立工作区、权限隔离和进程沙箱。

## Fake Provider 集成测试

核心集成测试把模型响应和工具注册表替换为确定性的 fake 实现，验证发现、编辑、失败测试、修复、成功测试、会话持久化和最终 diff，而不需要网络。`npm run s11` 还会运行同一组 runtime interfaces 的临时 fixture walkthrough：

```bash
npm test -- \
  projects/my-pi/test/cli.test.ts \
  projects/my-pi/test/coding-agent.test.ts

npm run s11
```

仓库测试和故意失败 fixture 要分开运行。仓库测试明确排除尚未修复的示例，并串行运行以避免资源受限环境中的超时噪声：

```bash
npm run typecheck
npm run lint
npm run format:check
npm test
```

下面的命令只运行故意失败的 fixture，修复前预期退出非零：

```bash
npm run fixture:test
```

完成本章的真实 API 修复流程后，再次运行同一命令应通过；没有 API Key 时使用上面的 fake-provider 集成测试验证，不要把故意失败的 fixture 当作仓库回归测试。

生产使用时仍应在应用层提供工作区守卫、审批、命令限制和独立进程沙箱；JSONL 会话、预算和 `full-auto` 都不是容器级安全边界。真实 provider、Pi TUI、MCP 和 Docker/OpenShell smoke 不属于默认 S11 命令；请使用 S14 README 中说明的手工边界。
