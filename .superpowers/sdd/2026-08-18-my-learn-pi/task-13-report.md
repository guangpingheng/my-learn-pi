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
