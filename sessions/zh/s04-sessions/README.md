# S04：用 JSONL 持久化会话

本章把 Agent 的会话历史保存为追加式 JSONL（JSON Lines）事件日志。每个事件占一行，写入完成并 flush 后，`append()` 才会返回；下一次运行可以按文件顺序 replay 事件，重新得到模型需要的消息历史。

## 学习目标

- 用 `SessionEvent` 区分用户消息、助手消息、tool call、tool result、状态和错误。
- 使用 `JsonlSessionStore` 追加、读取、列出和恢复会话。
- 理解并发追加为什么必须在同一个 session 内串行化。
- 只丢弃崩溃留下的不完整最后一行，不掩盖更早的损坏记录。
- 在恢复时把事件重建为 `Message[]`，而不是直接覆盖一个 JSON 文档。

## Append 与 Replay

```text
SessionEvent
    │ JSON.stringify
    ▼
session-id.jsonl
    ├─ {"type":"user-message",...}\n
    ├─ {"type":"status",...}\n
    ├─ {"type":"assistant-message",...}\n
    └─ {"type":"tool-result",...}\n
    │ 按行读取
    ▼
recoverMessages(events) -> Message[] -> 下一次模型请求
```

追加日志比反复覆盖一个 `session.json` 更能承受崩溃：一次完整事件写完后才成为一行，旧事件不会因为下一次更新失败而被覆盖。进程在写最后一行时崩溃，`recover()` 会保留之前所有完整 JSON，并忽略唯一一个不完整的文件尾部。中间行或已经结束的坏 JSON 仍会报错，因为静默跳过它会改变对话历史。

`JsonlSessionStore` 的数据根目录由调用方传入：

```ts
const store = new JsonlSessionStore("./.local/sessions");
await store.append({
  sessionId: "demo",
  timestamp: new Date().toISOString(),
  type: "user-message",
  message: { role: "user", content: "你好" },
});
```

一个 session 对应一个 `<sessionId>.jsonl` 文件。store 会在写入前创建调用方指定的目录，不会偷偷把数据写到当前工作目录。

## 手工检查会话

```bash
ls .local/sessions
cat .local/sessions/demo.jsonl
```

也可以在 Node 中检查解析后的结果：

```ts
const recovered = await store.recover("demo");
console.log(recovered.events);
console.log(recovered.messages);
```

`list()` 返回每个文件的 session id、完整事件数和最后事件时间；`read()` 适合读取完整文件，`recover()` 适合启动恢复流程。

## 运行与实验

```bash
npm ci
npm test -- test/s04-sessions.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run s04 -- --help
```

建议实验：先追加两条事件，再手工删掉最后一行的一部分，观察 `recover()` 保留前面的消息；然后破坏中间行，观察它不会把真正的数据损坏隐藏起来。并发调用多个 `append()` 时，文件仍然是一行一个完整 JSON 对象，且保留调用进入 store 的顺序。
