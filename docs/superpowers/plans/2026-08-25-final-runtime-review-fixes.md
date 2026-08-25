# Final Runtime Review Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the final S12-S14 runtime review findings without changing historical S01-S10 behavior.

**Architecture:** Keep `createApp` and legacy `SessionHandle` behavior as the compatibility path. `createRuntimeApp`, runtime session configuration, S11, and S14 use the runtime session manager, tool executor, usage tracker, and resource host as their single sources of truth. Harden lifecycle boundaries with cancellation, atomic reload, bounded transport output, deterministic resource roots, and cycle-aware redaction.

**Tech Stack:** TypeScript, Node.js 22.19+, Vitest, native promises/AbortController, strict JSONL.

## Global Constraints

- Preserve S01-S10 source and behavior.
- Runtime defaults must not discover the real home resource tree unless explicitly opted in.
- Tests require no API key, network, Docker, or external MCP.
- Preserve approval, write ordering, source-order persistence, and out-of-band abort priority.
- Append the final review report and commit all intended changes; do not push.

### Task 1: Runtime loop integration

**Files:** `projects/my-pi/src/app.ts`, `projects/my-pi/src/agent/task-loop.ts`, `projects/my-pi/src/session/session-manager.ts`, `src/pi-runtime/providers/usage.ts`, `src/pi-runtime/transport/sdk.ts`, runtime integration tests.

- [ ] Add failing tests proving runtime app resume uses one runtime session tree, eligible reads use `ToolExecutor` through `TaskLoop`, provider usage updates reach SDK state, and legacy `createApp` remains unchanged.
- [ ] Add explicit runtime dependencies to the task loop/application and adapt runtime entries/events to the existing `SessionHandle` callbacks.
- [ ] Wire provider response usage events into `UsageTracker`, expose redacted summary state, and use runtime session configuration for SDK resume.
- [ ] Run focused runtime integration tests and legacy application tests.

### Task 2: Resource and extension lifecycle

**Files:** `src/pi-runtime/resources/resource-loader.ts`, `src/pi-runtime/resources/extension-host.ts`, resource/extension tests, S13 lesson fixtures.

- [ ] Add failing tests for trusted-to-never reload, in-flight close, and custom UI timeout cancellation.
- [ ] Build the new extension host before publishing the new resource index; close/abort the old host and reject stale execution.
- [ ] Track in-flight host operations and cancel/await them during close; make UI timeout abort the handler when its interface supports a signal.
- [ ] Run focused resource and extension tests.

### Task 3: Determinism, redaction, cancellation, and transport

**Files:** `resource-loader.ts`, `usage.ts`, `parallel-batch.ts`, `rpc-server.ts`, `json-events.ts`, `session-manager.ts`, affected tests.

- [ ] Add failing cyclic/free-form secret, timeout side-effect, early consumer cancellation, bounded output, and blank-line codec tests.
- [ ] Default resource roots to explicit temporary/global roots and require opt-in for home discovery; use the strict JSONL decoder in the legacy adapter.
- [ ] Make redaction cycle-aware and redact bearer/token-shaped string leaves; abort timed-out handlers and clean listeners/tasks.
- [ ] Implement bounded output draining/queueing while preserving abort priority.
- [ ] Run all affected focused tests.

### Task 4: Verification and report

- [ ] Run focused affected tests, full suite, typecheck, lint, format, smoke, docs smoke, S11-S14 defaults, and diff checks.
- [ ] Append detailed findings, fixes, test commands/results, compatibility, and concerns to `.superpowers/sdd/2026-08-20-pi-runtime-coverage/task-13-report.md`.
- [ ] Inspect status/diff/log, stage only intended files, and commit with a concise fix message.
