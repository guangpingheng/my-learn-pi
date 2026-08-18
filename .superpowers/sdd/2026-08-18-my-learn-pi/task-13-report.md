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
