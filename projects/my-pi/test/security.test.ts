import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { applyPatch } from "../src/tools/apply-patch.js";
import { gitDiff, gitLog, gitStatus } from "../src/tools/git-tools.js";
import { listFiles } from "../src/tools/list-files.js";
import { readFileTool } from "../src/tools/read-file.js";
import { runCommand } from "../src/tools/run-command.js";
import { searchFiles } from "../src/tools/search-files.js";
import { writeFileTool } from "../src/tools/write-file.js";
import {
  WorkspaceGuard,
  WorkspaceSecurityError,
} from "../src/workspace/workspace-guard.js";
import { SnapshotStore } from "../src/workspace/snapshots.js";

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "my-pi-security-"));
  await writeFile(join(root, "source.ts"), "const value = 1;\n", "utf8");
  return root;
}

function context(root: string) {
  return {
    workspaceRoot: root,
    signal: new AbortController().signal,
    requestId: "call-1",
    sessionId: "session-1",
    approval: { approve: async () => true },
  };
}

describe("final-agent workspace and tool boundaries", () => {
  it("reads, atomically writes, applies structured patches, and bounds search results", async () => {
    const root = await workspace();
    const guard = new WorkspaceGuard(root);
    const ctx = { ...context(root), guard };

    await expect(readFileTool({ path: "../outside.txt" }, ctx)).rejects.toBeInstanceOf(
      WorkspaceSecurityError,
    );
    await expect(readFileTool({ path: ".env" }, ctx)).rejects.toMatchObject({
      code: "sensitive-path",
    });

    const written = await writeFileTool(
      { path: "generated.txt", content: "value\nvalue\n" },
      ctx,
    );
    expect(written.isError).toBe(false);
    expect(await readFile(join(root, "generated.txt"), "utf8")).toBe("value\nvalue\n");

    const patched = await applyPatch(
      {
        path: "source.ts",
        operations: [{ startLine: 1, endLine: 1, replacement: "const value = 2;" }],
      },
      ctx,
    );
    expect(patched.isError).toBe(false);
    expect((await readFileTool({ path: "source.ts" }, ctx)).content).toContain("2");

    const searched = await searchFiles({ query: "value", maxResults: 1 }, ctx);
    expect(searched.metadata).toMatchObject({ truncated: true, resultCount: 1 });
    expect((await listFiles({ path: ".", maxResults: 10 }, ctx)).content).toContain(
      "source.ts",
    );
  });

  it("rejects symlink escapes and dangerous commands before spawning", async () => {
    const root = await workspace();
    const outside = await mkdtemp(join(tmpdir(), "my-pi-outside-"));
    await writeFile(join(outside, "secret.txt"), "secret", "utf8");
    await symlink(outside, join(root, "linked"));
    const guard = new WorkspaceGuard(root);
    const ctx = { ...context(root), guard };

    await expect(
      readFileTool({ path: "linked/secret.txt" }, ctx),
    ).rejects.toMatchObject({
      code: "outside-workspace",
    });
    await expect(runCommand({ command: "rm -rf ." }, ctx)).rejects.toThrow(
      /dangerous|not allowed/i,
    );
  });

  it("returns structured command diagnostics and read-only Git results", async () => {
    const root = await workspace();
    const guard = new WorkspaceGuard(root);
    const ctx = { ...context(root), guard };

    const command = await runCommand(
      {
        command: [
          process.execPath,
          "-e",
          "process.stderr.write('bad'); process.exit(3)",
        ],
      },
      ctx,
    );
    expect(command).toMatchObject({ isError: false, metadata: { exitCode: 3 } });
    expect(command.content).toContain("bad");

    expect((await gitStatus(ctx)).metadata).toMatchObject({ operation: "git-status" });
    expect((await gitDiff(ctx)).metadata).toMatchObject({ operation: "git-diff" });
    expect((await gitLog(ctx)).metadata).toMatchObject({ operation: "git-log" });
  });

  it("terminates commands at the configured timeout", async () => {
    const root = await workspace();
    const guard = new WorkspaceGuard(root);
    const result = await runCommand(
      {
        command: [process.execPath, "-e", "setTimeout(() => {}, 1000)"],
        timeoutMs: 20,
      },
      { ...context(root), guard },
    );
    expect(result.metadata).toMatchObject({ timedOut: true });
  });

  it("captures an initial snapshot and reports only later changes", async () => {
    const root = await workspace();
    const store = new SnapshotStore({ root, guard: new WorkspaceGuard(root) });
    const snapshot = await store.capture([]);
    await writeFile(join(root, "source.ts"), "const value = 3;\n", "utf8");

    const diff = await store.diff(snapshot);
    expect(diff.files).toEqual([
      expect.objectContaining({ path: "source.ts", status: "modified" }),
    ]);
  });
});
