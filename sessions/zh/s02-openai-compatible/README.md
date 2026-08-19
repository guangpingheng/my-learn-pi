# S02：OpenAI 兼容模型与流式响应

本章把 S01 的 `ModelProvider` 接口连接到一个 OpenAI-compatible Chat Completions 接口。provider 只负责 HTTP 请求和协议转换，不负责 Agent 循环、工具执行、重试或会话持久化。

## 学习目标

- 把统一的 `Message` 和 `ToolDefinition` 映射为 OpenAI-compatible JSON。
- 理解 SSE 为什么必须按“空行分隔的 record”解析，而不能假设一次网络 chunk 就是一条事件。
- 将文本增量、分片工具调用、usage 和完成原因转换成共享的 `StreamEvent`；每个模型工具调用最终只发出一个完整的 `tool-call` 事件。
- 让认证错误和协议错误保持类型信息，并把 `AbortSignal` 传递到 native `fetch`。

## 数据流

```text
ModelRequest
    │
    ├─ POST /chat/completions
    │       stream: true
    ▼
SSE 字节块 ──► UTF-8 解码 ──► 空行分 record ──► JSON
                                             │
                  text_delta / tool_call_delta / usage / finish_reason
                                             ▼
                                      StreamEvent
```

`src/llm/sse.ts` 会保留未完成的 UTF-8 字节和未完成的行。只有读到空行时才提交一个 record；注释行会被忽略，`data: [DONE]` 会结束解析。JSON 损坏会抛出 `SseProtocolError`，不会伪装成普通文本。EOF 时如果没有空行结束当前 record，当前 record 会被丢弃。

OpenAI 的 tool-call 通常跨多个 SSE record 传输。provider 按 `index` 保存每个调用的 id、名称和 arguments，并在 `finish_reason` 到达后合并 arguments，再发出一个完整的 `tool-call`。如果流在 `[DONE]` 结束时没有 `finish_reason`，但存在完整的工具调用，provider 会用 `tool_calls` 作为完成原因，让 S01 继续执行工具；没有工具调用的普通文本流仍默认使用 `stop`。provider 仍然不负责校验或执行工具。

## 配置

复制 `.env.example` 为 `.env`，填写真实凭据。`.env` 被章节入口使用 Node.js 22 的 `process.loadEnvFile()` 加载；`.env` 不应提交到 Git。

```dotenv
OPENAI_API_KEY=your-key
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4o-mini
```

同一个 provider 也可以连接其他兼容接口，只需替换配置，不需要增加 provider-specific 分支：

| 服务 | `OPENAI_BASE_URL` 示例 | `OPENAI_MODEL` 示例 |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| Qwen | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| Moonshot | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |

这些服务的模型名称、可用功能和计费策略可能变化，请以服务商文档为准。

## 运行和测试

```bash
npm ci
npm test -- test/s02-openai-compatible.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run s02 -- --help
npm run s02 -- "请用三句话说明 SSE 的作用"
```

`--help` 不读取 API Key，也不会发起网络请求。测试使用确定性的 `Response` 和拆分的 SSE 字节块，不依赖网络或真实凭据。

## Provider 接口

```ts
const provider = new OpenAICompatibleProvider({
  apiKey: config.apiKey,
  baseUrl: config.baseUrl,
  model: config.model,
});

for await (const event of provider.stream({ messages })) {
  if (event.type === "text-delta") process.stdout.write(event.text);
}
```

provider 会发送 `Authorization: Bearer ...`，请求路径固定为 `${OPENAI_BASE_URL}/chat/completions`，并在请求中设置 `stream: true`。`tools` 被转换为 OpenAI 的 `function` schema；工具真正如何校验和执行留到 S03。

## 关键实验

1. 在测试 fixture 中把一条 `data:` 记录拆成多个 UTF-8 字节块，观察 parser 仍然只产生一个 record。
2. 把 `\n\n` 改成普通换行，观察 parser 不会过早提交记录。
3. 把响应状态改为 401 或 403，观察 `AuthenticationError`，并确认没有隐式重试。
4. 在收到第一个事件后调用 `AbortController.abort()`，确认取消信号沿着 provider 传到 `fetch`。

## 常见错误

- 把网络 chunk 当作完整 JSON：chunk 边界不等于 SSE record 边界。
- 只按 `\n` 分割并忽略 `\r\n`：不同服务的换行格式可能不同。
- 收到 `[DONE]` 后还继续读取：parser 应立即停止，provider 再发出统一的 `done` 事件。
- 把每个 tool-call arguments chunk 当作独立调用：provider 会先按调用 index 聚合，S01 消费到的是一个完整调用。
- 把 401 当作可重试网络错误：认证错误应直接返回，让调用方修复配置。
- 把工具执行写进 provider：provider 只做协议转换，Tool Registry 属于后续章节。

## 与 Pi 概念的对应关系

本章的 `OpenAICompatibleProvider` 对应模型调用边界；`parseSseLines` 对应传输层事件解码；共享 `StreamEvent` 是 provider 与 Agent Loop 之间的稳定协议。后续章节可以替换模型服务商，但不需要修改 Agent Loop 的状态机。
