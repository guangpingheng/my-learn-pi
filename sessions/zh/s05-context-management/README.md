# S05：上下文预算与压缩

模型请求并不是只能放入“全部历史”。上下文窗口有预算，历史太长时必须在发起请求前做确定性的裁剪。本章实现一个章内的 `ContextManager`，重点是先保证协议消息仍然完整，再讨论摘要压缩。

## 学习目标

- 用可重复的字符估算器设置教学用 token budget。
- 永远保留 system instructions 和最新的 user turn。
- 从最老的完整 assistant/tool exchange 开始移除，避免留下孤立的 tool call 或 tool result。
- 通过不依赖 provider 的 summarizer callback 插入简短 system 摘要。
- 在 system prompt 本身无法放入预算时抛出带 `code` 和 `reason` 的 `ContextBudgetError`。

本章只实现上下文管理。超时、重试、取消、总预算编排属于后续 Resilience 章节，最终 Coding Agent 也不在本章实现。

## 消息与估算

共享协议中的消息有四种角色：`system`、`user`、`assistant` 和 `tool`。估算器对每条消息做 JSON 序列化，再按约四个字符一个 token 向上取整：

```ts
const tokens = estimateTokens(messages);
const manager = new ContextManager();
const result = await manager.prepare(messages, 512);
```

这个数字是稳定的 estimate，不是 OpenAI、DeepSeek 或其他 provider 的精确 tokenizer 输出。真实应用应在 provider 边界使用对应模型的 tokenizer 或服务端 usage；这里使用保守的确定性算法，是为了让测试可以设置很小的预算并复现实验。

## 压缩策略

```text
system instructions                  永远保留
旧 user + assistant(tool call)       历史
对应 tool result                     与 assistant 一起处理
最新 user turn                       永远保留
```

`prepare()` 先检查 system messages 是否已经超过预算。超过时不会删除或截断 system，而是抛出：

```ts
try {
  await manager.prepare(messages, budget);
} catch (error) {
  if (error instanceof ContextBudgetError) {
    console.log(error.code, error.reason);
  }
}
```

正常压缩时，管理器按历史顺序寻找带 `toolCalls` 的 assistant message，并确认每个调用都有后续的同 id `tool` message。只有确认完整的 exchange 才会被删除。`removedMessageIds` 对这类 exchange 报告 tool-call id，方便日志说明“哪一组历史被移除”。如果完整 exchange 仍不足以降低到预算，才会删除不带工具调用的普通旧消息；不完整的工具组不会被拆开删除。

## Provider-independent summarizer

摘要器是宿主程序注入的普通 callback，不依赖具体模型 SDK：

```ts
const manager = new ContextManager({
  summarizer: async (removedMessages) => {
    return `已压缩 ${removedMessages.length} 条旧消息。`;
  },
});
```

callback 收到本次移除的原始消息，返回的字符串会作为新的 `system` message 插入原有 system instructions 之后。摘要本身也计入预算；如果加入摘要后仍超限，则返回 typed context error，而不是静默超出预算。

如果摘要加入后暂时超限，管理器会继续移除下一组可安全移除的历史，再用完整的已移除历史重新请求摘要。只有没有更多可移除历史时，才会报告摘要过长。如果剩余历史包含缺少配对结果的 assistant tool call 或孤立 tool result，则错误的 `reason` 是 `"uncompactable-tool-group"`，不会误报成受保护消息超限。

## 运行

```bash
npm ci
npm test -- test/s05-context-management.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run s05 -- --help
npm run s05
```

示例不需要 API Key，也不会发起网络请求。`npm run s05` 会构造一段过大的历史，移除 `call-old` 对应的 assistant/tool exchange，打印压缩结果，并检查保留的 assistant tool calls 都仍能找到匹配的 tool results。

## 关键实验

1. 把测试 budget 调大，观察 `compacted` 变为 `false`，消息顺序和内容保持不变。
2. 删除 `oldTool`，观察不完整的 assistant/tool 组不会被当成完整 pair 移除，无法满足预算时返回错误。
3. 把 system content 重复很多次，观察 `reason === "system-prompt-too-large"`，以及 system instructions 没有被截断。
4. 让 summarizer 返回很长的文本，观察摘要也被计入 estimate，而不是偷偷突破 budget。

## 与 Pi 概念的对应关系

真实 Agent Runtime 通常会在请求 provider 前计算上下文大小，并通过裁剪、摘要或重试处理过长历史。本章把这个边界单独做成 `ContextManager`：Session 负责提供消息，Manager 负责预算和压缩，provider 只接收准备好的消息。这样 tool-call/tool-result 的配对规则可以在不依赖网络的单元测试中验证。
