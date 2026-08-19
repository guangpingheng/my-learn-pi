# OpenClaw Concept Map

This is a conceptual map, not a claim that this repository is OpenClaw code.
The teaching sequence takes inspiration from the progressive sections in
[claw0](https://github.com/shareAI-lab/claw0), but every implementation here is
original and intentionally smaller.

## Progressive Sections

| Learning idea | This repository | Boundary to notice |
| --- | --- | --- |
| Start with one feedback loop | S01 Agent Loop | Model output becomes the next input only through explicit state |
| Add a transport boundary | S02 provider and SSE | HTTP/protocol code does not execute tools |
| Turn intent into capabilities | S03 Tool Registry | Names and schemas are separate from handlers |
| Make work resumable | S04 JSONL sessions | Events are append-only and replayable |
| Keep context bounded | S05 compaction | Context recovery is distinct from network retry |
| Give the agent local abilities | S06 coding tools | Workspace and sensitive-path guards own side effects |
| Make behavior replaceable | S07 extensions | Hooks observe lifecycle without entering the core loop |
| Make events visible | S08 and S09 TUI chapters | UI consumes events; it does not become the agent |
| Make failure explicit | S10 resilience | Retry, timeout, budget, and serialization have named policies |
| Compose a usable local product | S11 my-pi | Approvals and Git safety remain application boundaries |

## What Is Mapped

OpenClaw-style discussions commonly bring together a runtime loop, tools,
sessions, extensions, user-facing surfaces, and operational safeguards. The
map above uses those as questions for a learner:

- Where does state live, and can it be replayed?
- Which component is allowed to cause a side effect?
- How does a user observe, cancel, or approve an operation?
- Which failures are safe to retry, and which must stop?
- What is an application boundary versus an operating-system security boundary?

The answers in this repository are teaching answers, not a compatibility claim
or a reimplementation of OpenClaw internals. Compare the concepts with the
upstream [OpenClaw project](https://github.com/openclaw/openclaw) and the
[claw0 repository](https://github.com/shareAI-lab/claw0), then read the local
tests to see the deliberately narrower contracts.

## Anti-Copying Boundary

No source file is copied from Pi, OpenClaw, or claw0. Names in this document
are navigation and vocabulary only. The local implementations use shared
`Message` and `StreamEvent` types, fake providers, and chapter-local adapters so
that a learner can replace each piece without importing an upstream runtime.
