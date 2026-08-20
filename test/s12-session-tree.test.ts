import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createSessionHeader } from "../src/pi-runtime/protocol/entries.js";
import { SessionManager } from "../src/pi-runtime/session/session-manager.js";
import {
  SessionTree,
  type SessionRecord,
} from "../src/pi-runtime/session/session-tree.js";

const now = () => "2026-08-20T00:00:00.000Z";

function user(content: string, timestamp = 1) {
  return { role: "user" as const, content, timestamp };
}

function record(id: string, parentId: string | null): SessionRecord {
  return {
    type: "message",
    id,
    parentId,
    timestamp: "2026-08-20T00:00:00.000Z",
    message: user(id),
  };
}

describe("Pi tree sessions", () => {
  it("rejects dangling parents and cyclic persisted topology", () => {
    expect(() => new SessionTree([record("child", "missing")])).toThrow(
      /parent.*missing|dangling/i,
    );
    expect(() => new SessionTree([record("a", "b"), record("b", "a")])).toThrow(
      /cycle/i,
    );
  });

  it("links parents, navigates branches, and preserves the active leaf", () => {
    const session = SessionManager.inMemory("/fixture/project", { now });
    const root = session.appendMessage(user("root"));
    const child = session.appendMessage(user("child"));

    session.branch(root);
    const alternate = session.appendMessage(user("alternate", 2));

    expect(session.getLeafId()).toBe(alternate);
    expect(session.getBranch()).toEqual([
      expect.objectContaining({ id: root, parentId: null }),
      expect.objectContaining({ id: alternate, parentId: root }),
    ]);
    expect(session.getChildren(root).map((entry) => entry.id)).toEqual([
      child,
      alternate,
    ]);
    expect(session.getTree()[0]?.children.map((node) => node.entry.id)).toEqual([
      child,
      alternate,
    ]);
  });

  it("persists labels and names, resumes the recent session, and recovers a valid prefix", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-runtime-tree-"));
    try {
      const created = SessionManager.create("/fixture/project", directory, {
        id: "persisted-session",
        now,
      });
      const root = created.appendMessage(user("persisted"));
      created.appendLabelChange(root, "checkpoint");
      created.setSessionName("Tree session");

      const path = created.getSessionFile();
      expect(path).toBeDefined();
      const reloaded = SessionManager.open(path!);
      expect(reloaded.getLabel(root)).toBe("checkpoint");
      expect(reloaded.getSessionName()).toBe("Tree session");
      expect(reloaded.getBranch().map((entry) => entry.type)).toEqual([
        "message",
        "label",
        "custom",
      ]);

      expect(
        SessionManager.continueRecent("/fixture/project", directory),
      ).toMatchObject({
        getSessionId: expect.any(Function),
      });

      const file = await readFile(path!, "utf8");
      const corrupt = `${file}{"type":"message"`;
      const { writeFile } = await import("node:fs/promises");
      await writeFile(path!, corrupt, "utf8");
      const recovered = SessionManager.open(path!);
      expect(recovered.getSessionName()).toBe("Tree session");
      expect(recovered.getLeafId()).toBe(reloaded.getLeafId());
      recovered.appendMessage(user("after recovery", 3));
      expect(SessionManager.open(path!).getBranch().at(-1)).toMatchObject({
        type: "message",
        message: user("after recovery", 3),
      });

      const duplicate = {
        ...reloaded.getEntry(root),
        timestamp: "2026-08-20T00:00:04.000Z",
      };
      await writeFile(
        path!,
        `${await readFile(path!, "utf8")}${JSON.stringify(duplicate)}\n`,
        "utf8",
      );
      expect(() => SessionManager.open(path!)).toThrow(
        /duplicate.*entry|already exists/i,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reports a complete invalid middle record with its valid prefix", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-runtime-invalid-middle-"));
    try {
      const session = SessionManager.create("/fixture/project", directory, { now });
      const root = session.appendMessage(user("root"));
      const path = session.getSessionFile()!;
      const header = createSessionHeader("/fixture/project", {
        id: session.getSessionId(),
        timestamp: now(),
      });
      const invalid = {
        type: "message",
        id: "invalid",
        parentId: root,
        timestamp: now(),
      };
      const later = {
        type: "message",
        id: "later",
        parentId: root,
        timestamp: now(),
        message: user("later", 2),
      };
      await writeFile(
        path,
        [header, session.getEntry(root), invalid, later]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
        "utf8",
      );

      try {
        SessionManager.open(path);
        throw new Error("expected invalid middle record to be rejected");
      } catch (error) {
        expect(error).toMatchObject({
          line: 3,
          validPrefix: {
            header,
            entries: [session.getEntry(root)],
          },
        });
        expect(error).toHaveProperty(
          "message",
          expect.stringMatching(/invalid session record/i),
        );
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("forks the selected branch and clones the active branch into new sessions", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-runtime-fork-"));
    try {
      const source = SessionManager.create("/fixture/project", directory, { now });
      const root = source.appendMessage(user("root"));
      const child = source.appendMessage(user("child", 2));

      const forked = source.fork(root, directory);
      const cloned = source.clone(directory);

      expect(forked.getBranch().map((entry) => entry.id)).toEqual([root]);
      expect(cloned.getBranch().map((entry) => entry.id)).toEqual([root, child]);
      expect(forked.getSessionId()).not.toBe(source.getSessionId());
      expect(cloned.getSessionId()).not.toBe(source.getSessionId());
      expect(forked.getHeader()?.parentSession).toBe(source.getSessionFile());
      expect(cloned.getHeader()?.parentSession).toBe(source.getSessionFile());
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
