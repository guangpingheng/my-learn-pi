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

These definitions describe this repository's teaching contracts. They are not
promises that every upstream runtime uses the same names or implementation.
