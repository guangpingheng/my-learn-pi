# my-learn-pi

`my-learn-pi` is an independent TypeScript learning repository for building a
local coding agent from first principles. It follows fourteen runnable
chapters: S01-S11 build the linear agent lessons, while S12-S14 add a
compatible teaching Runtime, a resource and extension platform, and the final
integration runtime.

This is a learning implementation, not official Pi code. The `src/pi-runtime`
teaching Runtime is an original implementation with deliberately small
boundaries; it is not the upstream Pi Runtime and it does not copy Pi or claw0
source code. See the coverage matrix and source map before treating a concept
as an upstream compatibility claim.

## Quick Start

Requirements:

- Node.js `>=22.19.0`
- npm
- An API key only for the real-provider examples; tests and smoke checks use
  deterministic fake providers and do not need credentials or network access.

```bash
npm ci
npm run check
npm test
npm run smoke
npm run docs:smoke
```

The root test suite intentionally excludes the broken S11 fixture. Run it
separately with `npm run fixture:test`; it should fail before the S11 repair
exercise and pass after the agent fixes the copied fixture.

## Architecture

```text
OpenAI-compatible provider or FakeProvider
                  │
                  ▼
       StreamEvent / Message protocol
                  │
                  ▼
             Agent Loop
        ┌─────────┼─────────┐
        ▼         ▼         ▼
     Tools     Sessions   Extensions
        │         │         │
        └─────────┼─────────┘
                  ▼
       Context, resilience, approvals
                  │
                  ▼
       Minimal TUI or pinned Pi TUI adapter
```

The final application keeps model orchestration, filesystem tools, workspace
guards, approvals, session persistence, and UI integration behind separate
interfaces. Every UI surface consumes the same `StreamEvent` protocol.

## Learning Path

| Chapter | Focus | Command |
| --- | --- | --- |
| S01 | Agent loop and stop conditions | `npm run s01 -- --help` |
| S02 | OpenAI-compatible HTTP and SSE | `npm run s02 -- --help` |
| S03 | Tool schemas and dispatch | `npm run s03 -- --help` |
| S04 | JSONL sessions and recovery | `npm run s04 -- --help` |
| S05 | Context budgets and compaction | `npm run s05 -- --help` |
| S06 | Guarded coding tools | `npm run s06 -- --help` |
| S07 | Extension lifecycle hooks | `npm run s07 -- --help` |
| S08 | Minimal event-driven TUI | `npm run s08 -- --help` |
| S09 | Pi TUI event adapter | `npm run s09 -- --help` |
| S10 | Retry, timeout, budget, and lanes | `npm run s10 -- --help` |
| S11 | Production-oriented coding agent | `npm run s11 -- --help` |
| S12 | Runtime compatibility: context, skills, and Project Trust | `npm run s12 -- --help` |
| S13 | ResourceLoader and ExtensionHost platform | `npm run s13 -- --help` |
| S14 | Integrated RuntimeApp, transports, and adapters | `npm run s14 -- --help` |

Run a chapter's deterministic example with the command without `--help`.
S12-S14 default examples are also run by `npm run docs:smoke`. Chapter tests are
named `test/s01-...test.ts` through `test/s14-...test.ts`; S11 and S14
integration tests also live under `projects/my-pi/test`.

## Capability Coverage Matrix

Status values are `covered`, `partial`, `manual`, and `not-in-core`. The
`Teaching implementation` column describes this repository; `Pi source path`
is a navigation link to upstream Pi, not a claim that the code is shared. The
`Security boundary` column states what the lesson does and does not isolate.

| Capability | Status | Teaching implementation | Pi source path | Difference / security boundary |
| --- | --- | --- | --- | --- |
| Agent loop, tools, sessions, resume, context | covered | S01-S06 and S12-S14; `SessionManager`, `ContextFileLoader`, and JSONL `--resume` | [`packages/agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/agent), [`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | Bounded teaching contracts; resume reads this repository's session format and is not upstream session compatibility. Workspace guards and approvals are application-layer checks. |
| Resources, Skills, settings, themes, Project Trust | covered | S12-S13; `ResourceLoader`, `SkillRegistry`, and `TrustStore` | [`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | Package and extension loading is blocked until trust allows it. This is not an OS sandbox or a proof that arbitrary package code is safe. |
| Extension hooks, custom tools, commands, and UI fallback | covered | S13 `ExtensionHost` with deterministic cleanup and no-UI degradation | [`packages/coding-agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/coding-agent) | The teaching API is intentionally smaller. Untrusted extensions are not executed; real process, timer, and installer isolation is outside the lesson. |
| Provider registry, auth profiles, usage, redaction, JSON/RPC/SDK transport | covered | S14 `ProviderRegistry`, in-memory synthetic profile, `UsageTracker`, `JsonEventWriter`, `RpcServer`, and SDK subscription | [`packages/ai`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/ai), [`packages/agent`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/agent) | The default is an offline fake provider. Redaction is defensive application logic, not a replacement for secret management or an upstream provider guarantee. |
| OpenAI-compatible real provider | partial | S02/S11 implement the HTTP/SSE teaching boundary; S14 uses `offline` only | [`packages/ai`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/ai) | Real provider requests require an explicit API key, model, and endpoint and are manual-only. They are excluded from tests and docs smoke. |
| Pi TUI integration | partial | S09/S11 use a pinned chapter-local `pi-tui` adapter; tests mock terminal lifecycle | [`packages/tui`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui) | Interactive raw-mode TUI smoke is manual-only. The teaching Runtime is not a full upstream Pi TUI application. |
| Real provider, TUI, Docker/OpenShell release smoke | manual | External provider, terminal, daemon, image, and isolated workspace checks | [`packages/ai`](https://github.com/earendil-works/pi/tree/b7bb00b936dbe21b8e160b3e89efdec361846699/packages/ai), [`packages/tui`](https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui) | These checks need human credentials and host infrastructure. S14 only renders container policy argv; it does not start Docker/OpenShell or claim OS sandboxing. |
| MCP adapter | partial | S14 uses a namespace-checked `FakeMcpAdapter` for discovery and calls | No core source path; external adapter boundary only | The core Agent Loop does not use MCP. A real MCP server smoke is manual and must be explicitly connected and trusted. |
| Sub-agents, plan mode, todo, and permission popups | not-in-core | No teaching Runtime implementation in the core Agent Loop | No core source path in this repository | These are intentional external/UI boundaries. MCP remains a partial external adapter, while real MCP and permission UI smoke remain manual. |

## Runtime And Smoke Boundaries

S12, S13, and S14 default commands create temporary fixtures and use fake or
offline providers. They do not read home-directory configuration or external
credentials, access the network, start a child process, start Docker/OpenShell,
or enter interactive TUI raw mode. `npm run docs:smoke` executes those three
defaults and validates their output markers, command references, source map
links, ignored artifact paths, and secret patterns.

The S14 `offline` provider is registered as auth-requiring so the lesson can
exercise provider resolution, but its profile contains only synthetic
in-memory values. A real provider smoke is manual-only. Likewise, S14's fake
MCP and rendered container command demonstrate adapter and policy boundaries;
they are not production integrations. S11 is production-oriented teaching
composition, not a production readiness certification. Keep credentials in
the environment, never in project resources or committed documentation.

## Model Configuration

S02 and S11 use the same OpenAI-compatible environment contract:

```dotenv
OPENAI_API_KEY=replace-with-your-key
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4o-mini
```

Copy `.env.example` to `.env` for a local run. The file is ignored by Git.
OpenAI, DeepSeek, Qwen, Moonshot, and other compatible endpoints can be used
by changing `OPENAI_BASE_URL` and `OPENAI_MODEL`; provider-specific branches
are intentionally not part of the teaching code.

The final agent also reads `my-pi.config.json` from the selected workspace.
Configuration precedence is CLI flags, environment variables, project file, then
defaults. Keep credentials in the environment rather than the project file.

S09 and S11 pin `@earendil-works/pi-tui@0.84.2`. Its official TUI lifecycle
uses `ProcessTerminal`, `TuiMainScreen`, `Container`, `Text`, and `Input`; all
package-specific imports stay in a chapter-local adapter. See
[`references/pi-source-map.md`](references/pi-source-map.md).

## S11 Walkthrough

The fixture is `examples/buggy-ts-project`. Observe its intentional failure:

```bash
npm run fixture:test
```

Use the CLI to inspect it without editing:

```bash
export OPENAI_API_KEY='replace-with-your-key'
export OPENAI_MODEL='gpt-4o-mini'
npm run my-pi -- --workspace examples/buggy-ts-project --mode explain \
  "Explain the slugify failure without changing files"
```

Then choose an approval policy for editing and testing:

```bash
npm run my-pi -- --workspace examples/buggy-ts-project \
  --mode implement --approval auto-edit --repair-budget 2 \
  "Fix slugify, run its tests, and report the final diff"
```

Review the diff and run the fixture test yourself. `--resume <session>`
continues a persisted JSONL session, `--json` emits newline-delimited events,
and the `explain`, `edit`, and `implement` modes make increasing operational
permissions explicit. Deterministic fake-provider coverage is available with:

```bash
npm test -- projects/my-pi/test/cli.test.ts projects/my-pi/test/coding-agent.test.ts
```

## Safety Boundary

This repository demonstrates safety boundaries; it is not a container sandbox
or a production security product. The final agent rejects workspace escapes,
sensitive files, dangerous Git mutations, and unapproved operations, but a
real deployment still needs OS-level isolation, least-privilege credentials,
auditing, resource limits, and human review. The agent never automatically
commits, pushes, resets, or discards pre-existing Git changes.

## References

- [Pi](https://github.com/earendil-works/pi), the upstream project whose
  package boundaries provide architectural reference points.
- [claw0](https://github.com/shareAI-lab/claw0), a reference for progressive
  learning sections; this repository maps the teaching shape without copying
  its implementation.
- [`references/pi-source-map.md`](references/pi-source-map.md), Pi package and
  source-entry map.
- [`references/openclaw-concept-map.md`](references/openclaw-concept-map.md),
  conceptual mapping to OpenClaw-style runtime concerns.
- [`references/glossary.md`](references/glossary.md), bilingual terminology.

## Contributing

Keep each chapter runnable without a key, deterministic in tests, and focused
on one boundary. Add or update tests with behavior changes, run `npm run
check`, `npm test`, `npm run smoke`, and `npm run docs:smoke`, and do not add
credentials, session data, dependency caches, or generated output. Keep
upstream links and version claims tied to the referenced release.

See [`README.zh.md`](README.zh.md) for the primary Chinese guide.
