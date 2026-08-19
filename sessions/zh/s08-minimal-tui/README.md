# S08：最小事件驱动终端

本章不引入任何 TUI 框架，只实现一个能消费 `StreamEvent` 的终端适配器。模型输出仍然是事件流，终端只负责把事件转换成少量文本和 ANSI 控制序列。

## 学习目标

- 用增量 `text-delta` 更新当前输出，而不是等待完整回答。
- 把 `status`、`tool-call`、`tool-result` 和 `error` 渲染成普通文本。
- 只在需要替换当前状态时清除当前行：先回到行首，再使用 `ESC[2K` 清行。
- 用标准输入的逐行读取理解输入边界、EOF 和 `close()`。
- 认识渲染背压、取消和完整 TUI 之间的差距。

## 运行

```bash
npm ci
npm test -- test/s08-minimal-tui.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run s08 -- --help
printf '你好，终端！\n' | npm run s08
```

示例使用 `FakeProvider` 产生固定的状态、文本和完成事件，因此不需要 API Key，也不会访问网络。真实 Agent 只需要把自己的 `StreamEvent` 回调交给 `terminal.render` 即可复用这层边界。

## 事件如何变成画面

`MinimalTerminal.render(event)` 是同步的事件消费者：

| 事件 | 输出 |
| --- | --- |
| `text-delta` | 直接追加文本，让回答逐字可见 |
| `status` | 清除仍在显示的当前行，输出 `[status] ...` |
| `tool-call` | 输出 `[tool] 工具名` |
| `tool-result` | 输出 `[tool-result] ...`，错误结果使用 `[tool-error]` |
| `error` | 输出 `[error] ...`，并停止后续渲染 |
| `done` | 结束当前文本行，并停止后续渲染 |

渲染器不保存完整消息、不计算布局，也不重新绘制整个屏幕。状态行替换时使用 `\r\x1b[2K`：`\r` 回到行首，`ESC[2K` 清除整行。这样不会清理历史输出，只会影响当前行。

## 背压和取消

`Writable.write()` 返回 `false` 时，Node.js 表示输出缓冲区已满。这里的 `render()` 为了保持教学接口同步，只负责写入并不等待 `drain`；生产实现应在事件生产者和输出消费者之间建立明确的背压策略，否则高速模型流可能积压内存。

`readLine()` 在输入结束时返回 `null`，`close()` 会释放 readline 资源并唤醒等待中的读取者。Agent Loop 可以把 `AbortSignal` 同时传给模型和工具，并在取消后停止发布新事件；本章没有把取消协议藏进渲染器。

## 为什么这还不是完整 TUI

这个实现没有组件树、布局、滚动缓冲、窗口大小检测、光标管理、键盘快捷键、输入编辑、鼠标支持或重绘调度。它只演示一条最重要的边界：核心逻辑发布结构化事件，UI 订阅事件并决定如何显示。

因此本章刻意不引入 Pi TUI，也不复制任何 Pi 实现。后续章节如果接入成熟 TUI，应把第三方包限制在独立适配层，而不是把包的 API 传播到 Agent Loop。

## 动手实验

1. 在 `text-delta` 后加入 `status`，观察当前行被清除而不是留下两份状态。
2. 让 provider 在 `error` 后继续产生文本，确认渲染器不会显示错误之后的事件。
3. 把输出 writer 改成返回 `false`，思考同步 `render()` 为什么无法正确等待 `drain`。
4. 用 `Ctrl-C` 触发外层 `AbortController`，比较取消模型请求和关闭终端分别属于哪一层。
