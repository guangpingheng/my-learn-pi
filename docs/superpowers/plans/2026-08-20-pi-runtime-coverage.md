# Pi Runtime Coverage Enhancement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add S12-S14 and enhance S11 so my-learn-pi teaches and exercises Pi-compatible sessions, context resources, Skills, Trust, Extensions, providers, transports, parallel tools, and external MCP/container adapters.

**Architecture:** Preserve S01-S11 as historical, independently runnable lessons. Build a new `src/pi-runtime/` around versioned protocol, tree sessions, resource loading, provider/auth registries, transport adapters, and parallel tool execution; `projects/my-pi` consumes only these public interfaces. S12-S14 each expose one coherent subsystem with deterministic tests, while S11 becomes the end-to-end consumer.

**Tech Stack:** TypeScript, Node.js 22.19+, npm, Vitest, native Node APIs, `@earendil-works/pi-tui@0.84.2`, OpenAI-compatible HTTP, fake non-OpenAI provider, JSONL RPC, local fake MCP server, and Docker adapter contract tests.

## Global Constraints

- 保留已有 S01-S11，新增 S12-S14，不强制迁移旧章节
- 语言：TypeScript
- 运行时：Node.js `>=22.19.0`
- 包管理器：npm
- 文档：中文为主，代码和 API 名称使用英文
- 测试默认不需要 API Key 或网络
- 不复制 Pi 源码；实现原创教学 Runtime，并在 references 中标注对应源码
- Pi-compatible JSONL 使用显式版本和迁移器，不静默丢弃有效 entry
- 未信任项目不得加载项目级 settings、skills、extensions、packages
- MCP、sub-agent、plan mode、todo、permission popup 不进入核心 Agent Loop
- 应用层 guard 和 approval 不宣称替代 OS/container sandbox
- 不提交 API Key、session 私密数据、依赖缓存、构建产物或测试凭据
- 直接依赖固定版本，`@earendil-works/pi-tui` 固定为 `0.84.2`
- 真实 provider、真实 interactive TUI、Docker/OpenShell 只作为手工 smoke test

## File Map

**Runtime foundation**

- Create: `src/pi-runtime/protocol/messages.ts` - Pi-compatible message content blocks and AgentMessage union.
- Create: `src/pi-runtime/protocol/entries.ts` - versioned session header and entry union.
- Create: `src/pi-runtime/protocol/events.ts` - lossless runtime, UI, JSON, and RPC events.
- Create: `src/pi-runtime/session/jsonl-codec.ts` - strict LF JSONL codec.
- Create: `src/pi-runtime/session/migrations.ts` - v1/v2/v3 migrations.
- Create: `src/pi-runtime/session/session-tree.ts` - parent/child/leaf operations.
- Create: `src/pi-runtime/session/session-manager.ts` - persistence and public session API.
- Create: `src/pi-runtime/session/context-builder.ts` - active branch and compaction-aware context.
- Create: `src/pi-runtime/context/context-files.ts` - AGENTS/CLAUDE/SYSTEM loading.
- Create: `src/pi-runtime/context/compaction.ts` - persisted checkpoints and retained tail.
- Create: `src/pi-runtime/context/branch-summary.ts` - abandoned branch summaries.

**Resources and extensions**

- Create: `src/pi-runtime/resources/trust.ts` - trust store and decisions.
- Create: `src/pi-runtime/resources/skills.ts` - Agent Skills discovery and expansion.
- Create: `src/pi-runtime/resources/prompts.ts` - prompt-template discovery and expansion.
- Create: `src/pi-runtime/resources/settings.ts` - global/project/CLI settings merge.
- Create: `src/pi-runtime/resources/themes.ts` - theme and keybinding resources.
- Create: `src/pi-runtime/resources/packages.ts` - Pi manifest validation and local package source.
- Create: `src/pi-runtime/resources/resource-loader.ts` - discovery, priority, reload, cleanup.
- Create: `src/pi-runtime/resources/extension-api.ts` - full extension contracts.
- Create: `src/pi-runtime/resources/extension-host.ts` - hook dispatch and registration.

**Integration runtime**

- Create: `src/pi-runtime/providers/provider-registry.ts` - provider adapters and metadata.
- Create: `src/pi-runtime/providers/model-registry.ts` - model capabilities and scoped models.
- Create: `src/pi-runtime/providers/auth-store.ts` - env/auth profile/OAuth boundary.
- Create: `src/pi-runtime/providers/usage.ts` - token, cost, context, and telemetry redaction.
- Create: `src/pi-runtime/transport/json-events.ts` - replayable JSON output.
- Create: `src/pi-runtime/transport/rpc-server.ts` - strict LF JSONL RPC.
- Create: `src/pi-runtime/transport/sdk.ts` - embeddable session runtime.
- Create: `src/pi-runtime/tools/parallel-batch.ts` - source-order parallel executor.
- Create: `src/pi-runtime/tools/execution-lanes.ts` - read/write lane coordination.
- Create: `src/pi-runtime/tools/executor.ts` - tool lifecycle and cancellation.
- Create: `src/pi-runtime/integrations/fake-mcp.ts` - local MCP adapter fixture.
- Create: `src/pi-runtime/integrations/container.ts` - Docker/OpenShell adapter contract.

**Lessons and application integration**

- Create: `sessions/zh/s12-runtime-compatibility/main.ts`, `README.md`.
- Create: `sessions/zh/s13-resource-extension-platform/main.ts`, `README.md`.
- Create: `sessions/zh/s14-integration-runtime/main.ts`, `README.md`.
- Modify: `projects/my-pi/src/app.ts` - compose the new runtime interfaces.
- Modify: `projects/my-pi/src/agent/planner.ts` - consume context files and Skills.
- Modify: `projects/my-pi/src/session/session-manager.ts` - use tree-compatible session API.
- Modify: `projects/my-pi/src/cli.ts` - resources, trust, transports, and session controls.
- Modify: `sessions/zh/s11-production-coding-agent/main.ts`, `README.md` - final cross-runtime exercise.
- Create: `test/s12-runtime-compatibility.test.ts`.
- Create: `test/s13-resource-extension.test.ts`.
- Create: `test/s14-integration-runtime.test.ts`.
- Create: `projects/my-pi/test/runtime-integration.test.ts`.
- Modify: `scripts/docs-smoke.ts` - execute and validate S12-S14 defaults.
- Modify: `README.md`, `README.zh.md` - Pi capability coverage matrix and corrected claims.
- Modify: `references/pi-source-map.md`, `references/glossary.md` - new source and terminology map.

---

### Task 1: Establish Versioned Runtime Protocols

**Files:**
- Create: `src/pi-runtime/protocol/messages.ts`
- Create: `src/pi-runtime/protocol/entries.ts`
- Create: `src/pi-runtime/protocol/events.ts`
- Create: `src/pi-runtime/testing/fixtures.ts`
- Test: `test/s12-runtime-protocol.test.ts`

**Interfaces:**
- `AgentMessage` supports user, assistant, toolResult, bashExecution, custom, branchSummary, and compactionSummary.
- `SessionEntry` supports session, message, compaction, branch_summary, model_change, thinking_level_change, custom, custom_message, and label.
- `StreamEvent` and `ApplicationEvent` are distinct but serializable; JSON/RPC adapters consume both.
- `createSessionHeader(cwd, options): SessionHeader` creates version 3 headers.

- [ ] **Step 1: Write failing protocol tests**

  Test all content blocks, every session entry discriminator, parent/id fields, version 3 custom entries, event serialization, and rejection of missing required fields.

- [ ] **Step 2: Run the focused tests**

  Run: `npm test -- test/s12-runtime-protocol.test.ts`
  Expected: FAIL because `src/pi-runtime` does not exist.

- [ ] **Step 3: Implement discriminated protocol types and runtime guards**

  Keep JSON-safe values explicit. Reject inherited objects and unsupported roles/types rather than coercing them into generic records.

- [ ] **Step 4: Add deterministic fixtures**

  Create v1 linear, v2 tree, v3 custom, compaction-retained-tail, and malformed-entry fixtures under the test fixture module.

- [ ] **Step 5: Run checks and commit**

  Run: `npm test -- test/s12-runtime-protocol.test.ts && npm run typecheck && npm run lint`

  ```bash
  git add src/pi-runtime/protocol src/pi-runtime/testing/fixtures.ts test/s12-runtime-protocol.test.ts
  git commit -m "feat: add pi runtime protocols"
  ```

### Task 2: Implement Pi JSONL Codec and Migrations

**Files:**
- Create: `src/pi-runtime/session/jsonl-codec.ts`
- Create: `src/pi-runtime/session/migrations.ts`
- Test: `test/s12-session-codec.test.ts`

**Interfaces:**
- `encodeEntry(entry: SessionEntry): string`
- `decodeLine(line: string): SessionEntry`
- `readSession(input: AsyncIterable<string>): Promise<SessionDocument>`
- `migrateSession(document): MigrationResult`
- `MigrationResult` contains `document`, `migratedFrom`, `diagnostics`, and `invalidTail`

- [ ] **Step 1: Write failing codec tests**

  Test strict LF framing, session header validation, v1-to-v2 parent links, v2-to-v3 custom role migration, unknown entries, malformed middle lines, incomplete final lines, and preservation of valid prefix.

- [ ] **Step 2: Run the focused tests and verify failure**

  Run: `npm test -- test/s12-session-codec.test.ts`
  Expected: FAIL because codec and migration modules are absent.

- [ ] **Step 3: Implement codec and migration**

  Parse only LF-delimited JSON records, reject Unicode separator framing, write canonical JSON, and keep migration diagnostics separate from valid entries.

- [ ] **Step 4: Add a manual session inspector lesson helper**

  Expose a formatter used by S12 to print entry tree, version, migration notes, and active leaf without exposing secrets.

- [ ] **Step 5: Run checks and commit**

  Run: `npm test -- test/s12-session-codec.test.ts && npm run check`

  ```bash
  git add src/pi-runtime/session/jsonl-codec.ts src/pi-runtime/session/migrations.ts test/s12-session-codec.test.ts
  git commit -m "feat: add pi session codec and migrations"
  ```

### Task 3: Implement Tree Session Manager and Context Builder

**Files:**
- Create: `src/pi-runtime/session/session-tree.ts`
- Create: `src/pi-runtime/session/session-manager.ts`
- Create: `src/pi-runtime/session/context-builder.ts`
- Create: `src/pi-runtime/context/compaction.ts`
- Create: `src/pi-runtime/context/branch-summary.ts`
- Test: `test/s12-session-tree.test.ts`
- Test: `test/s12-context-builder.test.ts`

**Interfaces:**
- `SessionManager.create/open/continueRecent/inMemory/list/listAll`
- `appendMessage`, `appendCompaction`, `appendCustomEntry`, `appendCustomMessageEntry`, `appendLabelChange`
- `getLeafId`, `getBranch`, `getChildren`, `getTree`, `branch`, `fork`, `clone`
- `buildContextEntries(): ContextEntry[]`
- `buildSessionContext(): { messages: AgentMessage[]; model?: ModelSelection; thinkingLevel?: ThinkingLevel }`
- `CompactionManager.compact(preparation, options): Promise<CompactionEntry>`

- [ ] **Step 1: Write failing tree and recovery tests**

  Test root/child parent links, active leaf, `/tree` branching, fork, clone, labels, list/resume, session names, compaction retained tail, custom-entry exclusion, and branch summary inclusion.

- [ ] **Step 2: Run focused tests and verify failure**

  Run: `npm test -- test/s12-session-tree.test.ts test/s12-context-builder.test.ts`
  Expected: FAIL because tree manager and context builder are absent.

- [ ] **Step 3: Implement append-only tree storage**

  Serialize writes per session path, flush before publish, recover the last valid prefix, and make branch operations append entries instead of rewriting history.

- [ ] **Step 4: Implement context construction and compaction checkpoints**

  Preserve tool pairs, insert compaction summaries with `firstKeptEntryId` and `retainedTail`, and ensure resumed contexts are deterministic.

- [ ] **Step 5: Run checks and commit**

  Run: `npm test -- test/s12-session-tree.test.ts test/s12-context-builder.test.ts && npm run check`

  ```bash
  git add src/pi-runtime/session src/pi-runtime/context test/s12-session-tree.test.ts test/s12-context-builder.test.ts
  git commit -m "feat: add tree sessions and context builder"
  ```

### Task 4: Add Context Files, Skills, and Project Trust

**Files:**
- Create: `src/pi-runtime/context/context-files.ts`
- Create: `src/pi-runtime/resources/skills.ts`
- Create: `src/pi-runtime/resources/trust.ts`
- Test: `test/s12-resources.test.ts`
- Create: `sessions/zh/s12-runtime-compatibility/main.ts`
- Create: `sessions/zh/s12-runtime-compatibility/README.md`

**Interfaces:**
- `ContextFileLoader.load(cwd, options): Promise<ContextFile[]>`
- `SkillRegistry.discover(paths, trust): Promise<SkillDescriptor[]>`
- `SkillRegistry.expand(name, args): Promise<ExpandedSkill>`
- `TrustStore.get(cwd): TrustDecision`
- `TrustStore.set(cwd, decision, remember): Promise<void>`
- `resolveProjectResources(cwd, trust): ResourceVisibility`

- [ ] **Step 1: Write failing resource tests**

  Test ancestor `AGENTS.md`, `CLAUDE.md`, override precedence, global/project SYSTEM files, no-context flag, SKILL.md frontmatter, duplicate names, invalid names, progressive expansion, trust ask/always/never, and noninteractive fail-closed behavior.

- [ ] **Step 2: Run the focused tests and verify failure**

  Run: `npm test -- test/s12-resources.test.ts`
  Expected: FAIL because resource loaders are absent.

- [ ] **Step 3: Implement loaders and trust store**

  Return source metadata and content hashes. Do not load project settings, skills, extensions, or packages before trust permits them.

- [ ] **Step 4: Implement S12 runnable lesson**

  Use a temporary fixture tree, print loaded context paths, list skill metadata, expand one skill, show trust decisions, and demonstrate blocked project resources.

- [ ] **Step 5: Run checks and commit**

  Run: `npm test -- test/s12-resources.test.ts && npm run s12 -- --help && npm run s12 && npm run check`

  ```bash
  git add src/pi-runtime/context/context-files.ts src/pi-runtime/resources/skills.ts src/pi-runtime/resources/trust.ts sessions/zh/s12-runtime-compatibility test/s12-resources.test.ts
  git commit -m "feat: add context files skills and project trust"
  ```

### Task 5: Add ResourceLoader, Prompts, Settings, Themes, and Packages

**Files:**
- Create: `src/pi-runtime/resources/prompts.ts`
- Create: `src/pi-runtime/resources/settings.ts`
- Create: `src/pi-runtime/resources/themes.ts`
- Create: `src/pi-runtime/resources/packages.ts`
- Create: `src/pi-runtime/resources/resource-loader.ts`
- Test: `test/s13-resource-loader.test.ts`
- Test: `test/s13-prompt-settings.test.ts`

**Interfaces:**
- `ResourceLoader.discover(options): Promise<ResourceIndex>`
- `ResourceLoader.reload(options): Promise<ResourceIndex>`
- `ResourceLoader.close(): Promise<void>`
- `PromptRegistry.expand(name, args): Promise<ExpandedPrompt>`
- `SettingsStore.resolve(cwd, cli): AppSettings`
- `PackageManifest.parse(value): PiPackageManifest`

- [ ] **Step 1: Write failing loader tests**

  Test global/project/CLI priority, duplicate resolution, trust filtering, disabled resource kinds, cleanup on reload, prompt positional/named expansion, settings merge, theme/keybinding validation, and package manifest path safety.

- [ ] **Step 2: Run focused tests and verify failure**

  Run: `npm test -- test/s13-resource-loader.test.ts test/s13-prompt-settings.test.ts`
  Expected: FAIL because S13 resource modules are absent.

- [ ] **Step 3: Implement ResourceLoader and resource registries**

  Keep each resource descriptor source-aware. Reload must close prior extension/runtime resources before replacing the index. Use a fake installer for npm/git package source resolution; never execute remote installation in CI.

- [ ] **Step 4: Implement S13 lesson fixtures**

  Add global/project/package fixture directories and demonstrate priority, `/template`, disabled resources, settings merge, and safe package manifest parsing.

- [ ] **Step 5: Run checks and commit**

  Run: `npm test -- test/s13-resource-loader.test.ts test/s13-prompt-settings.test.ts && npm run check`

  ```bash
  git add src/pi-runtime/resources test/s13-resource-loader.test.ts test/s13-prompt-settings.test.ts
  git commit -m "feat: add resource loader and package resources"
  ```

### Task 6: Implement Full Extension API and Custom UI Boundary

**Files:**
- Create: `src/pi-runtime/resources/extension-api.ts`
- Create: `src/pi-runtime/resources/extension-host.ts`
- Test: `test/s13-extension-api.test.ts`
- Modify: `projects/my-pi/src/app.ts`
- Modify: `projects/my-pi/src/cli.ts`

**Interfaces:**
- `ExtensionAPI.registerTool/registerCommand/registerShortcut/registerFlag/registerProvider`
- `ExtensionAPI.on(event, handler)`
- `ExtensionHost.load/dispatch/reload/close`
- `ExtensionContext.ui`, `.signal`, `.abort()`, `.isIdle()`, `.appendEntry()`
- Hook return values: `continue`, `transform`, `block`, `replace`, `cancel`

- [ ] **Step 1: Write failing extension tests**

  Test registration, deterministic hook order, before/after model/tool interception, payload transformation, blocking, replacement results, cancellation, errors, custom state persistence, reload cleanup, and no-UI JSON/RPC fallback.

- [ ] **Step 2: Run focused tests and verify failure**

  Run: `npm test -- test/s13-extension-api.test.ts`
  Expected: FAIL because the full extension host is absent.

- [ ] **Step 3: Implement API and host**

  Isolate extension errors without hiding primary Agent errors. Track listeners, timers, processes, and custom entries for shutdown. Keep package-specific Pi TUI code outside the extension core.

- [ ] **Step 4: Integrate application composition**

  Load only trusted resources, connect custom tools/commands to the final ToolRegistry, and route custom UI through the existing Pi TUI adapter or no-UI event sink.

- [ ] **Step 5: Run checks and commit**

  Run: `npm test -- test/s13-extension-api.test.ts && npm run check`

  ```bash
  git add src/pi-runtime/resources/extension-api.ts src/pi-runtime/resources/extension-host.ts projects/my-pi/src/app.ts projects/my-pi/src/cli.ts test/s13-extension-api.test.ts
  git commit -m "feat: add extensible runtime api"
  ```

### Task 7: Add S13 Lesson and Resource Integration Tests

**Files:**
- Create: `sessions/zh/s13-resource-extension-platform/main.ts`
- Create: `sessions/zh/s13-resource-extension-platform/README.md`
- Create: `test/s13-lesson.test.ts`
- Modify: `scripts/docs-smoke.ts`

**Interfaces:**
- S13 default entrypoint runs a credential-free local fixture and exits successfully.
- `docs-smoke` executes S13 default behavior and verifies resource fixture cleanup.

- [ ] **Step 1: Write failing lesson tests**

  Assert S13 prints discovered resources, expands a prompt, loads a custom tool/command, demonstrates a blocked untrusted resource, and closes the host without leaked resources.

- [ ] **Step 2: Run focused tests and verify failure**

  Run: `npm test -- test/s13-lesson.test.ts`
  Expected: FAIL because the lesson entrypoint is absent.

- [ ] **Step 3: Implement lesson and fixtures**

  Keep fixtures under a temporary directory created by the lesson; never depend on the user’s home directory or network.

- [ ] **Step 4: Extend docs smoke**

  Add S12-S14 default execution, resource cleanup checks, and command/reference consistency checks.

- [ ] **Step 5: Run checks and commit**

  Run: `npm test -- test/s13-lesson.test.ts && npm run s13 && npm run docs:smoke && npm run check`

  ```bash
  git add sessions/zh/s13-resource-extension-platform test/s13-lesson.test.ts scripts/docs-smoke.ts
  git commit -m "feat: add resource and extension lesson"
  ```

### Task 8: Implement Provider, Model, Auth, Usage, and Telemetry

**Files:**
- Create: `src/pi-runtime/providers/provider-registry.ts`
- Create: `src/pi-runtime/providers/model-registry.ts`
- Create: `src/pi-runtime/providers/auth-store.ts`
- Create: `src/pi-runtime/providers/usage.ts`
- Test: `test/s14-provider-runtime.test.ts`

**Interfaces:**
- `ProviderRegistry.register/get/list/resolveRequest`
- `ModelRegistry.register/list/select/scope`
- `AuthStore.resolve(provider): Promise<AuthProfile | undefined>`
- `UsageTracker.record/summary/redactedTelemetry`
- `ModelCapabilities` includes input types, tool calling, thinking, context window, max tokens, pricing.

- [ ] **Step 1: Write failing provider-runtime tests**

  Test OpenAI-compatible and fake non-OpenAI adapters, model capability filtering, scoped model selection, env/auth profile precedence, missing auth, provider-specific errors, token/cache/cost aggregation, and telemetry redaction.

- [ ] **Step 2: Run focused tests and verify failure**

  Run: `npm test -- test/s14-provider-runtime.test.ts`
  Expected: FAIL because registries and usage modules are absent.

- [ ] **Step 3: Implement registries and auth boundary**

  Keep OAuth and credential storage behind an interface; tests use in-memory auth. Never serialize secrets into session entries or telemetry.

- [ ] **Step 4: Integrate with existing provider**

  Adapt the current OpenAI-compatible provider into the registry and add one fake non-OpenAI protocol to prove adapters are not just baseURL substitution.

- [ ] **Step 5: Run checks and commit**

  Run: `npm test -- test/s14-provider-runtime.test.ts && npm run check`

  ```bash
  git add src/pi-runtime/providers test/s14-provider-runtime.test.ts
  git commit -m "feat: add provider auth and usage runtime"
  ```

### Task 9: Implement JSON Output, RPC, and SDK

**Files:**
- Create: `src/pi-runtime/transport/json-events.ts`
- Create: `src/pi-runtime/transport/rpc-server.ts`
- Create: `src/pi-runtime/transport/sdk.ts`
- Test: `test/s14-transport.test.ts`
- Modify: `projects/my-pi/src/cli.ts`

**Interfaces:**
- `JsonEventWriter.write(event): string`
- `RpcServer.handleLine(line): AsyncIterable<RpcResponse | RpcNotification>`
- `createAgentSession(options): Promise<AgentSession>`
- `AgentSession.prompt/abort/subscribe/getState/close`

- [ ] **Step 1: Write failing transport tests**

  Test replayable JSON output, strict LF framing, request ids, success/error isolation, prompt/abort/session/model/settings/resource commands, steering/follow-up queues, in-memory SDK session, subscriptions, and close behavior.

- [ ] **Step 2: Run focused tests and verify failure**

  Run: `npm test -- test/s14-transport.test.ts`
  Expected: FAIL because transport adapters are absent.

- [ ] **Step 3: Implement JSON writer and RPC server**

  Never use a generic Unicode-separator line reader for RPC. Keep one malformed request from terminating the server; return a structured error with the same request id when available.

- [ ] **Step 4: Implement SDK facade**

  Compose the same AgentSession used by CLI and RPC. Allow injected provider, ResourceLoader, SessionManager, and event sink; expose in-memory mode for tests.

- [ ] **Step 5: Add CLI modes**

  Add `--mode json` and `--mode rpc` while preserving current interactive and noninteractive task behavior. Add explicit help and no-UI fallbacks.

- [ ] **Step 6: Run checks and commit**

  Run: `npm test -- test/s14-transport.test.ts && npm run check`

  ```bash
  git add src/pi-runtime/transport projects/my-pi/src/cli.ts test/s14-transport.test.ts
  git commit -m "feat: add json rpc and sdk transports"
  ```

### Task 10: Implement Parallel Tool Execution and External Adapters

**Files:**
- Create: `src/pi-runtime/tools/parallel-batch.ts`
- Create: `src/pi-runtime/tools/execution-lanes.ts`
- Create: `src/pi-runtime/tools/executor.ts`
- Create: `src/pi-runtime/integrations/fake-mcp.ts`
- Create: `src/pi-runtime/integrations/container.ts`
- Test: `test/s14-tools-integrations.test.ts`

**Interfaces:**
- `ToolExecutor.executeBatch(calls, context): AsyncIterable<ToolLifecycleEvent>`
- `ExecutionLane.run(kind, task): Promise<T>`
- `McpAdapter.connect/discover/execute/close`
- `ContainerAdapter.prepare/exec/cleanup`

- [ ] **Step 1: Write failing execution tests**

  Test parallel read completion order versus source-order final persistence, serial writes, cancellation of pending calls, termination hints, fake MCP schema mapping/timeout/disconnect, and container mount/network/user/timeout policy.

- [ ] **Step 2: Run focused tests and verify failure**

  Run: `npm test -- test/s14-tools-integrations.test.ts`
  Expected: FAIL because the integration modules are absent.

- [ ] **Step 3: Implement lanes and batch executor**

  Preflight tool calls in source order, run safe read-only calls concurrently, serialize side effects, emit start/update/end events, and persist final results in source order. Abort must prevent unstarted calls from spawning.

- [ ] **Step 4: Implement fake MCP adapter**

  Use a local in-memory server with namespaced schemas, structured errors, cancellation, timeout, and disconnect events. Keep MCP outside core protocol except at the adapter boundary.

- [ ] **Step 5: Implement container contract adapter**

  Represent mount, network, user, command, and timeout policy without starting Docker in CI. Add a Docker command renderer test and an explicit residual-risk description.

- [ ] **Step 6: Run checks and commit**

  Run: `npm test -- test/s14-tools-integrations.test.ts && npm run check`

  ```bash
  git add src/pi-runtime/tools src/pi-runtime/integrations test/s14-tools-integrations.test.ts
  git commit -m "feat: add parallel tools and external adapters"
  ```

### Task 11: Add S14 Lesson and Integrate S11 Runtime

**Files:**
- Create: `sessions/zh/s14-integration-runtime/main.ts`
- Create: `sessions/zh/s14-integration-runtime/README.md`
- Modify: `projects/my-pi/src/app.ts`
- Modify: `projects/my-pi/src/agent/planner.ts`
- Modify: `projects/my-pi/src/session/session-manager.ts`
- Modify: `sessions/zh/s11-production-coding-agent/main.ts`
- Modify: `sessions/zh/s11-production-coding-agent/README.md`
- Create: `projects/my-pi/test/runtime-integration.test.ts`

**Interfaces:**
- `createRuntimeApp(options): Promise<RuntimeApp>` composes SessionManager, ResourceLoader, ProviderRegistry, ExtensionHost, ToolExecutor, and transport/event sinks.
- `Planner.buildInitialContext` consumes `ContextFileLoader` and `SkillRegistry` source metadata.
- S11 supports tree session controls, compaction recovery, resource trust, JSON/RPC driving, and parallel read tools.

- [ ] **Step 1: Write failing cross-runtime tests**

  Test AGENTS/Skills influence the system prompt, trust blocks project resources, a tree session forks and resumes, compaction restores retained tail, JSON/RPC/SDK invoke the same runtime, and multiple read tools run in parallel without corrupting writes.

- [ ] **Step 2: Run focused tests and verify failure**

  Run: `npm test -- projects/my-pi/test/runtime-integration.test.ts`
  Expected: FAIL because S11 is still composed from the old linear runtime.

- [ ] **Step 3: Integrate public Runtime interfaces**

  Replace only the application composition and planner/session adapters. Keep old lesson modules untouched and preserve CLI compatibility for existing S11 commands.

- [ ] **Step 4: Add the S14 runnable lesson**

  Demonstrate provider registry, usage summary, JSON output, a two-request RPC exchange, SDK subscription, parallel reads, fake MCP, and container policy rendering without credentials.

- [ ] **Step 5: Expand S11 fixture and walkthrough**

  Add `AGENTS.md`, `.pi/SYSTEM.md`, `.pi/skills/test-repair/SKILL.md`, `.pi/prompts/review.md`, and `.pi/extensions/ask-question.ts` to a temporary fixture. Walk through trust, resource loading, fork/tree, compaction, RPC, and final diff/usage/audit output.

- [ ] **Step 6: Run checks and commit**

  Run: `npm test -- projects/my-pi/test/runtime-integration.test.ts && npm run s11 && npm run s14 && npm run check`

  ```bash
  git add projects/my-pi/src projects/my-pi/test/runtime-integration.test.ts sessions/zh/s11-production-coding-agent sessions/zh/s14-integration-runtime
  git commit -m "feat: integrate pi runtime into coding agent"
  ```

### Task 12: Complete Documentation, Coverage Matrix, and Release Verification

**Files:**
- Modify: `README.md`
- Modify: `README.zh.md`
- Modify: `references/pi-source-map.md`
- Modify: `references/glossary.md`
- Modify: `scripts/docs-smoke.ts`
- Create: `test/s12-s14-docs-smoke.test.ts`

**Interfaces:**
- `docs:smoke` must validate and execute S12, S13, and S14 default entrypoints.
- README coverage matrix labels implemented teaching behavior, Pi source path, differences, and security boundary.

- [ ] **Step 1: Write failing documentation tests**

  Check S12-S14 files, commands, source links, coverage-matrix rows, corrected provider/production/resume/TUI/credential claims, and absence of secrets/artifacts.

- [ ] **Step 2: Run focused docs tests and verify failure**

  Run: `npm test -- test/s12-s14-docs-smoke.test.ts`
  Expected: FAIL until new chapter docs and matrix entries exist.

- [ ] **Step 3: Update bilingual documentation and source map**

  Explain old linear lessons versus S12-compatible Runtime, intentional Pi omissions such as MCP/sub-agents/plan mode, package/extension security, and manual-only container/provider smoke tests.

- [ ] **Step 4: Run full deterministic verification**

  Run: `npm run check && npm test && npm run smoke && npm run docs:smoke`
  Expected: all old and new tests pass without API Key or network. Run the intentionally failing fixture separately and record its expected failure.

- [ ] **Step 5: Commit documentation and verification**

  ```bash
  git add README.md README.zh.md references scripts/docs-smoke.ts test/s12-s14-docs-smoke.test.ts
  git commit -m "docs: document pi runtime coverage"
  ```

### Task 13: Final Audit and Publish Enhancement

**Files:**
- Modify only files with verified defects.
- Test: full repository checks and generated audit output.

- [ ] **Step 1: Inspect status, diff, log, and remote tracking**

  Run: `git status --short --branch`, `git diff --check`, `git log --oneline -20`, and `git ls-remote --heads origin`.

- [ ] **Step 2: Audit secrets and generated files**

  Verify no `.env`, auth store, session payload, dependency cache, build output, private key, API token, or fake credential is tracked.

- [ ] **Step 3: Run deterministic and manual-scope checks**

  Run the full no-key suite and document that real provider, interactive TUI, Docker/OpenShell, and remote MCP smoke tests are manual-only.

- [ ] **Step 4: Push the completed enhancement**

  Push the feature branch to GitHub without force push. Verify the remote branch, commit hash, and Public repository metadata.

- [ ] **Step 5: Record the coverage report**

  Add a release report listing S12-S14 coverage, tests, remaining intentional differences, and the published commit.

## Plan Self-Review

- Spec coverage: Tasks 1-3 cover versioned protocol, Pi JSONL, tree session, context builder, compaction, and branch summaries. Task 4 covers context files, Skills, and Trust. Tasks 5-7 cover ResourceLoader, Prompts, Settings, Themes, Packages, full Extensions, and S13. Tasks 8-10 cover provider/auth/usage, JSON/RPC/SDK, parallel tools, MCP, and container adapters. Task 11 integrates the runtime into S11 and creates S14. Tasks 12-13 cover documentation, tests, audit, and publishing.
- Compatibility: S01-S11 are preserved; S12-S14 are additive and expose stable interfaces for S11.
- Placeholder scan: no incomplete marker or unnamed future decision is required; each task specifies files, interfaces, tests, expected results, and a commit.
- Type consistency: `SessionEntry`, `AgentMessage`, `StreamEvent`, `ApplicationEvent`, `SessionManager`, `ResourceLoader`, `ExtensionHost`, `ProviderRegistry`, `AgentSession`, `ToolExecutor`, `McpAdapter`, and `ContainerAdapter` are introduced before their S11 consumers.
- Security: untrusted skills/extensions/packages/MCP are treated as code or instruction sources; Trust, approval, application guards, and OS/container isolation remain separate.
