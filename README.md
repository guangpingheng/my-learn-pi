# my-learn-pi

`my-learn-pi` is an independent TypeScript learning repository for building a
local coding agent from first principles. It follows eleven runnable chapters:
the first chapters establish an agent loop and model protocol, while S11
composes tools, sessions, approvals, resilience, and a Pi TUI adapter.

This is a learning implementation, not official Pi code. It does not copy Pi
or claw0 source code. The examples are deliberately small so that each
boundary can be read, tested, and changed in isolation.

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

Run a chapter's deterministic example with the command without `--help`.
Chapter tests are named `test/s01-...test.ts` through `test/s10-...test.ts`;
S11 integration tests live under `projects/my-pi/test`.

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
