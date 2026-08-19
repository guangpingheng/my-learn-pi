# S07：Extension 生命周期和事件钩子

本章给 Agent 增加一个小而明确的扩展边界：扩展可以观察 session、模型和工具的生命周期，但不需要修改 Agent Loop。这个边界是 Pi 风格运行时中“核心编排”和“可选能力”的关键分离。

## 学习目标

- 用 TypeScript discriminated union 表达扩展事件和它们的 payload。
- 让多个扩展按照注册顺序、逐个 `await` 执行。
- 隔离扩展异常，把失败交给错误 sink，而不是中断模型或工具主流程。
- 理解 `close()` 的终止语义：只关闭一次、发送一次 `session-end`，关闭后拒绝注册。
- 实现两个不依赖核心循环的扩展：结构化日志和本地命令。

## 生命周期 API

`Extension` 的钩子都是可选的：

```ts
interface Extension {
  onSessionStart?(event: SessionStartEvent): unknown | Promise<unknown>;
  onBeforeModel?(event: BeforeModelEvent): unknown | Promise<unknown>;
  onAfterModel?(event: AfterModelEvent): unknown | Promise<unknown>;
  onBeforeTool?(event: BeforeToolEvent): unknown | Promise<unknown>;
  onAfterTool?(event: AfterToolEvent): unknown | Promise<unknown>;
  onSessionEnd?(event: SessionEndEvent): unknown | Promise<unknown>;
}
```

`after-model` 携带原始 `StreamEvent`，tool 生命周期分别携带 `ToolCallEvent` 和 `ToolResultEvent`。因此扩展可以读取结构化数据，不需要解析日志字符串。

`ExtensionHost.emit(event)` 会等待当前扩展完成后再调用下一个扩展。如果某个钩子抛错，host 调用 `onError`，然后继续调用后续扩展。错误 sink 自身抛错也会被吞掉，避免错误报告遮蔽 Agent 的原始错误。

`close(reason)` 会先阻止新的注册，再调用尚未调用过的 `onSessionEnd`。它是幂等的；关闭后 `emit` 静默忽略，`register` 抛出错误。应用组合层应在 `finally` 中关闭 host。

## 运行和测试

```bash
npm ci
npm test -- test/s07-extensions.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run s07 -- --help
npm run s07
```

运行示例不会读取 API Key。它在 host 外部创建 logger 和 command extension，然后发送 `session-start`、`before-model` 和模型事件。`/hello` 命令是在 loop 开始前由 `onSessionStart` 注册的。

## 关键实验

1. 让第一个扩展在 `onAfterModel` 中抛错，观察第二个扩展仍然收到事件，并检查 `extension-error` 记录。
2. 给两个异步钩子加入不同延迟，观察日志仍保持注册顺序，而不是完成顺序。
3. 在 `close()` 后调用 `register` 和 `emit`，确认新的扩展不会偷偷加入已结束的 session。
4. 把 logger 的 sink 换成文件写入或测试数组，观察扩展不需要知道 Agent 的输出目标。
5. 把 `/hello` 换成 `/stats`，确认命令注册是扩展组合逻辑，不是 Agent Loop 的分支。

## 为什么不把 Extension 塞进核心循环

核心 loop 只负责请求模型、转发 `StreamEvent`、处理工具回合和结束条件。它不应该 import logger、命令表或某个具体扩展。组合层把生命周期事件适配给 `ExtensionHost`，因此可以在不改 loop 的情况下增加审计、指标、日志或本地命令。

## 与 Pi 的对应关系

真实 Agent runtime 通常把 session、model、tool 和 UI 的生命周期暴露给扩展系统。本章没有复制 Pi 源码，而是用原创的最小 host 展示同一类边界：注册表保存扩展，事件分派保持顺序，扩展失败不会破坏主流程。后续章节可以在这个边界外接 TUI 和 resilience，而不用让 host 了解它们的实现细节。
