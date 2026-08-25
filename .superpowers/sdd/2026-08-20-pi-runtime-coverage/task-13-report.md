# Task 13 Report

## Status

Final audit completed for the S12-S14 enhancement. No runtime, lesson,
documentation, dependency, or historical S01-S11 fix was required. The
explicit no-push instruction was followed.

## Audit Scope

- Audited the S12-S14 runtime modules, S11-S14 lesson entrypoints and READMEs,
  root READMEs, source map, glossary, scripts, tests, package metadata, lockfile,
  and CI workflow.
- Checked for stale chapter/count claims, missing exports, secret/session/cache/
  build artifacts, dependency and version drift, source-map pinning, test
  determinism, S01-S11 regression, and release-command consistency.
- Reviewed the full branch range `f906ced..HEAD` and the clean post-verification
  worktree.

## Files Changed

- Added `.superpowers/sdd/2026-08-20-pi-runtime-coverage/task-13-report.md`.
- No runtime, lesson, documentation, dependency, test, or CI source was changed.

## Exact Commands and Results

- `git status --short --branch`: clean `feature/my-learn-pi`, ahead of
  `origin/main` by 35 commits.
- `git diff --check`: passed.
- `git log --oneline -20`: inspected; current tip before this report was
  `e255d93 docs: close task 12 review findings`.
- `git ls-remote --heads origin`: returned only
  `551e61bb9be519bb113b39c4b5684aa63942a61c refs/heads/main`; no feature branch
  exists remotely and no push was performed.
- `git diff --stat f906ced..HEAD && git diff --check f906ced..HEAD`: passed;
  78 files changed in the completed S12-S14 enhancement, with no whitespace
  errors.
- Tracked artifact audit with `git ls-files`: 192 tracked files; no tracked
  `.env`, auth store, session data, `node_modules`, `npm-cache`, `dist`,
  `coverage`, private-key file, database, or log artifact. `.env.example` is the
  documented empty template.
- `git check-ignore` probes for `.env`, `node_modules/`, `coverage/`, `dist/`,
  `sessions-data/`, `.my-pi/`, `.local/`, `output/`, `tmp/`,
  `node-compile-cache/`, and `tsx-test/`: all ignored.
- Tracked secret-pattern scans: no private key, provider token, or credential
  was found. README examples use explicit replacement placeholders; S14 and
  redaction tests use deterministic in-memory fixture values only.
- `npm ci --dry-run --ignore-scripts`: passed, up to date.
- `npm ls --depth=0`: passed. Installed direct versions satisfy package.json and
  lockfile constraints; `@earendil-works/pi-tui` is exactly `0.84.2`.
- `node --version && npm --version`: `v24.19.0`, `11.17.0`; Node satisfies the
  declared `>=22.19.0` requirement. CI pins Node `22.19.0` consistently.
- `npm run check`: passed typecheck, ESLint, and Prettier format check.
- `npm test`: passed, 33 files and 355 tests.
- `npm run smoke`: passed typecheck and the same 33-file/355-test deterministic
  suite.
- `npm run docs:smoke`: passed, 14 chapters, 124 npm commands, 192 tracked
  files. It also passed source-map, command-reference, secret-pattern, and
  ignored-artifact checks.
- `npm run s11`: passed deterministic walkthrough, including trust, resources,
  tree/compaction recovery, JSON/RPC/SDK, parallel reads, usage, and cleanup.
- `npm run s12`: passed temporary-fixture context, Skills, and Project Trust
  walkthrough.
- `npm run s13`: passed resource/extension walkthrough, no-UI fallback, cleanup,
  and temporary-fixture removal.
- `npm run s14`: passed offline provider/auth, usage/cost, redacted telemetry,
  JSON/RPC/SDK, parallel tools, fake MCP, and container-policy walkthrough.
- `npm run fixture:test`: failed as expected with exit code 1; received
  `hello,-typescript!-2026`, expected `hello-typescript-2026`.
- Post-run `git status --short --branch`, `git diff --check`, and
  `git diff --cached --check`: clean/no whitespace errors before report commit.

## Coverage and Release Consistency

- S12 covers context files, Skills, and Project Trust.
- S13 covers ResourceLoader, prompts, settings, themes, packages, ExtensionHost,
  hooks, tools, commands, UI fallback, trust filtering, and cleanup.
- S14 covers provider/model/auth resolution, usage and cost, redaction,
  JSON/RPC/SDK transport, parallel tools, fake MCP, and container policy
  rendering.
- S11 consumes the public runtime interfaces without changing historical S01-S10
  lesson behavior.
- Root README, Chinese README, lesson READMEs, package scripts, docs smoke, and
  CI agree on 14 chapters and the `check`, `test`, `smoke`, and `docs:smoke`
  commands. The intentionally failing fixture remains separately documented.
- All S12-S14 runtime symbols consumed by lessons/tests are exported from their
  defining modules; typecheck and the complete test suite passed. No barrel
  export was required by the repository's established direct-module API.
- Non-TUI Pi source links use SHA
  `b7bb00b936dbe21b8e160b3e89efdec361846699`; TUI links and the locked package
  use `v0.84.2` / `0.84.2` consistently.

## Residual Manual-Only Boundaries

- Real provider smoke requires user credentials, an explicit model/endpoint,
  and external network access.
- Interactive Pi TUI smoke requires a real terminal and raw-mode lifecycle.
- Docker/OpenShell smoke requires a daemon, image, isolated workspace, and an
  explicit runner.
- External MCP smoke requires a connected and trusted external server.
- These boundaries are intentionally not run by deterministic CI or docs smoke.

## Self-Review Findings

- No stale S12-S14 chapter/count claim was found; the historical S01-S11
  specification's 11-chapter statement remains scoped to that historical plan.
- No missing export, dependency/version mismatch, source-map drift, nondeterminism,
  generated release artifact, or release-command mismatch was found.
- Synthetic credential-looking values are confined to deterministic in-memory
  lesson/test fixtures and are redacted in emitted telemetry; no real or
  token-shaped credential is tracked.
- The only expected non-zero verification is the intentionally broken fixture
  test; it was observed with the documented failure.

## Commit Hash

- `2b7dd4e2dfc99698a10e7a71d7c41edefea4bc5e` (`docs: record task 13 release audit`).
- A follow-up commit records this hash in the report itself.

## Concerns

- `origin` has no remote feature branch, and no push was performed per explicit
  instruction.
- Real provider, interactive TUI, Docker/OpenShell, and external MCP release
  smoke remain manual-only.
- Verification ran on Node `24.19.0`; the CI-pinned Node `22.19.0` path was
  validated by the declared engine, lockfile, and successful no-key checks but
  was not separately executed on a Node 22 host.

## Fix Round 1

This section is authoritative for the post-review audit. The initial audit
above remains as historical record; its pre-fix counts and hashes are not the
release state.

### Fixes

- Renamed tracked credential-shaped deterministic values in the S14 lesson and
  provider, transport, foundation, and redaction tests to unmistakable
  `fixture-value-*` labels. Redaction still exercises credential field names and
  bearer-shaped text, but no static token-like value is retained.
- Removed obsolete assertions naming the old credential-shaped values.
- Added read-only public repository metadata evidence using
  `gh repo view --json nameWithOwner,visibility,isPrivate,defaultBranchRef,url`.
  The result was `{"defaultBranchRef":{"name":"main"},"isPrivate":false,
  "nameWithOwner":"guangpingheng/my-learn-pi","url":"https://github.com/guangpingheng/my-learn-pi","visibility":"PUBLIC"}`.
- Added an explicit S01-S11 behavioral preservation audit using the existing
  historical lesson tests and S11 application tests, rather than relying on
  help output or only lesson defaults.
- No historical lesson implementation was changed. No push was performed.

### Files Changed

- Fix commit `7191829abca99696230e33e9532b75ccd31ab8c2` changed:
  `sessions/zh/s14-integration-runtime/main.ts`,
  `test/foundation.test.ts`, `test/s02-openai-compatible.test.ts`,
  `test/s12-s14-docs-smoke.test.ts`, `test/s14-provider-runtime.test.ts`,
  and `test/s14-transport.test.ts`.
- This appended section changes only this report file in the following
  report-only commit.

### Exact Verification

- `npm test -- test/foundation.test.ts test/s02-openai-compatible.test.ts test/s12-s14-docs-smoke.test.ts test/s14-provider-runtime.test.ts test/s14-transport.test.ts`: 5 files and 48 tests passed.
- `npm test -- test/s01-agent-loop.test.ts test/s02-openai-compatible.test.ts test/s03-tool-use.test.ts test/s04-sessions.test.ts test/s05-context-management.test.ts test/s06-coding-tools.test.ts test/s07-extensions.test.ts test/s08-minimal-tui.test.ts test/s09-pi-tui-events.test.ts test/s10-resilience.test.ts projects/my-pi/test/application-events.test.ts projects/my-pi/test/approval.test.ts projects/my-pi/test/cli.test.ts projects/my-pi/test/coding-agent.test.ts projects/my-pi/test/final-review.test.ts projects/my-pi/test/security.test.ts projects/my-pi/test/tui-adapter.test.ts`: 17 files and 157 tests passed.
- S01-S11 preservation coverage was behavioral: S01 loop/cancellation, S02 SSE/provider mapping, S03 schemas and tool dispatch, S04 persistence/recovery, S05 compaction, S06 guarded tools, S07 extension lifecycle, S08 rendering, S09 Pi TUI event mapping, S10 resilience, and S11 CLI/coding-agent approvals, repair loop, sessions, snapshots, and final-review behavior.
- `npm run check`: passed typecheck, ESLint, and Prettier.
- `npm test`: 33 files and 355 tests passed.
- `npm run smoke`: typecheck plus 33 files and 355 tests passed.
- `npm run docs:smoke`: passed, 14 chapters, 124 npm commands, 193 tracked files.
- `npm run s11`: passed with `Trust: blocked-skills=0 trusted-skills=1`, `Compaction: retained-tail=retained tail`, `SDK: events=5 RPC: responses=6`, and `Final diff: files=0 Usage: input=8 output=4 Audit: events=4`.
- `npm run s12`: passed context-file, Skills, and Project Trust fixture walkthrough.
- `npm run s13`: passed resource/extension discovery, trust transitions, no-UI fallback, cleanup, and fixture removal.
- `npm run s14`: passed provider/auth, usage, redaction, JSON/RPC/SDK, parallel reads, fake MCP, and container policy markers; telemetry emitted `{"apiKey":"[REDACTED]","label":"fixture"}`.
- `npm run fixture:test`: failed as expected with exit code 1; received `hello,-typescript!-2026`, expected `hello-typescript-2026`.
- `npm ci --dry-run --ignore-scripts`: passed, up to date.
- `npm ls --depth=0`: passed; direct versions include `@earendil-works/pi-tui@0.84.2`, `typescript@5.9.3`, and `vitest@3.2.7`.
- `git diff --check` and `git diff --cached --check`: passed with no whitespace errors.
- `git rev-list --count origin/main..HEAD`: `38` before the report-only commit.
- `git ls-files | wc -l`: `193`.
- Tracked secret scan: no private key, provider token, or token-shaped credential found. The only artifact-pattern match is the intentional empty `.env.example` template.
- `git ls-remote --heads origin`: returned only `551e61bb9be519bb113b39c4b5684aa63942a61c refs/heads/main`.
- `gh repo view --json nameWithOwner,visibility,isPrivate,defaultBranchRef,url`: confirmed the public repository metadata above. This is read-only metadata verification, not push verification.

### Manual Boundaries and Concerns

- Real provider, interactive Pi TUI, Docker/OpenShell, and external MCP smoke
  remain manual-only because they require credentials, a terminal, host
  infrastructure, or an external trusted server.
- `origin` has no feature branch; the controller must perform the eventual push
  after review approval. No push is claimed here.
- Verification ran on Node `24.19.0`; CI remains pinned to Node `22.19.0`.

### Fix Round 1 Commits

- `7191829abca99696230e33e9532b75ccd31ab8c2` — `fix: close task 13 credential audit findings`.
- The appended report is committed separately after this audit; its hash is
  returned with the task status so the report does not claim a push or a
  pre-review remote state.

### Final Credential-Shape Cleanup

- A final tracked-fixture scan found an environment-marker fixture and two
  literal fixture contents in the S06 security-path test. The sensitive path
  names remain intentional assertions; the contents are now non-credential
  fixture labels.
- Commit: `35887f5` (`fix: remove credential-shaped audit fixture`).
- `npm test -- test/s06-coding-tools.test.ts`: 13 tests passed.

### Final Verification After All Fix Commits

- `npm run check`: passed typecheck, ESLint, and Prettier.
- `npm test`: 33 files and 355 tests passed.
- `npm run smoke`: typecheck plus 33 files and 355 tests passed.
- `npm run docs:smoke`: passed, 14 chapters, 124 npm commands, 193 tracked files.
- `npm run s11`: passed trust, compaction, transport, parallel-read, usage, and audit markers.
- `npm run s12`: passed context, Skills, and Project Trust fixture behavior.
- `npm run s13`: passed resources, extensions, trust transitions, cleanup, and fixture removal.
- `npm run s14`: passed offline provider/auth, redacted telemetry, transports, parallel tools, fake MCP, and container policy markers.
- `npm run fixture:test`: failed as expected with exit code 1; received `hello,-typescript!-2026`, expected `hello-typescript-2026`.
- `git diff --check` and `git diff --cached --check`: passed with no whitespace errors.
- Final pre-report state: `git rev-parse HEAD` was
  `35887f5` and `git rev-list --count origin/main..HEAD` was `40`; tracked-file
  count was `193`. The report append is a separate local report commit.

## Fix Round 2

- Removed the credential-shaped environment-marker literal from this report;
  the report now describes the fixture without embedding a fake credential.
- The current final local code/report baseline before this fix is
  `4da3e65d069b9bdd15e32be6f62f93f4d82a6bb8`, with branch distance `41` from
  `origin/main` and `193` tracked files. The Fix Round 2 commit that appends
  this section is the next local commit; no push is claimed.
- Tracked credential-pattern scan for provider tokens, private keys, and
  environment-marker values: no matches.
- `git status --short --branch`, `git diff --check`, `git rev-parse HEAD`,
  `git rev-list --count origin/main..HEAD`, and `git ls-files | wc -l`: clean
  baseline; `4da3e65d069b9bdd15e32be6f62f93f4d82a6bb8`; `41`; `193`.

### Fix Round 2 Verification

- `git grep -n -I -E` for the tracked environment-marker, provider-token, and
  private-key patterns: no output/no matches.
- `git diff --check`: passed.
- `npm run check`: passed typecheck, ESLint, and Prettier.
- `npm test`: 33 files and 355 tests passed.
- `npm run smoke`: typecheck plus 33 files and 355 tests passed.
- `npm run docs:smoke`: passed, 14 chapters, 124 npm commands, 193 tracked files.
- No runtime or lesson behavior changed in Fix Round 2; the S11-S14 defaults,
  expected fixture failure, and S01-S11 behavioral audit remain covered by the
  exact post-fix results recorded above.
- The Fix Round 2 report correction is committed locally; no push was performed.

## Fix Round 4 Repository State

- Audit snapshot: parent commit `1ee49a365076272b897fac7d73c38739e4467055`,
  with `43` commits ahead of `origin/main` and `193` tracked files. This is the
  exact tree audited by this report-only correction.
- No runtime, lesson, test, dependency, or other source changes occurred after
  that audit snapshot; Fix Round 4 changes this report only.
- The report-only commit is created directly on that snapshot, so it advances
  `HEAD` by exactly one commit. Its post-commit state is therefore `44` commits
  ahead of `origin/main` with `193` tracked files. This report-only commit is
  the final local release commit before the controller performs the push.
- The report commit's hash is returned with the task result rather than embedded
  here: embedding it would require another report commit and would make the
  recorded `HEAD` self-referential again. The stable identity is “the single
  report-only commit immediately after audit snapshot
  `1ee49a365076272b897fac7d73c38739e4467055`.”
- Quick report consistency scan: audit snapshot hash, `43` pre-commit ahead,
  `44` post-commit ahead, and `193` tracked-file markers are present.
- Quick no-fake-credential scan using tracked provider-token, private-key, and
  environment-marker patterns: no output/no matches.
- `git diff --check`: passed with no whitespace errors.
- No push was performed.

## Final Review Fix Wave

### Scope and Compatibility

This wave closes the final whole-branch review findings while preserving the
legacy S01-S10/default application path. `createApp` and the legacy session
manager remain unchanged by default. `createRuntimeApp`, runtime session
configuration, S11, and S14 now opt into the Runtime-owned session, tool, usage,
resource, and transport boundaries.

### Findings Closed

1. Runtime session integration: added a Runtime-backed `SessionHandle` adapter,
   explicit runtime session factory wiring, runtime SDK resume, and integration
   coverage proving application runs persist tree entries in the Runtime source
   rather than the legacy JSONL adapter. Context compaction now emits a Runtime
   compaction checkpoint through the same handle, and S11 audit recovery now
   reads the Runtime session as well.
2. Parallel tools: wired `ToolExecutor` into `TaskLoop` for eligible read-only
   calls. Read calls run through the read lane, approvals and registry guards
   remain in each call, writes retain the legacy serial path, and final tool
   messages/results are persisted in source order.
3. Usage: provider `usage` stream events now record through the injected
   `UsageTracker` with unique request ids. RuntimeApp and SDK state expose the
   current redacted-safe usage summary.
4. Resource reload: `ResourceLoader` can attach and rebuild the application
   ExtensionHost before publishing a replacement index. Trust transitions close
   old commands and prevent stale extension execution.
5. Deterministic roots: ResourceLoader and ContextFileLoader no longer default
   to the real home resource tree. Home discovery requires explicit opt-in or
   an explicit root; S12-S14 defaults remain temporary/offline.
6. Redaction: telemetry and JSON redaction now track active object cycles,
   serialize circular references as `[Circular]`, and redact bearer-, token-,
   and key-shaped secrets embedded in ordinary strings.
7. Tool cancellation: each parallel call has its own abort controller;
   deadlines and parent cancellation signal handlers, early async-iterator
   closure aborts active work, and disposed consumers stop receiving queued
   events.
8. Output backpressure: CLI RPC responses use a bounded in-flight set and a
   drain-aware serialized writer. Abort requests bypass the normal RPC request
   queue, while JSON CLI events use the same bounded writer.
9. Extension cleanup: ExtensionHost tracks active controllers, aborts and
   awaits in-flight operations during close, and custom UI timeout aborts the
   underlying handler through its optional signal.
10. Session codec: the project session adapter now parses through the strict
    JSONL codec, including consistent blank-line and incomplete-tail handling.

### Tests Added or Extended

- Runtime application session source-of-truth, usage propagation, SDK usage
  state, application-level parallel reads, and atomic extension trust reload.
- Extension close cancellation, resource reload cleanup, cyclic/free-form
  redaction, timeout side-effect prevention, and early parallel consumer
  cancellation.
- Existing S01-S10 behavioral coverage was rerun; no S01-S10 implementation
  files were modified.

### Final Verification

- `npm run check`: passed typecheck, ESLint, and Prettier.
- `npm test`: passed 33 files and 364 tests.
- `npm run smoke`: passed typecheck plus the same 33-file/364-test suite.
- `npm run docs:smoke`: passed 14 chapters, 124 npm commands, and 194 tracked
  files.
- `npm run s11`: passed Runtime tree/compaction, trust reload, transport,
  parallel reads, usage, and Runtime audit markers.
- `npm run s12`: passed temporary context, Skills, and noninteractive Trust
  walkthrough.
- `npm run s13`: passed deterministic resources, trust transitions, extension
  lifecycle, no-UI fallback, and cleanup.
- `npm run s14`: passed offline provider/auth, usage/cost, redacted telemetry,
  JSON/RPC/SDK, parallel tools, fake MCP, and container policy walkthrough.
- `git diff --check`: passed with no whitespace errors.

### Remaining Concerns

- Real provider, interactive TUI, Docker/OpenShell, and external MCP remain
  manual-only by design and were not run.
- Verification ran on the available Node 24 host; the repository and CI engine
  floor remains Node `>=22.19.0`, but a separate Node 22 host was not available.
- No push was performed.

## Final Whole-Branch Review Fix: Parallel Batch Cleanup

### Finding

`runParallelBatch` started schedule promises without retaining them. Generator
cleanup aborted the batch at the consumer boundary, but did not wait for queued
lane tasks or their per-call abort-listener cleanup. A signal-ignorant handler
could therefore continue after cancellation or timeout while the executor had
already returned, and late work could outlive the batch lifecycle.

### Fix

- Retained every scheduled task promise and every per-call
  `AbortController`.
- Fan-out cancellation to all registered calls on parent cancellation,
  fail-fast cancellation, and iterator cleanup; queued calls check disposal and
  abort state before dispatching handlers.
- Removed the parent listener before cleanup waits, and awaited
  `Promise.allSettled` for every scheduled task before generator cleanup
  completes.
- Kept source-order persistence and skipped any persistence that begins after
  the batch signal is aborted.
- Added regression coverage for delayed queued-task cleanup, early consumer
  cancellation with a non-cooperative handler, late completion without
  persistence, and parent cancellation during ordered persistence.

### Verification

- Focused tool integration tests: `npm test -- test/s14-tools-integrations.test.ts`;
  23 tests passed.
- Full suite: `npm test`; 33 files and 367 tests passed.
- Typecheck: `npm run typecheck`; passed.
- Lint: `npm run lint`; passed.
- Format: `npm run format:check`; passed.
- Smoke: `npm run smoke`; typecheck plus 33 files and 367 tests passed.
- Documentation smoke: `npm run docs:smoke`; 14 chapters, 124 npm commands,
  and 194 tracked files passed.
- Diff check: `git diff --check`; passed.

### Residual Limitation

JavaScript cannot forcibly terminate a handler that ignores its `AbortSignal`.
The executor waits for all tracked schedule/lifecycle promises and prevents
late results from persistence, but the handler's own signal-ignorant work may
finish later. No push was performed.

## Final Release Snapshot

This section supersedes earlier historical audit-round counts and local commit
descriptions. No earlier section claims a published commit; the controller must
perform the push after review approval.

### Audit Snapshot

- Exact code snapshot before this report-only update:
  `d28f0ed11d9b4167f172cbeaf8fa37b6ef3535cf`.
- Snapshot branch distance: `46` commits ahead of `origin/main`.
- Snapshot tracked-file count: `194`.
- The snapshot includes the final parallel cancellation fix. `runParallelBatch`
  retains scheduled promises and per-call abort controllers, fans out
  cancellation, closes early consumers safely, awaits all scheduled tasks, and
  prevents late persistence. Focused `test/s14-tools-integrations.test.ts`
  coverage is 23 tests.
- No runtime/source changes occur after this snapshot in this task. Only this
  report is changed below.

### Current Verification Matrix

- `npm run check`: passed typecheck, ESLint, and Prettier.
- `npm test`: 33 files and 367 tests passed.
- `npm run smoke`: typecheck plus 33 files and 367 tests passed.
- `npm run docs:smoke`: passed, 14 chapters, 124 npm commands, 194 tracked files.
- `npm run s11`: passed Runtime tree/compaction, trust reload, transport,
  parallel reads, usage, and Runtime audit markers; final audit count was 2.
- `npm run s12`: passed temporary context, Skills, and noninteractive Trust.
- `npm run s13`: passed resources, trust transitions, extension lifecycle, no-UI
  fallback, and cleanup.
- `npm run s14`: passed offline provider/auth, usage/cost, redacted telemetry,
  JSON/RPC/SDK, parallel tools, fake MCP, and container policy.
- `npm run fixture:test`: failed as expected with exit code 1; received
  `hello,-typescript!-2026`, expected `hello-typescript-2026`.

### Report-Only Release Commit

- This report-only commit is created directly on the audit snapshot and is the
  final local release commit before push. It advances the branch distance by
  exactly one to `47` commits ahead of `origin/main`; tracked files remain `194`.
- Its hash is returned with the task result rather than embedded in this file.
  Embedding it would require another report commit and move `HEAD` again. The
  stable identity is “the report-only commit immediately after audit snapshot
  `d28f0ed11d9b4167f172cbeaf8fa37b6ef3535cf`.”
- Manual-only boundaries remain real-provider, interactive TUI, Docker/OpenShell,
  and external MCP smoke. No push was performed.
