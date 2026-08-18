# my-learn-pi Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and publish a Chinese, claw0-style TypeScript learning repository that explains Pi's agent architecture through 11 runnable stages and ends with a production-oriented local coding agent.

**Architecture:** Keep the teaching path visible in `sessions/zh/s01...s11`, with only protocol, configuration, model-provider, and test fakes shared from `src/`. The final `projects/my-pi` application owns orchestration, tools, sessions, workspace security, approvals, resilience, and a thin adapter over `@earendil-works/pi-tui`; every UI surface consumes the same `StreamEvent` protocol.

**Tech Stack:** TypeScript, Node.js 22+, npm, native `fetch`, OpenAI-compatible HTTP/SSE, `@earendil-works/pi-tui`, Vitest, ESLint, Prettier, GitHub Actions.

## Global Constraints

- 语言：TypeScript
- 运行时：Node.js 22+
- 包管理器：npm
- 测试：Vitest
- 类型检查：TypeScript strict mode
- 文档：中文为主，代码和 API 名称使用英文
- 模型：OpenAI 兼容接口优先
- 配置：`OPENAI_API_KEY`、`OPENAI_BASE_URL`、`OPENAI_MODEL`
- 学习方式：从零实现关键机制为主
- 真实模型：教程示例默认面向真实 API；测试使用 fake provider 或录制响应避免依赖网络
- TUI：第 8 章从零实现最小 TUI；第 9 章和第 11 章使用 `@earendil-works/pi-tui`
- 许可证：MIT
- 不复制 Pi 或 claw0 源码；所有教学实现使用原创代码
- 不提交 API Key、`.env`、session 数据、依赖缓存或构建产物
- 默认不让最终 Agent 自动 commit、push、删除用户已有改动或越过工作区根目录

## File Map

**Repository foundation**

- Create: `package.json` - scripts, exact runtime/dev dependency versions, and chapter commands.
- Create: `tsconfig.json` - strict TypeScript configuration shared by the repository.
- Create: `eslint.config.mjs` - lint rules for TypeScript and teaching examples.
- Create: `.prettierrc.json` - stable formatting rules.
- Create: `.gitignore` - environment files, sessions, coverage, build output, and dependencies.
- Create: `.env.example` - OpenAI-compatible configuration names without secrets.
- Create: `src/config/env.ts` - validated environment loader.
- Create: `src/protocol/messages.ts` - model message and tool-call types.
- Create: `src/protocol/events.ts` - shared `StreamEvent` union.
- Create: `src/llm/provider.ts` - `ModelProvider` contract and request types.
- Create: `src/testing/fake-provider.ts` - deterministic provider for tests and demos.
- Create: `test/setup.ts` - common Vitest setup.

**Teaching sessions**

- Create: `sessions/zh/s01-agent-loop/main.ts`, `README.md`.
- Create: `sessions/zh/s02-openai-compatible/main.ts`, `README.md`.
- Create: `sessions/zh/s03-tool-use/main.ts`, `README.md`.
- Create: `sessions/zh/s04-sessions/main.ts`, `README.md`.
- Create: `sessions/zh/s05-context-management/main.ts`, `README.md`.
- Create: `sessions/zh/s06-coding-tools/main.ts`, `README.md`.
- Create: `sessions/zh/s07-extensions/main.ts`, `README.md`.
- Create: `sessions/zh/s08-minimal-tui/main.ts`, `README.md`.
- Create: `sessions/zh/s09-pi-tui-events/main.ts`, `README.md`.
- Create: `sessions/zh/s10-resilience/main.ts`, `README.md`.
- Create: `sessions/zh/s11-production-coding-agent/main.ts`, `README.md`.

**Final application**

- Create: `projects/my-pi/src/cli.ts` - CLI argument parsing and process exit behavior.
- Create: `projects/my-pi/src/app.ts` - application composition root.
- Create: `projects/my-pi/src/agent/coding-agent.ts` - coding task orchestration.
- Create: `projects/my-pi/src/agent/task-loop.ts` - bounded model/tool loop.
- Create: `projects/my-pi/src/agent/planner.ts` - initial task-context and plan prompt.
- Create: `projects/my-pi/src/agent/result-summary.ts` - structured final summary.
- Create: `projects/my-pi/src/tools/*.ts` - read, write, patch, search, command, and Git tools.
- Create: `projects/my-pi/src/workspace/*.ts` - path, ignore, and snapshot protection.
- Create: `projects/my-pi/src/approvals/*.ts` - approval policies and terminal prompts.
- Create: `projects/my-pi/src/session/*.ts` - durable session event store and recovery.
- Create: `projects/my-pi/src/resilience/*.ts` - production-agent error, retry, timeout, budget, and lane policies.
- Create: `projects/my-pi/src/tui/pi-tui-adapter.ts` - isolated official TUI integration.
- Create: `projects/my-pi/src/extensions/*.ts` - extension loading and lifecycle dispatch.
- Create: `projects/my-pi/src/config/*.ts` - CLI/project configuration resolution.
- Create: `projects/my-pi/test/*.test.ts` - deterministic unit and integration tests.

**Documentation and automation**

- Create: `README.md` - English project overview and quick start.
- Create: `README.zh.md` - primary Chinese learning guide.
- Create: `references/pi-source-map.md` - Pi package and source-entry map.
- Create: `references/openclaw-concept-map.md` - OpenClaw-style concept map.
- Create: `references/glossary.md` - bilingual terminology.
- Create: `LICENSE` - MIT license.
- Create: `examples/buggy-ts-project/*` - deterministic project used by `s11`.
- Create: `.github/workflows/ci.yml` - no-key typecheck, lint, tests, and smoke checks.

---

### Task 1: Bootstrap The TypeScript Repository

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `eslint.config.mjs`
- Create: `.prettierrc.json`
- Create: `.gitignore`
- Create: `.env.example`
- Create: `src/config/env.ts`
- Create: `src/protocol/messages.ts`
- Create: `src/protocol/events.ts`
- Create: `src/llm/provider.ts`
- Create: `src/testing/fake-provider.ts`
- Create: `test/setup.ts`
- Test: `test/foundation.test.ts`

**Interfaces:**
- `loadEnv(source?: NodeJS.ProcessEnv): AppConfig`
- `ModelProvider.stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelStreamEvent>`
- `FakeProvider` accepts a fixed `ModelStreamEvent[]` sequence and yields it asynchronously.
- `StreamEvent` variants are `text-delta`, `tool-call`, `tool-result`, `usage`, `status`, `error`, and `done`.

- [ ] **Step 1: Write failing foundation tests**

  Assert that `loadEnv` rejects a missing `OPENAI_API_KEY` or `OPENAI_MODEL`, applies `https://api.openai.com/v1` when `OPENAI_BASE_URL` is absent, and that `FakeProvider` yields its configured sequence in order.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- test/foundation.test.ts`
  Expected: FAIL because the package and source files do not exist.

- [ ] **Step 3: Add package configuration and shared types**

  Configure `typecheck`, `lint`, `format:check`, `test`, `check`, `s01` through `s11`, and `smoke` scripts. Use strict ESM TypeScript. Define discriminated unions so later code can narrow events by `type` without casts.

- [ ] **Step 4: Implement environment loading and fake provider**

  Copy only the three accepted environment variables into `AppConfig`; do not read arbitrary model settings. Implement `FakeProvider.stream` with `for await`-compatible asynchronous delivery and `AbortSignal` cancellation.

- [ ] **Step 5: Run foundation verification**

  Run: `npm test -- test/foundation.test.ts && npm run typecheck && npm run lint`
  Expected: PASS with no API key or network access.

- [ ] **Step 6: Commit the foundation**

  ```bash
  git add package.json tsconfig.json eslint.config.mjs .prettierrc.json .gitignore .env.example src test
  git commit -m "feat: bootstrap my-learn-pi runtime"
  ```

### Task 2: Implement S01 Agent Loop

**Files:**
- Create: `sessions/zh/s01-agent-loop/main.ts`
- Create: `sessions/zh/s01-agent-loop/README.md`
- Create: `test/s01-agent-loop.test.ts`

**Interfaces:**
- `runAgentLoop(provider: ModelProvider, initialMessages: Message[], options?: LoopOptions): Promise<LoopResult>`
- `LoopOptions` contains `maxTurns`, `onEvent`, `onToolCall`, and optional `signal`.
- `LoopResult` contains `messages`, `turns`, and `stopReason`.

- [ ] **Step 1: Write failing state-machine tests**

  Test a text response ending with `stop`, a tool-call response handled by an `onToolCall` callback, a max-turns stop, and an aborted signal. The assertions must check message order and emitted `StreamEvent` order without importing the later Tool Registry.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- test/s01-agent-loop.test.ts`
  Expected: FAIL because `runAgentLoop` is not defined.

- [ ] **Step 3: Implement the smallest loop**

  Request the provider with the current messages, append assistant output, emit every event, stop on a terminal reason, and return a structured result. Do not add tools, persistence, retries, or UI in this chapter.

- [ ] **Step 4: Write the Chinese lesson**

  Explain why an Agent is a loop around model output rather than a single API request. Include a runnable command, an intentional infinite-loop experiment, and a mapping to Pi agent-core concepts.

- [ ] **Step 5: Run chapter verification**

  Run: `npm test -- test/s01-agent-loop.test.ts && npm run s01 -- --help`
  Expected: PASS and the chapter prints its usage without requiring an API key.

- [ ] **Step 6: Commit S01**

  ```bash
  git add sessions/zh/s01-agent-loop test/s01-agent-loop.test.ts
  git commit -m "feat: teach the agent loop"
  ```

### Task 3: Add The OpenAI-Compatible Streaming Provider

**Files:**
- Modify: `src/llm/provider.ts`
- Create: `src/llm/openai-compatible-provider.ts`
- Create: `src/llm/sse.ts`
- Create: `sessions/zh/s02-openai-compatible/main.ts`
- Create: `sessions/zh/s02-openai-compatible/README.md`
- Create: `test/s02-openai-compatible.test.ts`

**Interfaces:**
- `OpenAICompatibleProvider` implements `ModelProvider`.
- `parseSseLines(input: AsyncIterable<Uint8Array | string>): AsyncIterable<SseRecord>` parses `data:` records and stops on `[DONE]`.
- `OpenAICompatibleProvider.stream(request, signal)` emits normalized text deltas, tool-call deltas, usage, and done events.

- [ ] **Step 1: Write failing SSE and provider tests**

  Use a fake `Response` body containing split SSE records. Test a text delta, a tool-call delta, `[DONE]`, malformed JSON, non-2xx authentication response, and abort propagation.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- test/s02-openai-compatible.test.ts`
  Expected: FAIL because the parser and provider do not exist.

- [ ] **Step 3: Implement the line-safe SSE parser**

  Buffer incomplete UTF-8 chunks, split only on blank-line record boundaries, ignore comments, parse one `data:` payload per record, and throw a typed protocol error for invalid JSON.

- [ ] **Step 4: Implement the native-fetch provider**

  POST to `${baseUrl}/chat/completions`, send `stream: true`, map the normalized messages and tools to OpenAI-compatible JSON, attach the bearer token, and classify 401/403 as authentication errors without retry behavior.

- [ ] **Step 5: Add the chapter example and documentation**

  The example loads `.env`, sends one real request, prints text deltas, and supports any compatible `OPENAI_BASE_URL`. Document OpenAI, DeepSeek, Qwen, and Moonshot as configuration examples without hardcoding provider-specific logic.

- [ ] **Step 6: Run provider verification and commit**

  Run: `npm test -- test/s02-openai-compatible.test.ts && npm run typecheck && npm run s02 -- --help`

  ```bash
  git add src/llm sessions/zh/s02-openai-compatible test/s02-openai-compatible.test.ts
  git commit -m "feat: add openai-compatible streaming provider"
  ```

### Task 4: Add Tool Schemas, Registry, and Dispatch

**Files:**
- Create: `sessions/zh/s03-tool-use/tool-registry.ts`
- Create: `sessions/zh/s03-tool-use/tool-errors.ts`
- Create: `sessions/zh/s03-tool-use/main.ts`
- Create: `sessions/zh/s03-tool-use/README.md`
- Create: `test/s03-tool-use.test.ts`

**Interfaces:**
- `ToolDefinition<Input>` contains `name`, `description`, `parameters`, and `execute(input, context)`.
- `ToolRegistry.register(definition)`, `.schemas()`, and `.execute(name, rawArguments, context)` are the only dispatch API.
- `ToolExecutionContext` contains `workspaceRoot`, `signal`, and `requestId`.

- [ ] **Step 1: Write failing registry tests**

  Test schema export, unknown-tool rejection, invalid JSON rejection, handler execution, handler failure conversion, and duplicate-name rejection.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- test/s03-tool-use.test.ts`
  Expected: FAIL because the registry is absent.

- [ ] **Step 3: Implement registry and typed errors**

  Keep JSON Schema validation explicit and deterministic. Preserve the original tool-call id in every result. Never evaluate model-generated JavaScript as a shortcut for tool execution.

- [ ] **Step 4: Extend the teaching loop**

  Add a calculator and a deterministic weather tool. When the provider emits a tool call, validate and dispatch it, append the tool result, and continue the loop; when it emits text, finish the turn.

- [ ] **Step 5: Document the dispatch table pattern**

  Include the model-to-handler mapping, malformed arguments experiment, and the distinction between tool declaration and tool execution.

- [ ] **Step 6: Run verification and commit**

  Run: `npm test -- test/s03-tool-use.test.ts && npm run typecheck && npm run s03 -- --help`

  ```bash
  git add sessions/zh/s03-tool-use test/s03-tool-use.test.ts
  git commit -m "feat: add tool registry and dispatch"
  ```

### Task 5: Persist Sessions With JSONL

**Files:**
- Create: `sessions/zh/s04-sessions/jsonl-session-store.ts`
- Create: `sessions/zh/s04-sessions/session-types.ts`
- Create: `sessions/zh/s04-sessions/main.ts`
- Create: `sessions/zh/s04-sessions/README.md`
- Create: `test/s04-sessions.test.ts`

**Interfaces:**
- `SessionStore.append(event: SessionEvent): Promise<void>`
- `SessionStore.read(sessionId: string): Promise<SessionEvent[]>`
- `SessionStore.list(): Promise<SessionSummary[]>`
- `SessionStore.recover(sessionId: string): Promise<RecoveredSession>`

- [ ] **Step 1: Write failing persistence tests**

  Test append/replay order, session listing, recovery after a truncated final JSONL line, concurrent append serialization, and missing-session behavior.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- test/s04-sessions.test.ts`
  Expected: FAIL because the store is absent.

- [ ] **Step 3: Implement append-only JSONL storage**

  Write one complete event per line, flush the file handle before resolving, ignore only an incomplete final line during recovery, and preserve all earlier valid events. Keep session files under a caller-provided data root.

- [ ] **Step 4: Connect session history to the agent loop**

  Persist user messages, assistant messages, tool calls, tool results, status events, and errors. Rebuild the model message list from valid events on resume.

- [ ] **Step 5: Write the session lesson**

  Explain append/replay, why event logs survive crashes better than overwriting a JSON document, and how to inspect a session by hand.

- [ ] **Step 6: Run verification and commit**

  Run: `npm test -- test/s04-sessions.test.ts && npm run typecheck && npm run s04 -- --help`

  ```bash
  git add sessions/zh/s04-sessions test/s04-sessions.test.ts
  git commit -m "feat: persist agent sessions as jsonl"
  ```

### Task 6: Add Context Budgeting and Compaction

**Files:**
- Create: `sessions/zh/s05-context-management/token-estimator.ts`
- Create: `sessions/zh/s05-context-management/context-manager.ts`
- Create: `sessions/zh/s05-context-management/main.ts`
- Create: `sessions/zh/s05-context-management/README.md`
- Create: `test/s05-context-management.test.ts`

**Interfaces:**
- `estimateTokens(messages: Message[]): number`
- `ContextManager.prepare(messages, budget): Promise<ContextResult>`
- `ContextResult` contains `messages`, `estimatedTokens`, `compacted`, and `removedMessageIds`.

- [ ] **Step 1: Write failing context tests**

  Test messages within budget remain unchanged, oldest tool exchanges are removed as complete pairs, a summary message is inserted when configured, and an impossible system prompt produces a typed context error.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- test/s05-context-management.test.ts`
  Expected: FAIL because the context manager is absent.

- [ ] **Step 3: Implement a documented estimator**

  Use a conservative character-based estimate and expose it as an estimate, not exact tokenizer output. Keep the algorithm deterministic so tests can set a small budget.

- [ ] **Step 4: Implement pair-preserving compaction**

  Preserve system instructions and the newest user turn, remove oldest complete assistant/tool exchanges first, and optionally ask a provider-independent summarizer callback for a compact system note.

- [ ] **Step 5: Integrate context preparation into S05**

  Show a too-large history, print what was compacted, and demonstrate that tool calls are not left without matching tool results.

- [ ] **Step 6: Run verification and commit**

  Run: `npm test -- test/s05-context-management.test.ts && npm run typecheck && npm run s05 -- --help`

  ```bash
  git add sessions/zh/s05-context-management test/s05-context-management.test.ts
  git commit -m "feat: manage context budgets and compaction"
  ```

### Task 7: Implement Safe Coding Tools

**Files:**
- Create: `sessions/zh/s06-coding-tools/workspace-guard.ts`
- Create: `sessions/zh/s06-coding-tools/ignore-rules.ts`
- Create: `sessions/zh/s06-coding-tools/read-file.ts`
- Create: `sessions/zh/s06-coding-tools/write-file.ts`
- Create: `sessions/zh/s06-coding-tools/list-files.ts`
- Create: `sessions/zh/s06-coding-tools/search-files.ts`
- Create: `sessions/zh/s06-coding-tools/run-command.ts`
- Create: `sessions/zh/s06-coding-tools/main.ts`
- Create: `sessions/zh/s06-coding-tools/README.md`
- Create: `test/s06-coding-tools.test.ts`

**Interfaces:**
- `WorkspaceGuard.resolve(relativePath: string): Promise<string>` rejects paths outside the root and disallowed symlinks.
- `WorkspaceGuard.assertReadable(path)`, `.assertWritable(path)`, and `.assertCommandCwd(path)` enforce operation-specific rules.
- Every tool implements `ToolDefinition` and receives `ToolExecutionContext`.
- `runCommand(input, context): Promise<CommandResult>` returns `stdout`, `stderr`, `exitCode`, `timedOut`, and `durationMs`.

- [ ] **Step 1: Write failing security and tool tests**

  Test `../` traversal, absolute paths, symlink escape, `.env` and key-file rejection, ignored directories, bounded file reads, patch-safe writes, command timeout, captured stderr, and cancellation.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- test/s06-coding-tools.test.ts`
  Expected: FAIL because the workspace and tools are absent.

- [ ] **Step 3: Implement path normalization and ignore rules**

  Resolve against a real workspace root, compare real paths, reject escapes after symlink resolution, and make the denylist explicit for credentials and environment files. Never use string-prefix checks as the only path guard.

- [ ] **Step 4: Implement read, list, search, and write tools**

  Bound byte counts and result counts, ignore `.git` and `node_modules` by default, preserve UTF-8 text, and write through a temporary file plus rename for atomic replacement.

- [ ] **Step 5: Implement the command tool**

  Spawn without a shell by default, set the guarded cwd, enforce a timeout, propagate `AbortSignal`, cap output, and return non-zero exits as structured results rather than throwing away diagnostics.

- [ ] **Step 6: Write the coding-tools lesson**

  Demonstrate safe reads, a permitted edit, a rejected traversal, and a timed-out command. State clearly that these checks are a teaching boundary, not a container sandbox.

- [ ] **Step 7: Run verification and commit**

  Run: `npm test -- test/s06-coding-tools.test.ts && npm run typecheck && npm run s06 -- --help`

  ```bash
  git add sessions/zh/s06-coding-tools test/s06-coding-tools.test.ts
  git commit -m "feat: add guarded coding tools"
  ```

### Task 8: Add Extension Lifecycle Hooks

**Files:**
- Create: `sessions/zh/s07-extensions/extension.ts`
- Create: `sessions/zh/s07-extensions/extension-host.ts`
- Create: `sessions/zh/s07-extensions/main.ts`
- Create: `sessions/zh/s07-extensions/README.md`
- Create: `test/s07-extensions.test.ts`

**Interfaces:**
- `Extension` exposes optional `onSessionStart`, `onBeforeModel`, `onAfterModel`, `onBeforeTool`, `onAfterTool`, and `onSessionEnd` hooks.
- `ExtensionHost.register(extension)`, `.emit(event)`, and `.close()` preserve registration order and isolate extension failures.

- [ ] **Step 1: Write failing lifecycle tests**

  Test hook order, event payloads, multiple extensions, extension failure isolation, and close behavior.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- test/s07-extensions.test.ts`
  Expected: FAIL because the host is absent.

- [ ] **Step 3: Implement the host and hook payloads**

  Use typed events derived from `StreamEvent`, await hooks in registration order, catch and emit extension errors without hiding primary Agent errors, and prevent registration after close.

- [ ] **Step 4: Connect logging and command extensions in the lesson**

  Build a structured logger extension and an extension that adds a local command before the loop starts. Keep the core Agent unaware of extension implementation details.

- [ ] **Step 5: Run verification and commit**

  Run: `npm test -- test/s07-extensions.test.ts && npm run typecheck && npm run s07 -- --help`

  ```bash
  git add sessions/zh/s07-extensions test/s07-extensions.test.ts
  git commit -m "feat: add agent extension lifecycle"
  ```

### Task 9: Build The Minimal Teaching TUI

**Files:**
- Create: `sessions/zh/s08-minimal-tui/minimal-terminal.ts`
- Create: `sessions/zh/s08-minimal-tui/main.ts`
- Create: `sessions/zh/s08-minimal-tui/README.md`
- Create: `test/s08-minimal-tui.test.ts`

**Interfaces:**
- `MinimalTerminal.render(event: StreamEvent): void`
- `MinimalTerminal.readLine(): Promise<string | null>`
- `MinimalTerminal.close(): void`

- [ ] **Step 1: Write failing renderer tests**

  Feed text deltas, tool status, tool result, error, and done events into a fake output stream and assert the emitted text and reset behavior.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- test/s08-minimal-tui.test.ts`
  Expected: FAIL because the terminal adapter is absent.

- [ ] **Step 3: Implement the smallest event-driven terminal**

  Use standard input line reads and a single output writer. Render text incrementally, render tool status as plain text, clear only the current line when needed, and stop on `done` or `error`.

- [ ] **Step 4: Write the conceptual lesson**

  Explain event-driven rendering, backpressure, cancellation, terminal escape sequences, and why a full TUI requires more than this teaching implementation. Do not introduce Pi TUI in this chapter.

- [ ] **Step 5: Run verification and commit**

  Run: `npm test -- test/s08-minimal-tui.test.ts && npm run typecheck && npm run s08 -- --help`

  ```bash
  git add sessions/zh/s08-minimal-tui test/s08-minimal-tui.test.ts
  git commit -m "feat: teach minimal agent terminal UI"
  ```

### Task 10: Integrate Pi TUI For Agent Events

**Files:**
- Modify: `package.json`
- Create: `sessions/zh/s09-pi-tui-events/pi-tui-adapter.ts`
- Create: `sessions/zh/s09-pi-tui-events/main.ts`
- Create: `sessions/zh/s09-pi-tui-events/README.md`
- Create: `test/s09-pi-tui-events.test.ts`
- Create: `references/pi-source-map.md`

**Interfaces:**
- `PiTuiAdapter.mount(options): Promise<PiTuiHandle>`.
- `PiTuiHandle.consume(event: StreamEvent): void`, `.prompt(): Promise<string | null>`, and `.close(): void`.
- Keep all package-specific imports and lifecycle calls inside `sessions/zh/s09-pi-tui-events/pi-tui-adapter.ts`.

- [ ] **Step 1: Pin and inspect the official package**

  Add the exact `@earendil-works/pi-tui` version to `package.json`, install dependencies, and inspect its exported entry points. Write a small compile-only probe before implementing the adapter so package API assumptions are caught immediately.

- [ ] **Step 2: Write failing adapter tests**

  Mock the package boundary, feed every primary `StreamEvent` variant, and assert that the adapter sends text, tool status, errors, and completion to the expected TUI surface. Test Ctrl-C/abort propagation and close idempotence.

- [ ] **Step 3: Implement the thin adapter**

  Map repository events to the official package's component/update primitives. Do not add a second Agent state machine or duplicate terminal rendering logic.

- [ ] **Step 4: Write the comparison lesson**

  Compare S08's minimal renderer with Pi TUI's mature component and refresh infrastructure. Include a source map to Pi's `packages/tui` entry points and explain the adapter boundary.

- [ ] **Step 5: Run verification and commit**

  Run: `npm test -- test/s09-pi-tui-events.test.ts && npm run typecheck && npm run s09 -- --help`

  ```bash
  git add package.json package-lock.json sessions/zh/s09-pi-tui-events test/s09-pi-tui-events.test.ts references/pi-source-map.md
  git commit -m "feat: adapt agent events to pi tui"
  ```

### Task 11: Implement Resilience Policies

**Files:**
- Create: `sessions/zh/s10-resilience/errors.ts`
- Create: `sessions/zh/s10-resilience/retry.ts`
- Create: `sessions/zh/s10-resilience/timeout.ts`
- Create: `sessions/zh/s10-resilience/budget.ts`
- Create: `sessions/zh/s10-resilience/policy.ts`
- Create: `sessions/zh/s10-resilience/serial-lane.ts`
- Create: `sessions/zh/s10-resilience/main.ts`
- Create: `sessions/zh/s10-resilience/README.md`
- Create: `test/s10-resilience.test.ts`

**Interfaces:**
- `classifyError(error: unknown): AgentError` returns `configuration`, `authentication`, `rate-limit`, `transient-network`, `protocol`, `tool`, `permission`, `context`, `cancelled`, or `unknown`.
- `retry<T>(operation, policy, signal): Promise<T>` retries only configured transient classes.
- `withTimeout<T>(operation, timeoutMs, signal): Promise<T>` combines timeout and caller cancellation.
- `Budget.consume(kind, amount): void` and `.assertAvailable(kind): void` enforce turn, request, tool, command, token, and output limits.
- `ResiliencePolicy` composes error classification, retry, timeout, budget, and lane settings for an Agent run.
- `SerialLane.run<T>(task): Promise<T>` serializes side-effecting tasks in FIFO order.

- [ ] **Step 1: Write failing resilience tests**

  Test no retry for auth errors, bounded exponential backoff for rate limits, immediate cancellation, timeout classification, budget exhaustion, FIFO lane order, and lane release after failure.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- test/s10-resilience.test.ts`
  Expected: FAIL because resilience modules are absent.

- [ ] **Step 3: Implement typed error classification**

  Preserve cause and metadata, classify HTTP status and abort errors explicitly, and make unknown errors terminal by default.

- [ ] **Step 4: Implement retry and timeout wrappers**

  Use injected sleep and clock functions for deterministic tests, cap delay and attempts, stop when the caller signal aborts, and emit retry metadata through `StreamEvent`.

- [ ] **Step 5: Implement budgets and named serial lanes**

  Reject before an operation exceeds a limit. Ensure a failed task releases the lane and that read-only operations can use a separate lane from modifications.

- [ ] **Step 6: Write the reliability lesson**

  Show the three-layer boundary: provider retry, context recovery, and tool-loop termination. Include failure injection examples and explain why retries are not universally safe.

- [ ] **Step 7: Run verification and commit**

  Run: `npm test -- test/s10-resilience.test.ts && npm run typecheck && npm run s10 -- --help`

  ```bash
  git add sessions/zh/s10-resilience test/s10-resilience.test.ts
  git commit -m "feat: add agent resilience policies"
  ```

### Task 12: Compose The Production-Oriented Coding Agent Core

**Files:**
- Create: `projects/my-pi/src/agent/task-loop.ts`
- Create: `projects/my-pi/src/agent/coding-agent.ts`
- Create: `projects/my-pi/src/agent/planner.ts`
- Create: `projects/my-pi/src/agent/result-summary.ts`
- Create: `projects/my-pi/src/session/session-manager.ts`
- Create: `projects/my-pi/src/resilience/*.ts`
- Create: `projects/my-pi/src/config/config.ts`
- Create: `projects/my-pi/src/app.ts`
- Create: `sessions/zh/s11-production-coding-agent/main.ts`
- Create: `sessions/zh/s11-production-coding-agent/README.md`
- Create: `projects/my-pi/test/coding-agent.test.ts`

**Interfaces:**
- `CodingAgent.run(task: string, options: RunOptions): AsyncIterable<StreamEvent>`.
- `TaskLoop.run(messages, context): AsyncIterable<StreamEvent>`.
- `Planner.buildInitialContext(task, workspace): Promise<Message[]>`.
- `SessionManager.startOrResume(id?: string): Promise<SessionHandle>`.
- `resolveConfig(argv, env, projectConfig): AppConfig` uses command line, environment, project file, then defaults.

- [ ] **Step 1: Write failing end-to-end fake-provider tests**

  Use a temporary workspace and scripted provider responses to verify: inspect files, call a tool, receive a tool result, modify a fixture, run a test command, and emit a final summary. Assert that every event is persisted.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- projects/my-pi/test/coding-agent.test.ts`
  Expected: FAIL because the application core is absent.

- [ ] **Step 3: Implement configuration and session composition**

  Resolve workspace root, model settings, approval mode, run mode, budgets, session root, and output mode. Construct one shared session, provider, registry, extension host, resilience policy, and event sink per run.

- [ ] **Step 4: Implement planner and bounded task loop**

  Build an initial prompt from task, project metadata, Git status, and allowed tools. Loop only while the budget allows, persist every event before publishing it, dispatch tool calls through the registry, and finish with a structured summary.

- [ ] **Step 5: Add test feedback continuation**

  Treat non-zero test commands as structured tool results. Return the diagnostics to the model for another bounded attempt; stop after the configured repair budget and summarize remaining failures.

- [ ] **Step 6: Run core verification**

  Run: `npm test -- projects/my-pi/test/coding-agent.test.ts && npm run typecheck`
  Expected: PASS with no API key and no network access.

- [ ] **Step 7: Commit the agent core**

  ```bash
  git add projects/my-pi/src/agent projects/my-pi/src/session projects/my-pi/src/config projects/my-pi/src/app.ts sessions/zh/s11-production-coding-agent test projects/my-pi/test/coding-agent.test.ts
  git commit -m "feat: compose production-oriented coding agent core"
  ```

### Task 13: Add Final-Agent Tools, Security, Approvals, and Pi TUI

**Files:**
- Create: `projects/my-pi/src/tools/read-file.ts`
- Create: `projects/my-pi/src/tools/write-file.ts`
- Create: `projects/my-pi/src/tools/apply-patch.ts`
- Create: `projects/my-pi/src/tools/list-files.ts`
- Create: `projects/my-pi/src/tools/search-files.ts`
- Create: `projects/my-pi/src/tools/run-command.ts`
- Create: `projects/my-pi/src/tools/git-tools.ts`
- Create: `projects/my-pi/src/workspace/workspace-guard.ts`
- Create: `projects/my-pi/src/workspace/ignore-rules.ts`
- Create: `projects/my-pi/src/workspace/snapshots.ts`
- Create: `projects/my-pi/src/approvals/approval-policy.ts`
- Create: `projects/my-pi/src/approvals/terminal-prompter.ts`
- Create: `projects/my-pi/src/tui/pi-tui-adapter.ts`
- Create: `projects/my-pi/test/security.test.ts`
- Create: `projects/my-pi/test/approval.test.ts`
- Create: `projects/my-pi/test/tui-adapter.test.ts`

**Interfaces:**
- `ApprovalPolicy.canAutoApprove(operation, mode): boolean`.
- `TerminalPrompter.confirm(operation): Promise<boolean>`.
- `SnapshotStore.capture(paths): Promise<SnapshotId>` and `.diff(snapshot): Promise<Diff>`.
- `PiTuiHandle.consume(event): void`, `.prompt(): Promise<string | null>`, `.close(): void`.

- [ ] **Step 1: Write failing final-tool security tests**

  Test safe reads, atomic writes, structured patches, search limits, command confirmation, denied sensitive files, path traversal, symlink escape, dangerous-command rejection, and Git tools that never mutate history.

- [ ] **Step 2: Run the focused tests and verify they fail**

  Run: `npm test -- projects/my-pi/test/security.test.ts projects/my-pi/test/approval.test.ts`
  Expected: FAIL because final-agent boundaries are absent.

- [ ] **Step 3: Implement final-agent tools as thin wrappers**

  Reuse shared protocol contracts and the final-agent resilience policies from `projects/my-pi/src/resilience`, but keep application-specific descriptions and limits in this directory. Return bounded structured results with tool-call ids and audit metadata.

- [ ] **Step 4: Implement approval modes**

  Support `safe`, `auto-edit`, and `full-auto`; support `explain`, `edit`, and `implement` run modes. `full-auto` still rejects workspace escapes and dangerous commands. Non-interactive mode must fail closed when confirmation is required.

- [ ] **Step 5: Implement snapshots and Git awareness**

  Capture the initial working-tree state for display, expose read-only `status`, `diff`, and `log`, and never auto-commit, push, reset, or discard pre-existing changes.

- [ ] **Step 6: Connect the official Pi TUI**

  Reuse the S09 adapter boundary, add approval prompts, tool progress, diff summaries, cancellation, and final result rendering. Keep official-package imports in one adapter file.

- [ ] **Step 7: Run final security and adapter tests**

  Run: `npm test -- projects/my-pi/test/security.test.ts projects/my-pi/test/approval.test.ts projects/my-pi/test/tui-adapter.test.ts`
  Expected: PASS without API key, network, or mutation of the repository under test.

- [ ] **Step 8: Commit final-agent boundaries**

  ```bash
  git add projects/my-pi/src/tools projects/my-pi/src/workspace projects/my-pi/src/approvals projects/my-pi/src/tui projects/my-pi/test
  git commit -m "feat: add coding agent safety and pi tui integration"
  ```

### Task 14: Add CLI, Buggy Fixture, and S11 Hands-On Workflow

**Files:**
- Create: `projects/my-pi/src/cli.ts`
- Create: `projects/my-pi/test/cli.test.ts`
- Create: `examples/buggy-ts-project/package.json`
- Create: `examples/buggy-ts-project/tsconfig.json`
- Create: `examples/buggy-ts-project/src/slugify.ts`
- Create: `examples/buggy-ts-project/test/slugify.test.ts`
- Modify: `sessions/zh/s11-production-coding-agent/README.md`

**Interfaces:**
- CLI commands: `my-pi [task]`, `my-pi --resume <session>`, `my-pi --mode explain|edit|implement`, `my-pi --approval safe|auto-edit|full-auto`, and `my-pi --json`.
- Exit code `0` means completed task, `1` means task failure, `2` means invalid configuration or arguments, and `130` means user cancellation.

- [ ] **Step 1: Write failing CLI tests**

  Test argument parsing, default workspace, mode validation, resume forwarding, JSON output selection, no-confirmation failure in non-interactive safe mode, and exit-code mapping.

- [ ] **Step 2: Run the focused test and verify it fails**

  Run: `npm test -- projects/my-pi/test/cli.test.ts`
  Expected: FAIL because `cli.ts` is absent.

- [ ] **Step 3: Implement CLI composition**

  Parse arguments without hiding configuration errors, create the application, route events to Pi TUI or JSON output, connect Ctrl-C to `AbortController`, and close all resources in a `finally` block.

- [ ] **Step 4: Add the deterministic buggy fixture**

  Include one intentionally wrong `slugify` behavior and a failing test. Keep the fixture small enough for a reader to understand before asking the Agent to fix it.

- [ ] **Step 5: Write the full S11 walkthrough**

  Document discovery, plan, approval, edit, test, repair, diff review, resume, and all three run modes. Include commands for a real API and for fake-provider integration tests.

- [ ] **Step 6: Run the end-to-end fixture test**

  Run: `npm test -- projects/my-pi/test/cli.test.ts projects/my-pi/test/coding-agent.test.ts`
  Expected: PASS; the fixture is modified only inside a temporary copy and the final diff is reported.

- [ ] **Step 7: Commit the CLI and walkthrough**

  ```bash
  git add projects/my-pi/src/cli.ts projects/my-pi/test/cli.test.ts examples/buggy-ts-project sessions/zh/s11-production-coding-agent/README.md
  git commit -m "feat: add coding agent cli walkthrough"
  ```

### Task 15: Complete Documentation, References, License, and CI

**Files:**
- Create: `README.md`
- Create: `README.zh.md`
- Create: `references/openclaw-concept-map.md`
- Create: `references/glossary.md`
- Create: `LICENSE`
- Create: `.github/workflows/ci.yml`
- Modify: all `sessions/zh/s*/README.md` files as needed for command consistency

**Interfaces:**
- README quick start must work from a clean checkout with `npm ci` and no API key for tests.
- CI must run `npm run check`, `npm test`, and `npm run smoke` without secrets.

- [ ] **Step 1: Write documentation smoke checks**

  Add a script that verifies every expected chapter directory has `main.ts` and `README.md`, every README command names an existing npm script, and no tracked file contains common secret-variable values.

- [ ] **Step 2: Implement the English and Chinese READMEs**

  Include project purpose, architecture diagram, 11-step learning path, prerequisites, OpenAI-compatible configuration, chapter commands, S11 walkthrough, safety disclaimer, upstream links, and contribution guidance.

- [ ] **Step 3: Add source and concept references**

  Map each chapter to Pi packages such as `pi-ai`, `pi-agent-core`, `pi-coding-agent`, and `pi-tui`; map claw0's progressive-section ideas without copying its code; define terms including Agent Loop, tool call, session, context compaction, extension, TUI, resilience, and workspace guard.

- [ ] **Step 4: Add MIT license and repository hygiene**

  State that this is an independent learning implementation, not official Pi code. Verify `.gitignore` covers `.env`, session data, `node_modules`, coverage, and output directories.

- [ ] **Step 5: Add CI workflow**

  Use Node.js 22, `npm ci`, then `npm run check`, `npm test`, `npm run smoke`, and the documentation smoke script. Do not require model credentials.

- [ ] **Step 6: Run documentation and CI-equivalent verification**

  Run: `npm run check && npm test && npm run smoke`
  Expected: PASS with an empty model environment.

- [ ] **Step 7: Commit documentation and automation**

  ```bash
  git add README.md README.zh.md references LICENSE .github sessions
  git commit -m "docs: complete learning guide and ci"
  ```

### Task 16: Full Local Verification and Release Audit

**Files:**
- Modify: files only when verification finds a real defect.
- Test: generated output from all configured checks.

- [ ] **Step 1: Inspect repository state before verification**

  Run: `git status --short --branch`, `git diff --check`, and `git log --oneline -10`.
  Expected: only intended committed files are present and no whitespace errors are reported.

- [ ] **Step 2: Run all static and deterministic checks**

  Run: `npm run check && npm test && npm run smoke`
  Expected: typecheck, lint, formatting, all unit tests, chapter checks, and S11 fake-provider integration tests pass without network access.

- [ ] **Step 3: Run a real-provider smoke test manually**

  With a user-provided OpenAI-compatible environment, run `npm run s02`, `npm run s09`, and `npm run s11` against a disposable fixture. Record the provider/model and whether streaming, tool calls, TUI events, edits, and test repair work; never write credentials into files or logs.

- [ ] **Step 4: Audit tracked files for secrets and artifacts**

  Run: `git ls-files | rg '(^|/)(\.env|node_modules|coverage|dist|sessions-data)(/|$)|\.pem$|\.key$'`
  Expected: no secret or generated artifact paths are tracked.

- [ ] **Step 5: Review the final diff and commit any fixes**

  Run: `git diff HEAD~1..HEAD --stat` and inspect every uncommitted change. If a real verification defect was fixed, run the relevant focused test again and commit it separately with a specific message.

### Task 17: Create The Public GitHub Repository And Push

**Files:**
- No source files; operate on Git metadata and the remote repository.

- [ ] **Step 1: Confirm clean local state and current branch**

  Run: `git status --short --branch`
  Expected: clean `main` branch.

- [ ] **Step 2: Check GitHub CLI authentication**

  Run: `gh auth status`
  Expected: an authenticated account with permission to create repositories under `guangpingheng`. If not authenticated, stop and report the authorization requirement instead of claiming success.

- [ ] **Step 3: Create the Public repository**

  Run: `gh repo create guangpingheng/my-learn-pi --public --source=. --remote=origin --description "从零学习 Pi coding agent 的 TypeScript 教程"`
  Expected: the remote `origin` points to `https://github.com/guangpingheng/my-learn-pi.git` and the repository is Public.

- [ ] **Step 4: Push the committed main branch**

  Run: `git push -u origin main`
  Expected: `main` is published and tracks `origin/main`.

- [ ] **Step 5: Verify the remote repository**

  Run: `gh repo view guangpingheng/my-learn-pi --json nameWithOwner,isPrivate,url,defaultBranchRef`
  Expected: `isPrivate` is `false`, the owner/name is correct, and the default branch is `main`.

- [ ] **Step 6: Report the final URL and verification result**

  Return the repository URL, the final commit hash, the commands that passed, and any manual real-provider or GitHub authorization limitation.

## Plan Self-Review

- Spec coverage: Tasks 1-2 cover the foundation and Agent Loop; Tasks 3-7 cover model, tools, sessions, context, and coding tools; Task 8 covers extensions; Tasks 9-10 cover the separate minimal and official TUI chapters; Task 11 covers independent Resilience; Tasks 12-14 cover the production-oriented S11 agent, tools, approvals, CLI, fixture, and end-to-end workflow; Tasks 15-17 cover references, quality, audit, and Public GitHub delivery.
- Placeholder scan: no step depends on an unnamed future decision; every task names files, interfaces, a test command, and an expected result.
- Type consistency: `Message`, `StreamEvent`, `ModelProvider`, `ToolDefinition`, `ToolExecutionContext`, `SessionStore`, `Extension`, `WorkspaceGuard`, `ApprovalPolicy`, and `ResiliencePolicy` are introduced before final-agent consumers. The Pi TUI package boundary is isolated behind `PiTuiAdapter`.
- Scope boundary: the final agent is local and production-oriented, not a multi-user service, container sandbox, IDE protocol, or autonomous publishing system.
