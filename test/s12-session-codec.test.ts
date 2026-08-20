import { describe, expect, it } from "vitest";

import {
  decodeLine,
  encodeEntry,
  readSession,
  type SessionDocument,
  type SessionDocumentEntry,
} from "../src/pi-runtime/session/jsonl-codec.js";
import {
  formatSessionInspection,
  migrateSession,
} from "../src/pi-runtime/session/migrations.js";
import type { SessionEntry } from "../src/pi-runtime/protocol/entries.js";
import { v1LinearSession } from "../src/pi-runtime/testing/fixtures.js";

async function* chunks(...values: string[]): AsyncIterable<string> {
  yield* values;
}

const header = {
  type: "session" as const,
  version: 3 as const,
  id: "session-1",
  timestamp: "2026-08-20T00:00:00.000Z",
  cwd: "/fixture/project",
};

const message: SessionEntry = {
  type: "message",
  id: "message-1",
  parentId: null,
  timestamp: "2026-08-20T00:00:01.000Z",
  message: { role: "user", content: "hello", timestamp: 1 },
};

describe("Pi session JSONL codec", () => {
  it("encodes canonical JSON and decodes one LF-delimited record", () => {
    const encoded = encodeEntry(message);

    expect(encoded).toBe(JSON.stringify(message));
    expect(encoded).not.toContain("\n");
    expect(decodeLine(encoded)).toEqual(message);
  });

  it("round-trips JSON string payloads containing Unicode line separators", () => {
    const unicodeMessage: SessionEntry = {
      ...message,
      message: { role: "user", content: "before\u2028middle\u2029after", timestamp: 1 },
    };

    expect(decodeLine(encodeEntry(unicodeMessage))).toEqual(unicodeMessage);
  });

  it("rejects embedded LF, CR, and Unicode separator framing", () => {
    for (const separator of ["\n", "\r", "\u2028", "\u2029"]) {
      expect(() => decodeLine(`${JSON.stringify(message)}${separator}`)).toThrow(
        /single LF-delimited record/,
      );
    }
  });

  it("validates the session header and rejects unknown entries", () => {
    expect(() => decodeLine(JSON.stringify({ ...header, version: 4 }))).toThrow(
      /session header/,
    );
    expect(() =>
      decodeLine(JSON.stringify({ type: "session", id: "missing-version" })),
    ).toThrow(/session header/);
    expect(() =>
      decodeLine(
        JSON.stringify({
          type: "future_entry",
          id: "future-1",
          parentId: null,
          timestamp: header.timestamp,
        }),
      ),
    ).toThrow(/unknown session entry type/);
  });

  it("reads v1 records across chunks and preserves an incomplete final line", async () => {
    const records = v1LinearSession.map((entry) => JSON.stringify(entry));
    const incomplete = '{"type":"message","id":"partial"';
    const document = await readSession(
      chunks(
        `${records[0]}\n${records[1]!.slice(0, 20)}`,
        `${records[1]!.slice(20)}\n`,
        records[2]!,
        `\n${incomplete}`,
      ),
    );

    expect(document.header).toEqual(v1LinearSession[0]);
    expect(document.entries).toHaveLength(2);
    expect(document.invalidTail).toEqual([incomplete]);
    expect(migrateSession(document).invalidTail).toEqual([incomplete]);
  });

  it.each(["tru", "fal", "nul"])(
    "rejects primitive fragment %s instead of treating it as an incomplete tail",
    async (fragment) => {
      await expect(
        readSession(chunks(`${JSON.stringify(header)}\n${fragment}`)),
      ).rejects.toMatchObject({
        line: 2,
        validPrefix: { header, entries: [] },
      });
    },
  );

  it.each([
    ['{"type":"message"', "object"],
    ["[1,", "array"],
    ['"unfinished', "string"],
  ])("preserves an incomplete %s record as invalidTail", async (fragment) => {
    const document = await readSession(
      chunks(`${JSON.stringify(header)}\n${fragment}`),
    );

    expect(document.invalidTail).toEqual([fragment]);
  });

  it("rejects a complete malformed final record instead of treating it as tail", async () => {
    const first = JSON.stringify(header);
    const malformed = '{"type":"message",}';

    await expect(readSession(chunks(`${first}\n${malformed}`))).rejects.toMatchObject({
      line: 2,
      validPrefix: { header, entries: [] },
    });
  });

  it("rejects malformed middle lines while retaining the valid prefix on the error", async () => {
    const first = JSON.stringify(header);
    const valid = JSON.stringify(message);
    const trailing = JSON.stringify({ ...message, id: "message-2" });

    await expect(
      readSession(chunks(`${first}\n${valid}\n{malformed\n${trailing}\n`)),
    ).rejects.toMatchObject({
      line: 3,
      validPrefix: { header, entries: [message] },
    });
  });

  it("reports framing failures with line number and valid prefix", async () => {
    const first = JSON.stringify(header);
    const valid = JSON.stringify(message);

    await expect(
      readSession(chunks(`${first}\n${valid}\n${valid}\u2028`)),
    ).rejects.toMatchObject({
      line: 3,
      validPrefix: { header, entries: [message] },
      message: expect.stringMatching(/LF|framing/i),
    });
  });

  it("migrates v1 linear entries to v3 with deterministic parent links", async () => {
    const records = v1LinearSession.map((entry) => JSON.stringify(entry));
    const document = await readSession(chunks(`${records.join("\n")}\n`));
    const result = migrateSession(document);

    expect(result.migratedFrom).toBe(1);
    expect(result.document.header.version).toBe(3);
    expect(
      result.document.entries.map((entry) => {
        if (!("id" in entry) || !("parentId" in entry))
          throw new Error("missing tree link");
        return { id: entry.id, parentId: entry.parentId };
      }),
    ).toEqual([
      { id: "v1-entry-1", parentId: null },
      { id: "v1-entry-2", parentId: "v1-entry-1" },
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(result.invalidTail).toEqual([]);
  });

  it("migrates v2 custom message roles to v3 custom_message entries", () => {
    const v2Custom: SessionDocument = {
      header: { ...header, version: 2 },
      entries: [
        {
          type: "message",
          id: "custom-1",
          parentId: null,
          timestamp: "2026-08-20T00:00:01.000Z",
          message: {
            role: "custom",
            customType: "fixture.custom",
            content: "extension context",
            display: true,
            details: { safe: true },
            timestamp: 1,
          },
        },
      ],
    };

    const result = migrateSession(v2Custom);

    expect(result.migratedFrom).toBe(2);
    expect(result.document).toEqual({
      header: { ...header, version: 3 },
      entries: [
        {
          type: "custom_message",
          id: "custom-1",
          parentId: null,
          timestamp: "2026-08-20T00:00:01.000Z",
          customType: "fixture.custom",
          content: "extension context",
          display: true,
          details: { safe: true },
        },
      ],
    });
  });

  it("keeps unknown migration records out of the valid document", () => {
    const unknown = {
      type: "future_entry",
      id: "future-1",
      parentId: null,
      timestamp: header.timestamp,
    } as unknown as SessionDocumentEntry;

    const result = migrateSession({
      header: { ...header, version: 2 },
      entries: [message, unknown],
    });

    expect(result.document.entries).toEqual([message]);
    expect(result.diagnostics).toEqual([
      'ignored invalid v2 entry at index 1: type "future_entry"',
    ]);
  });

  it("formats tree metadata and migration notes without exposing entry payloads", () => {
    const result = migrateSession({ header, entries: [message] });

    expect(formatSessionInspection(result)).toBe(
      [
        "session session-1",
        "version 3",
        "migrated from: none",
        "diagnostics: none",
        "active leaf: message-1",
        "- message-1 (parent: none)",
      ].join("\n"),
    );
    expect(formatSessionInspection(result)).not.toContain("hello");
  });
});
