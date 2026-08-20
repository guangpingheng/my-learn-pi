export const v1LinearSession = [
  {
    type: "session",
    version: 1,
    id: "fixture-v1",
    timestamp: "2026-08-20T00:00:00.000Z",
    cwd: "/fixture/project",
  },
  {
    type: "message",
    timestamp: "2026-08-20T00:00:01.000Z",
    message: { role: "user", content: "first", timestamp: 1 },
  },
  {
    type: "message",
    timestamp: "2026-08-20T00:00:02.000Z",
    message: { role: "user", content: "second", timestamp: 2 },
  },
] as const;

export const v2TreeSession = [
  {
    type: "session",
    version: 2,
    id: "fixture-v2",
    timestamp: "2026-08-20T00:00:00.000Z",
    cwd: "/fixture/project",
  },
  {
    type: "message",
    id: "root-1",
    parentId: null,
    timestamp: "2026-08-20T00:00:01.000Z",
    message: { role: "user", content: "root", timestamp: 1 },
  },
  {
    type: "message",
    id: "child-1",
    parentId: "root-1",
    timestamp: "2026-08-20T00:00:02.000Z",
    message: { role: "user", content: "child", timestamp: 2 },
  },
] as const;

export const v3CustomSession = [
  {
    type: "session",
    version: 3,
    id: "fixture-v3",
    timestamp: "2026-08-20T00:00:00.000Z",
    cwd: "/fixture/project",
  },
  {
    type: "custom",
    id: "custom-1",
    parentId: null,
    timestamp: "2026-08-20T00:00:01.000Z",
    customType: "fixture.custom",
    data: { enabled: true },
  },
] as const;

export const compactionRetainedTailSession = [
  {
    type: "session",
    version: 3,
    id: "fixture-compaction",
    timestamp: "2026-08-20T00:00:00.000Z",
    cwd: "/fixture/project",
  },
  {
    type: "compaction",
    id: "compact-1",
    parentId: null,
    timestamp: "2026-08-20T00:00:01.000Z",
    summary: "earlier context",
    firstKeptEntryId: "message-2",
    tokensBefore: 500,
    retainedTail: [{ role: "user", content: "retained", timestamp: 2 }],
  },
] as const;

export const malformedEntry = {
  type: "message",
  id: "malformed-1",
  parentId: null,
  timestamp: "2026-08-20T00:00:00.000Z",
};
