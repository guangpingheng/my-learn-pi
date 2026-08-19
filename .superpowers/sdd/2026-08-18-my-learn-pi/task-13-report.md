# Task 13 Implementation Report

Date: 2026-08-19
Scope: Final-agent tools, workspace safety, approvals, snapshots, Git awareness, and the project Pi TUI adapter.

## Delivered

- Guarded final-agent tools for bounded reads, atomic writes, structured line patches, ignored-directory listing, literal search, non-shell command execution, and read-only Git status/diff/log.
- Workspace path normalization with traversal, absolute-path, symlink, sensitive-file, and invalid-target rejection.
- Default ignore rules for Git metadata, dependency/build/cache directories, and credential/environment material.
- In-memory initial snapshots with SHA-256 file state and added/modified/deleted diffs.
- Approval modes `safe`, `auto-edit`, and `full-auto`, combined with `explain`, `edit`, and `implement` run-mode restrictions.
- Terminal confirmation that returns false in non-interactive environments and therefore fails closed.
- Default `createApp` composition now registers the final tools and uses the configured approval policy without affecting injectable Task 12 test boundaries.
- Project-owned official `@earendil-works/pi-tui` adapter with stream-event rendering, approval/progress/diff/final-result rendering, prompt handling, Ctrl-C cancellation, external abort handling, and idempotent close.
- Deterministic security, approval, snapshot, command, and TUI adapter tests using temporary workspaces and a mocked official TUI package.

## Security Decisions

- Side-effect tools reject execution when no approval context is present.
- `full-auto` never bypasses workspace guards or dangerous-command rejection.
- Commands are parsed into argv and spawned with `shell: false`; shell metacharacters and destructive Git/filesystem operations are rejected.
- Command output is capped, timeouts send SIGTERM followed by SIGKILL, and cancellation propagates to the child process.
- Writes use a same-directory temporary file, sync, mode preservation, and atomic rename.
- Git tools only invoke status, diff, and log; they never commit, push, reset, restore, clean, or discard changes.

## Verification

All commands were run in `/Users/likunming/workspaces/ai/others/learn-pi/.worktrees/my-learn-pi-implementation` without API keys or network access.

`npm test -- projects/my-pi/test/security.test.ts projects/my-pi/test/approval.test.ts projects/my-pi/test/tui-adapter.test.ts`

```text
Test Files  3 passed (3)
Tests  10 passed (10)
```

`npm run check`

```text
tsc --noEmit
eslint .
Checking formatting...
All matched files use Prettier code style!
```

`npm test`

```text
Test Files  15 passed (15)
Tests  126 passed (126)
```

`npm run s11 -- --help` printed the S11 usage text without credentials or network access.

## Self-Review

- The final tools do not import any chapter implementation; the only official Pi TUI import in `projects/my-pi/src` is the adapter file.
- Read, list, search, snapshot, and Git operations are bounded and read-only; mutation tools require explicit approval.
- Snapshot diffs compare only the paths captured by the snapshot and do not mutate the worktree.
- Tool results retain Task 12-compatible `content`/`isError` fields and add bounded structured fields plus request/session audit metadata.
- Existing S09, S10, and Task 12 tests remain green.
- No CLI entrypoint was added because Task 14 owns CLI parsing and process exit behavior; the adapter is ready for that composition.

## Concerns

- Workspace guards are application-level protections, not a container or OS sandbox; an already-running process retains the host's permissions.
- The project TUI adapter is mounted explicitly by its caller rather than automatically by `createApp`, avoiding terminal side effects in noninteractive and test runs.
- No live-provider smoke test was run by design.

## Review Fix Verification

Date: 2026-08-19

Focused review regression command:

`npm test -- projects/my-pi/test/security.test.ts projects/my-pi/test/approval.test.ts projects/my-pi/test/tui-adapter.test.ts projects/my-pi/test/application-events.test.ts`

```text
Test Files  4 passed (4)
Tests  22 passed (22)
```

Full test command:

`npm test`

```text
Test Files  16 passed (16)
Tests  138 passed (138)
```

Static verification command:

`npm run check`

```text
tsc --noEmit
eslint .
Checking formatting...
All matched files use Prettier code style!
```

S11 smoke command:

`npm run s11 -- --help`

```text
S11 Production-Oriented Coding Agent
```

## Review Fix Self-Review

- Full-auto command execution now has an explicit exact-argv policy: only allowlisted `npm` project checks and read-only Git forms run; Node interpreters, absolute or alternate executable paths, shell syntax, extra npm arguments, alternate Git roots, and non-read-only Git forms fail before spawn.
- Unknown approval operation kinds and prefixes, including malformed runtime values, return false without prompting.
- `.git` and Git credential metadata are rejected by the shared guard for reads, writes, search, and snapshots; default traversal also ignores them.
- Filesystem consumers revalidate immediately before use and use `O_NOFOLLOW` for file reads. The guard-boundary regression covers a file swapped to a symlink between inspection and final read. Residual concurrent parent-directory rename races remain an application-level limitation and require an OS sandbox to eliminate.
- Search and snapshot operations enforce aggregate byte limits and AbortSignal checks. Explicit snapshot paths absent at capture are represented as deleted without falsely marking existing directory roots such as `.` as deleted.
- Git status, diff, and log support bounded output, timeout termination, and AbortSignal cancellation.
- The application accepts an injected approval prompter, and the Pi TUI handle implements that prompter boundary. Approval request/result, tool progress, diff summary, and final-result events are emitted through the agent-to-TUI event path and covered by deterministic tests.
- No auto commit, push, reset, delete, or discard operation was added.

## Review Fix Concerns

- Workspace checks are still application-level protections; they are not a container or OS sandbox, and TOCTOU races after the final check cannot be fully removed in this architecture.
- Allowlisted `npm` checks execute the workspace package's own scripts; the command policy constrains the argv and does not sandbox script contents.
- No live-provider or interactive terminal smoke test was run by design.

## Final Verification

Focused tests:

`npm test -- projects/my-pi/test/security.test.ts projects/my-pi/test/approval.test.ts projects/my-pi/test/tui-adapter.test.ts`

```text
> my-learn-pi@0.1.0 test
> vitest run projects/my-pi/test/security.test.ts projects/my-pi/test/approval.test.ts projects/my-pi/test/tui-adapter.test.ts


 RUN  v3.2.7 /Users/likunming/workspaces/ai/others/learn-pi/.worktrees/my-learn-pi-implementation

 ✓ projects/my-pi/test/tui-adapter.test.ts (3 tests) 6ms
 ✓ projects/my-pi/test/approval.test.ts (4 tests) 9ms
 ✓ projects/my-pi/test/security.test.ts (15 tests) 289ms

 Test Files  3 passed (3)
      Tests  22 passed (22)
   Start at  08:04:10
   Duration  1.10s (transform 343ms, setup 0ms, collect 498ms, tests 304ms, environment 1ms, prepare 460ms)
```

Full tests:

`npm test`

```text
> my-learn-pi@0.1.0 test
> vitest run


 RUN  v3.2.7 /Users/likunming/workspaces/ai/others/learn-pi/.worktrees/my-learn-pi-implementation

 ✓ test/s03-tool-use.test.ts (15 tests) 14ms
 ✓ projects/my-pi/test/application-events.test.ts (1 test) 276ms
 ✓ test/s09-pi-tui-events.test.ts (4 tests) 813ms
   ✓ S09 Pi TUI adapter > flushes final output before closing a piped S09 process  807ms
 ✓ projects/my-pi/test/approval.test.ts (4 tests) 19ms
 ✓ projects/my-pi/test/security.test.ts (15 tests) 657ms
 ✓ test/s04-sessions.test.ts (15 tests) 959ms
   ✓ S04 JSONL session store > serializes appends from independent stores targeting the same session  359ms
 ✓ test/s02-openai-compatible.test.ts (8 tests) 45ms
 ✓ test/s07-extensions.test.ts (7 tests) 14ms
 ✓ test/s10-resilience.test.ts (20 tests) 62ms
 ✓ test/s05-context-management.test.ts (7 tests) 5ms
 ✓ test/s08-minimal-tui.test.ts (5 tests) 6ms
 ✓ projects/my-pi/test/coding-agent.test.ts (9 tests) 1424ms
   ✓ my-pi coding agent > closes the inspect-edit-test-repair loop and persists every published event  534ms
 ✓ test/s01-agent-loop.test.ts (8 tests) 9ms
 ✓ test/foundation.test.ts (5 tests) 7ms
 ✓ projects/my-pi/test/tui-adapter.test.ts (3 tests) 6ms
 ✓ test/s06-coding-tools.test.ts (13 tests) 3066ms
   ✓ S06 file tools > reports traversal truncation when an uninspected file may contain a match  2484ms

 Test Files  16 passed (16)
      Tests  139 passed (139)
   Start at  08:03:59
   Duration  4.04s (transform 1.96s, setup 0ms, collect 4.36s, tests 7.38s, environment 3ms, prepare 2.26s)
```

Typecheck:

`npm run typecheck`

```text
> my-learn-pi@0.1.0 typecheck
> tsc --noEmit
```

Lint:

`npm run lint`

```text
> my-learn-pi@0.1.0 lint
> eslint .
```

Format:

`npm run format:check`

```text
> my-learn-pi@0.1.0 format:check
> prettier --check "**/*.{json,mjs,ts,tsx}"

Checking formatting...
All matched files use Prettier code style!
```

S11 smoke:

`npm run s11 -- --help`

```text
> my-learn-pi@0.1.0 s11
> tsx sessions/zh/s11-production-coding-agent/main.ts --help

S11 Production-Oriented Coding Agent

用法:
  npm run s11 -- --help

本章展示 projects/my-pi 的生产导向核心：配置解析、会话事件持久化、
计划上下文、有限任务循环、工具注册边界、测试反馈修复和结构化总结。
最终工具、审批和 TUI 组合在 Task 13 注入，不在本章隐藏实现。
```

The first parallel full-suite attempt hit the pre-existing S06 traversal test's 5-second timeout under concurrent verification load; its focused rerun passed, and the subsequent isolated full-suite run passed.
