# Pi Source Map

本文件是导航图，不是 Pi 源码的复制。章节使用原创实现，只把概念和官方
包的源码入口放在一起比较。Pi 上游仓库为
[`earendil-works/pi`](https://github.com/earendil-works/pi)；非 TUI 路径固定到
源码快照 `b7bb00b936dbe21b8e160b3e89efdec361846699`，TUI 路径固定到已安装的
`v0.84.2`。这些链接是导航，不是稳定 API 承诺。

## Package Boundaries

| 本仓库章节 | Pi package | 官方源码入口 | 学习重点 |
| --- | --- | --- | --- |
| S01、S03、S07、S10 | `pi-agent-core` | [`packages/agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/agent) | Agent loop、工具编排、生命周期和运行策略的概念边界 |
| S02 | `pi-ai` | [`packages/ai`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/ai) | provider、消息、流式模型事件和协议适配 |
| S04、S05 | `pi-agent-core` / `pi-ai` | [`packages/agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/agent)、[`packages/ai`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/ai) | 会话历史、上下文准备和模型输入边界 |
| S06、S11 | `pi-coding-agent` | [`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | Coding Agent 的工具、工作区、审批和应用编排 |
| S08 | 无官方依赖 | 本仓库原创 `MinimalTerminal` | 用最小实现理解事件到终端输出的转换 |
| S09、S11 | `pi-tui` | [`packages/tui`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui) | 组件树、终端生命周期、输入焦点和差分渲染 |
| S12 | `pi-agent-core` / `pi-coding-agent` 概念边界 | [`packages/agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/agent)、[`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | `ContextFileLoader`、`SkillRegistry`、`TrustStore`；上游没有与教学 API 一一对应的兼容承诺 |
| S13 | `pi-coding-agent` 概念边界 | [`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | `ResourceLoader`、`ExtensionHost` 和 package trust 是本仓库 teaching Runtime 的小型实现 |
| S14 | `pi-agent-core` / `pi-ai` / `pi-coding-agent` 概念边界 | [`packages/agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/agent)、[`packages/ai`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/ai)、[`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | `RuntimeApp`、Provider/transport、fake MCP 和 container policy adapter 的组合；不是 upstream Pi integration surface |

这里的 package 名称是 Pi 生态的概念索引，不代表本仓库直接依赖所有
package。仓库只固定安装 `@earendil-works/pi-tui@0.84.2`，其余章节通过
本地协议和 fake provider 保持无 Key、可测试和可独立阅读。

## Chapter Questions

| Chapter | Read alongside Pi source to ask |
| --- | --- |
| S01 | loop 如何区分一次模型输出和下一轮输入？ |
| S02 | transport/protocol 层如何把流式响应规范化？ |
| S03、S06 | tool declaration、validation、side effect 和 approval 分别归谁？ |
| S04、S05 | 历史如何恢复，context 如何在请求前满足预算？ |
| S07、S10 | extension、error、retry 和 cancellation 如何不污染核心 loop？ |
| S08、S09 | UI 如何消费稳定事件，而不是接管 Agent 状态机？ |
| S11 | application composition 如何把这些边界组合成可操作的本地工具？ |
| S12 | context files、Skills 和 Project Trust 如何在不扩大核心 loop 的情况下进入 Runtime？ |
| S13 | ResourceLoader、ExtensionHost 和 package 优先级如何共享 trust 与 cleanup 边界？ |
| S14 | ProviderRegistry、UsageTracker、JSON/RPC/SDK transport 和外部 adapter 如何共享 RuntimeApp？ |

本仓库 S09 使用 `@earendil-works/pi-tui@0.84.2`。包的 `package.json` 声明：

- `main`: `dist/index.js`
- `types`: `dist/index.d.ts`
- repository: `https://github.com/earendil-works/pi.git`
- repository directory: `packages/tui`

安装包中的 declaration source map 把 `dist/index.d.ts` 指回 `../src/index.ts`。下面的路径按官方仓库 `v0.84.2` tag 的 `packages/tui/src` 组织，避免 source map 随默认分支漂移。

## Entry Points

| 本章关注的 API | Pi 源码入口 | 作用 |
| --- | --- | --- |
| `TUI`、`Component`、`Container` | [`packages/tui/src/tui.ts`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui/src/tui.ts) | 组件契约、组件树、焦点、输入监听、render 请求和 stop 生命周期 |
| `TuiMainScreen` | [`packages/tui/src/tui-main-screen.ts`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui/src/tui-main-screen.ts) | 主终端屏幕的差分渲染和 scrollback 行为 |
| `TuiAltScreen` | [`packages/tui/src/tui-alt-screen.ts`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui/src/tui-alt-screen.ts) | 备用屏幕 viewport、布局和应用自有滚动 |
| `ProcessTerminal`、`Terminal` | [`packages/tui/src/terminal.ts`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui/src/terminal.ts) | stdin/stdout、raw mode、resize、光标与终端恢复 |
| `Text`、`Input` | [`packages/tui/src/components/text.ts`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui/src/components/text.ts)、[`components/input.ts`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui/src/components/input.ts) | 文本组件和可聚焦的行编辑组件 |
| `Key`、`matchesKey` | [`packages/tui/src/keys.ts`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui/src/keys.ts) | 将原始终端输入识别为 Ctrl-C、Enter 等键 |
| 包的 re-export surface | [`packages/tui/src/index.ts`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui/src/index.ts) | 对外暴露组件、TUI、终端和工具函数 |

官方 README 也明确展示了典型生命周期：创建 `ProcessTerminal`，创建 `TuiMainScreen`，添加组件，设置焦点，调用 `start()`，最后调用 `stop()`。S09 的 compile-only probe 只用这些公开导出验证版本兼容，随后已删除，不把探针混入教学运行时。

## 本仓库的 Adapter Boundary

```text
ModelProvider / Agent Loop
          │
          │ StreamEvent
          ▼
sessions/zh/s09-pi-tui-events/pi-tui-adapter.ts
          │  official imports and lifecycle calls only here
          ▼
@earendil-works/pi-tui
```

适配器暴露给本仓库的只有 `PiTuiHandle.consume()`、`prompt()` 和 `close()`。因此：

- Agent Loop 不依赖 `TUI`、`Text`、`Input` 或 `ProcessTerminal` 类型。
- 测试通过 mock `@earendil-works/pi-tui` 模块验证边界，不启动真实 stdin/raw mode。
- 如果官方组件或渲染器改变，影响面首先被限制在 chapter-local adapter。
- S11 可以复用同一个概念边界，但最终应用应在自己的 adapter 文件中组合审批和 diff 组件。

## S12-S14 Runtime Boundaries

S12-S14 的 `src/pi-runtime` 是本仓库的 teaching Runtime，不是 upstream Pi
Runtime，也不声称实现 upstream 的全部资源或应用协议。下面的 Pi source path
只用于按 package 边界阅读源码：

| Teaching API / capability | Pi source path | Status | Difference and security boundary |
| --- | --- | --- | --- |
| `ContextFileLoader`、`SkillRegistry`、`TrustStore` | [`packages/agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/agent)、[`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | covered | 教学实现固定发现顺序和 `ask/always/never` 语义；项目 trust 是应用层过滤，不是 OS sandbox。 |
| `ResourceLoader`、`ExtensionHost` | [`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | covered | 教学平台支持 resources、hooks、tools、commands 和无 UI fallback；不执行不受信任 package，不模拟真实 installer/process 隔离。 |
| `ProviderRegistry`、`UsageTracker`、JSON/RPC/SDK transport | [`packages/ai`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/ai)、[`packages/agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/agent) | covered | S14 默认是离线 fake provider 和合成内存 profile；real provider smoke 必须 manual，不读外部凭据的默认命令不会访问网络。 |
| `FakeMcpAdapter`、container policy argv | No core source path; external adapter boundary | partial | core Agent Loop 不使用 MCP、sub-agent、plan mode、todo 或 permission popup；Docker/OpenShell 只渲染 policy argv，真实 server/daemon smoke 是 manual。 |
| `pi-tui` adapter | [`packages/tui`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui) | partial/manual | S09/S11 的 chapter-local adapter 只验证 pinned public surface；真实 TUI raw mode 需要交互式 terminal，不能由 docs smoke 代替。 |

Package names and links are navigation aids. Paths outside the pinned TUI
release must be checked against the target upstream release; they are not
stable API claims.

这份 map 是导航，不是 Pi 源码复制。教程只实现事件协议到组件更新的原创翻译逻辑。
