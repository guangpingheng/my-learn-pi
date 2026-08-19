# S01：Agent Loop

本章只实现一个最小的 Agent Loop。它不连接真实模型，也不实现工具注册表、会话、重试或 UI；`FakeProvider` 和测试中的脚本 provider 会产生确定性的流式事件，方便观察状态机。

## 学习目标

- 理解 Agent 不是一次模型请求，而是“请求模型、更新消息、决定是否继续”的循环。
- 理解 `text-delta`、`tool-call` 和 `done` 如何驱动循环状态。
- 理解 `maxTurns` 和 `AbortSignal` 为什么是 Agent 的基本安全边界。
- 用 `onToolCall` 注入一个最小工具处理器，不提前引入后续章节的 Tool Registry。

## 核心流程

```text
当前 messages
      │
      ▼
ModelProvider.stream()
      │
      ├─ text-delta  ──► 拼接 assistant content
      ├─ tool-call   ──► 记录 ToolCall
      └─ done        ──► 判断 stop 或继续
                              │
                    tool-call │ stop
                              │   └── 返回 LoopResult
                              ▼
                       onToolCall
                              │
                         ToolMessage
                              │
                         下一轮请求
```

每一轮结束时，循环会把模型输出追加成 `assistant` 消息。存在工具调用时，`onToolCall` 返回的结果会追加成 `tool` 消息，下一轮模型请求因此能看到完整的消息顺序。

## 运行

环境要求：Node.js `>=22.19.0`。

```bash
npm ci
npm test -- test/s01-agent-loop.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run s01 -- --help
```

`--help` 只打印本章用法，不读取 API Key，也不发起网络请求。

## 接口

```ts
const result = await runAgentLoop(provider, messages, {
  maxTurns: 8,
  onEvent: (event) => console.log(event),
  onToolCall: (call) => `执行 ${call.name} 后得到的结果`,
  signal: controller.signal,
});
```

`LoopResult` 包含最终 `messages`、实际请求模型的 `turns` 和 `stopReason`。工具调用回调只是本章的注入点：真正的工具 schema、参数校验和分发将在 S03 实现。

## 实验：故意制造无限循环

把测试中的 `done` reason 从 `stop` 改成 `continue`，并让 provider 每次都返回同样的文本：

```ts
const result = await runAgentLoop(provider, messages, { maxTurns: 3 });
console.log(result.stopReason); // max-turns
```

如果删掉 `maxTurns` 的判断，模型每次返回 `continue` 都会触发下一次请求。这个实验不是为了真的让程序失控，而是用来观察为什么 Agent Loop 必须有明确的预算或退出条件。生产实现还需要在后续章节加入请求预算、超时和重试策略。

## 为什么不是一次 API 请求

一次请求只能得到一次模型输出。Agent 的能力来自于把输出重新放回状态：普通文本可以结束任务，工具调用需要先执行并把结果交还模型，模型再根据结果决定下一步。这个“输出改变下一轮输入”的反馈关系，才是 Agent 的核心，而不是某个具体的模型 SDK。

## 与 Pi agent-core 的概念对应

本章是教学用的极小映射，不复制 Pi 源码：

| 本章概念              | Pi agent-core 中的对应思路 |
| --------------------- | -------------------------- |
| `runAgentLoop`        | Agent 的主循环和状态机     |
| `Message[]`           | 模型上下文与对话历史       |
| `ModelProvider`       | 模型流式请求边界           |
| `StreamEvent`         | 模型输出和生命周期事件     |
| `onToolCall`          | 工具调用后的执行注入点     |
| `maxTurns` / `signal` | 循环预算与取消传播         |

后续章节会分别把这些边界扩展为 OpenAI 兼容 provider、Tool Registry、Session Store、上下文管理和 resilience policy。它们都应继续保持职责分离：模型层产生事件，Agent 层编排循环，工具层承担副作用。

## 常见错误

- 只打印模型文本，不把 assistant 消息追加回上下文，导致下一轮看不到自己的输出。
- 收到 `tool-call` 后直接结束，不追加 `tool` 消息，模型无法获得工具结果。
- 没有 `maxTurns` 或取消信号，遇到持续的非终止 reason 时循环可能永不结束。
- 把工具执行逻辑写进 provider。provider 只负责模型协议，工具调度属于 Agent/Tool 层。

## 小结

最小 Agent 可以归结为一个状态机：读取当前消息，消费模型事件，追加 assistant/tool 消息，再根据 stop reason、工具结果、最大轮数或取消信号决定下一步。S02 将把 `ModelProvider` 连接到 OpenAI 兼容的真实流式接口。
