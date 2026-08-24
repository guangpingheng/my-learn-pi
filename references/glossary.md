# Glossary / 术语表

| English | 中文 | Meaning |
| --- | --- | --- |
| Agent Loop | Agent 循环 | A bounded state machine that requests model output, updates messages, dispatches tools, and decides whether to continue. |
| tool call | 工具调用 | A structured model request naming a host-registered tool and its arguments; it is not permission to execute arbitrary code. |
| session | 会话 | Durable user, assistant, tool, and lifecycle history that can be replayed to resume work. |
| context compaction | 上下文压缩 | Removing or summarizing safe historical exchanges before a model request exceeds its context budget. |
| extension | 扩展 | An optional lifecycle hook that observes or augments an application without hard-coding the capability into the core loop. |
| TUI | 终端用户界面 | A terminal UI with input, components, layout, focus, and redraw behavior; S08 is minimal, S09 uses Pi TUI. |
| resilience | 可靠性 | Explicit policies for classifying errors, retrying selected transient failures, timing out work, enforcing budgets, and serializing side effects. |
| workspace guard | 工作区守卫 | A path and filesystem boundary that resolves real paths, prevents escapes and sensitive-file access, and limits operations to a chosen root. |
| StreamEvent | 流事件 | The shared discriminated-union protocol carrying text, tool, status, usage, error, retry, and completion updates. |
| provider | 模型提供方 | The boundary that translates local model requests to an OpenAI-compatible transport and normalizes streamed responses. |
| approval policy | 审批策略 | A rule deciding which reads, edits, commands, or other operations may proceed automatically in a given mode. |
| fake provider | Fake provider | A deterministic in-memory model substitute used by tests and no-key chapter demonstrations. |
| serial lane | 串行 lane | A FIFO queue that prevents concurrent side-effecting operations from racing while allowing separate lanes to progress independently. |
| context budget | 上下文预算 | A deterministic limit for messages or estimated tokens before compaction or a typed refusal is required. |
| teaching Runtime | 教学 Runtime | The original `src/pi-runtime` implementation in this repository. It is a learning contract, not the upstream Pi Runtime or a production security boundary. |
| Project Trust | 项目信任 | The `ask`、`always`、`never` decision that controls whether project resources are visible; it is separate from tool approval. |
| `ContextFileLoader` | 上下文文件加载器 | S12's deterministic loader for global and project context files; it does not imply compatibility with every upstream context convention. |
| `ResourceLoader` | 资源加载器 | S13's priority-aware loader for Skills, prompts, settings, themes, and packages. Trust filters project resources before discovery or execution. |
| `ExtensionHost` | 扩展宿主 | S13's teaching host for hooks, custom tools, commands, and optional UI; untrusted extensions are not executed. |
| `ProviderRegistry` | provider 注册表 | S14's registry for model definitions, provider adapters, and auth resolution. The default lesson uses an offline provider and synthetic in-memory profile. |
| resume | 恢复 | Reopening this repository's persisted JSONL session through `--resume`; it is not a claim of upstream Pi session-file compatibility. |
| manual smoke | 手工冒烟 | A real-provider, interactive TUI, Docker/OpenShell, or external MCP check requiring human credentials or host infrastructure; it is outside deterministic docs smoke. |
| not-in-core | 不在核心 | An intentional capability boundary. S14's core Agent Loop does not orchestrate MCP, sub-agents, or plan mode. |
| todo | 待办项 | A task-list or planning UI concern outside this teaching Runtime's core Agent Loop; it is not an upstream compatibility claim. |
| permission popup | 权限弹窗 | An interactive approval UI concern outside the core Agent Loop. This repository teaches approval policies, not a full upstream permission-popup surface. |

These definitions describe this repository's teaching contracts. They are not
promises that every upstream runtime uses the same names or implementation.
