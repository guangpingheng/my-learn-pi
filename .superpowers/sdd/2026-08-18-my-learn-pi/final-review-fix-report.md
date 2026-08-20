# Final Review Fix Report

Date: 2026-08-19
Scope: Final review fix wave for findings 1-12 against `f2d6df2..a6f035f`.

Implementation commit: `33e9ac8` (`fix: close final review findings`).

## Fixes

1. S11 now prepares every model request through the existing S05 `ContextManager`, emits a compaction status event, and uses the existing S10 classifier/retry helper for transient provider failures. `final-review.test.ts` covers a transient retry and long-history compaction.
2. Cancellation is checked before approval, after approval, immediately before file rename/patch write, and immediately before command spawn. The task loop discards tool results after cancellation, and resilience attaches settlement handlers to underlying rejected operations.
3. `SessionManager` now persists application audit records, including approval request/result events and tool audit events. Recovery exposes them through `auditEvents`.
4. `SnapshotStore` is composed into the default app and task loop. The final application event reports concrete added, modified, and deleted paths rather than a generic mutation message.
5. The CLI accepts an interactive no-task invocation, prompts through the Pi TUI, runs multiple rounds on one session, and resumes subsequent rounds. Noninteractive task and `--resume` modes remain available.
6. Final-agent extension hooks now emit typed before/after model and before/after tool events, including success, error, and cancelled outcomes.
7. `resolveConfig` loads the documented workspace-root `my-pi.config.json`; CLI, environment, project file, and defaults are resolved in that order. The CLI path is covered with a temporary project config.
8. Workspace guards and traversal ignores now cover `config.env`, `.npmrc`, certificate files, provider credential names, service-account names, and existing credential patterns. Tests cover direct read and direct search rejection.
9. `apply_patch` enforces operation count, per-replacement bytes, replacement aggregate bytes, and final-file bytes before approval or writing.
10. The final tool registry validates supported schemas, required fields, additional properties, value types, malformed JSON calls, and duplicate registration.
11. S01, S04, and S11 run deterministic credential-free examples by default while retaining `--help`. Documentation smoke executes and checks all three markers.
12. Task 17's release report is updated after the fix commit to identify the final implementation commit.

## Verification

All commands ran in the isolated implementation worktree with no API key and no network dependency.

- `npm run check`: passed typecheck, lint, and Prettier.
- `npm test`: 19 test files passed, 162 tests passed.
- `npm run smoke`: passed typecheck and the same 162-test no-key suite.
- `npm run docs:smoke`: passed 11 chapters, command references, tracked-file hygiene, and S01/S04/S11 default example execution.
- Focused review/security tests: 24 tests passed.
- `npm run fixture:test`: intentionally failed as documented; the unmodified fixture returned `hello,-typescript!-2026` instead of `hello-typescript-2026`.

## Concerns

- Resilience cannot forcibly terminate arbitrary non-cooperative JavaScript after returning on timeout; it propagates abort and safely settles observable promise rejection, but OS-level process isolation remains out of scope.
- Workspace protections remain application-level checks and are not a container or OS sandbox.
- The interactive REPL still requires a configured real provider; deterministic no-key coverage uses the direct chapter examples and fake-provider tests.
- No live-provider smoke test or GitHub push was performed in this fix wave.

## Follow-up Blocker Fix

Date: 2026-08-20

Interactive `--resume` could accept a second task while `CodingAgent` recovered only the prior message history. The agent now appends and persists a non-blank resumed task before the model request, while initial runs and resume-without-new-task runs retain their existing behavior.

The regression uses the real `createApp`/`CodingAgent`, scripted provider, and JSONL session path. It verifies the initial task, resumed second task, no-task resume request context, and persisted user-message history.

Follow-up verification:

- Focused resume regression: passed.
- `npm run check`: passed typecheck, lint, and Prettier.
- `npm test`: 19 test files passed, 163 tests passed.
- `npm run smoke`: passed typecheck and the same 163-test no-key suite.
- `npm run docs:smoke`: passed 11 chapters, command references, tracked-file hygiene, and S01/S04/S11 default example execution.
