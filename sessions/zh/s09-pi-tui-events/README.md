# S09：用官方 Pi TUI 显示 Agent 事件

S08 从零实现了一个最小终端渲染器。本章不再重写组件树、布局、输入编辑或差分刷新，而是把同一组 `StreamEvent` 接到官方的 `@earendil-works/pi-tui`，学习第三方 TUI 的适配边界。

## 学习目标

- 从已安装的官方包声明和 README 出发确认真实 API，不凭印象猜导出名称。
- 把包特定的 import、组件创建、启动、停止和键盘监听集中在 `pi-tui-adapter.ts`。
- 将 `text-delta`、状态、工具、usage、错误和完成事件映射到 TUI 组件。
- 用 `AbortSignal` 和 Ctrl-C 关闭交互界面，并让 `close()` 保持幂等。
- 区分 Agent Loop 的事件协议和 UI 框架的组件、输入与刷新基础设施。

## 安装和运行

仓库把官方包精确锁定为 `@earendil-works/pi-tui@0.84.2`：

环境要求：Node.js `>=22.19.0`。这是官方 Pi TUI `0.84.2` 声明的最低版本；Node.js 22 的更早 patch 版本不在本章支持范围内。

```bash
npm install
npm test -- test/s09-pi-tui-events.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run s09 -- --help
```

交互示例使用 `FakeProvider`，不会读取 API Key：

```bash
npm run s09
```

输入一行文字后，示例会先显示状态，再显示流式文本和完成原因。按 `Ctrl-C` 会触发外层 `AbortController`，然后关闭 TUI。

## 适配器边界

```ts
interface PiTuiHandle {
  consume(event: StreamEvent): void;
  prompt(): Promise<string | null>;
  close(): void;
}
```

`PiTuiAdapter.mount()` 创建 `ProcessTerminal`、`TuiMainScreen`、`Container`、`Text` 和 `Input`。之后核心循环只知道 `PiTuiHandle`：

| `StreamEvent` | TUI 显示 |
| --- | --- |
| `text-delta` | 更新同一个 assistant `Text`，所以文本可以增量出现 |
| `status` | 新增 `[status] ...` 文本组件 |
| `tool-call` | 新增工具名和原始参数 |
| `tool-result` | 新增 `[tool-result] ...`，错误结果使用 `[tool-error]` |
| `usage` | 新增输入、输出 token 统计 |
| `error` | 新增错误消息，可重试错误附带标记 |
| `done` | 新增完成原因 |

适配器没有复制 Agent 状态机，也没有把模型消息、工具调度或重试策略塞进 UI。它只维护 TUI 组件更新所需的最小显示状态。`prompt()` 交给官方 `Input.onSubmit`，`close()` 移除输入监听、唤醒未完成的 prompt、停止 TUI，并通过幂等检查避免重复停止。

## S08 和 S09 的比较

| 关注点 | S08 最小实现 | S09 官方 Pi TUI |
| --- | --- | --- |
| 输出 | 一个 writer 加少量 ANSI 序列 | `Component` 树和 TUI renderer |
| 刷新 | 手动决定清当前行 | `requestRender()` 触发差分刷新 |
| 文本 | 直接追加字符串 | `Text` 组件负责渲染和缓存 |
| 输入 | Node `readline` 逐行读取 | `Input` 组件处理编辑，TUI 处理焦点 |
| 生命周期 | `close()` 关闭 readline | `start()`、`stop()`、输入监听和终端恢复 |
| 键盘 | 不解析 Ctrl-C 原始序列 | `Key`/`matchesKey` 识别 Ctrl-C 等终端输入 |
| 布局能力 | 没有组件树和窗口布局 | 支持主屏、备用屏、容器、滚动与覆盖层 |

成熟基础设施减少了本章需要自己维护的终端细节，但没有消除应用边界设计。`StreamEvent` 仍然属于本仓库的协议；Pi TUI 只属于 chapter-local adapter。未来最终应用可以复用这个边界，同时加入审批、工具进度和 diff 组件，而不让 Agent Loop import 官方包。

## 动手实验

1. 在 `FakeProvider` 中加入 `tool-call` 和 `tool-result`，观察它们如何成为独立的文本组件。
2. 让 `error` 后仍产生事件，思考适配器应该由事件生产者停止，还是由显示层忽略后续事件。
3. 把 `TuiMainScreen` 换成 `TuiAltScreen`，对比主屏滚动和应用自有 viewport 的差异，并只修改适配器。
4. 在测试中让外层 `AbortController` 先 abort，再调用两次 `close()`，确认资源释放只有一次。

## 进一步阅读

`references/pi-source-map.md` 记录了本次从 `0.84.2` 包声明反查到 Pi `packages/tui` 源码的路径。不要把官方包的组件实现复制到教程中；学习重点是如何把稳定的本地事件协议接到外部 UI 生命周期。
