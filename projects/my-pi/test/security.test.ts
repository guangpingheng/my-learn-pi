import { mkdir, mkdtemp, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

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
    for (const path of ["config.env", ".npmrc", "server.crt", "openai.json"]) {
      await writeFile(join(root, path), "credential", "utf8");
      await expect(readFileTool({ path }, ctx)).rejects.toMatchObject({
        code: "sensitive-path",
      });
      await expect(
        searchFiles({ query: "credential", path }, ctx),
      ).rejects.toMatchObject({
        code: "sensitive-path",
      });
    }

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

  it("exposes a revalidation boundary for the final filesystem use", async () => {
    const root = await workspace();
    const outside = await mkdtemp(join(tmpdir(), "my-pi-revalidate-outside-"));
    await symlink(outside, join(root, "swap"));
    const guard = new WorkspaceGuard(root);

    await expect(guard.revalidate("source.ts")).resolves.toContain(root);
    await expect(guard.revalidate("swap/file.txt")).rejects.toMatchObject({
      code: "outside-workspace",
    });
    await expect(guard.revalidate("")).rejects.toMatchObject({
      code: "invalid-path",
    });
    await expect(guard.revalidate("C:\\outside")).rejects.toMatchObject({
      code: "invalid-path",
    });
  });

  it("revalidates after an inspected file is swapped to a symlink", async () => {
    const root = await workspace();
    const outside = await mkdtemp(join(tmpdir(), "my-pi-final-use-outside-"));
    await writeFile(join(outside, "secret.txt"), "secret", "utf8");
    const guard = new WorkspaceGuard(root);
    const originalRevalidate = guard.revalidate.bind(guard);
    let calls = 0;
    vi.spyOn(guard, "revalidate").mockImplementation(async (path) => {
      calls += 1;
      if (calls === 2) {
        await unlink(join(root, "source.ts"));
        await symlink(join(outside, "secret.txt"), join(root, "source.ts"));
      }
      return originalRevalidate(path);
    });

    await expect(
      readFileTool({ path: "source.ts" }, { ...context(root), guard }),
    ).rejects.toMatchObject({
      code: "outside-workspace",
    });
    expect(calls).toBe(2);
  });

  it("rejects argv-level escapes even with an approving full-auto context", async () => {
    const root = await workspace();
    const outside = await mkdtemp(join(tmpdir(), "my-pi-command-outside-"));
    const guard = new WorkspaceGuard(root);
    const ctx = { ...context(root), guard };

    await expect(
      runCommand({ command: [process.execPath, "-e", "process.exit(0)"] }, ctx),
    ).rejects.toThrow(/safe|allow|not allowed|policy|shell/i);
    await expect(runCommand({ command: ["node", "mutator.js"] }, ctx)).rejects.toThrow(
      /safe|allow|not allowed|policy/i,
    );
    await expect(
      runCommand({ command: [process.execPath, "mutator.js"] }, ctx),
    ).rejects.toThrow(/safe|allow|not allowed|policy/i);
    await expect(
      runCommand({ command: ["git", "-C", outside, "status"] }, ctx),
    ).rejects.toThrow(/safe|allow|not allowed|workspace/i);
    await expect(
      runCommand({ command: ["git", "-c", "core.pager=cat", "status"] }, ctx),
    ).rejects.toThrow(/safe|allow|not allowed|git/i);
    await expect(runCommand({ command: ["npm", "run", "s11"] }, ctx)).rejects.toThrow(
      /safe|allow|not allowed|policy/i,
    );
    await expect(
      runCommand({ command: ["/bin/rm", "-f", join(outside, "file")] }, ctx),
    ).rejects.toThrow(/safe|allow|not allowed/i);
  });

  it("denies Git metadata and sensitive files at every direct boundary", async () => {
    const root = await workspace();
    await mkdir(join(root, ".git"));
    await writeFile(join(root, ".git", "config"), "[core]\n", "utf8");
    const guard = new WorkspaceGuard(root);
    const ctx = { ...context(root), guard };

    await expect(readFileTool({ path: ".git/config" }, ctx)).rejects.toMatchObject({
      code: "sensitive-path",
    });
    await expect(
      searchFiles({ query: "core", path: ".git" }, ctx),
    ).rejects.toMatchObject({
      code: "sensitive-path",
    });
    const store = new SnapshotStore({ root, guard });
    await expect(store.capture([".git/config"])).rejects.toMatchObject({
      code: "sensitive-path",
    });
  });

  it("bounds aggregate search bytes and observes cancellation", async () => {
    const root = await workspace();
    await writeFile(join(root, "one.txt"), "needle\nneedle\n", "utf8");
    await writeFile(join(root, "two.txt"), "needle\nneedle\n", "utf8");
    const guard = new WorkspaceGuard(root);
    const ctx = { ...context(root), guard };

    const bounded = await searchFiles(
      { query: "needle", maxResults: 10, maxTotalBytes: 10 },
      ctx,
    );
    expect(bounded.metadata).toMatchObject({ truncated: true });
    expect(bounded.metadata?.bytesScanned).toBeLessThanOrEqual(10);

    const controller = new AbortController();
    controller.abort(new Error("cancel search"));
    await expect(
      searchFiles({ query: "needle" }, { ...ctx, signal: controller.signal }),
    ).rejects.toThrow("cancel search");
  });

  it("returns structured command diagnostics and read-only Git results", async () => {
    const root = await workspace();
    const guard = new WorkspaceGuard(root);
    const ctx = { ...context(root), guard };

    const command = await runCommand(
      {
        command: ["git", "status"],
      },
      ctx,
    );
    expect(command).toMatchObject({ isError: false, metadata: { exitCode: 128 } });
    expect(command.content).toMatch(/not a git repository/i);

    expect((await gitStatus(ctx)).metadata).toMatchObject({ operation: "git-status" });
    expect((await gitDiff(ctx)).metadata).toMatchObject({ operation: "git-diff" });
    expect((await gitLog(ctx)).metadata).toMatchObject({ operation: "git-log" });
  });

  it("cancels and times out Git read operations", async () => {
    const root = await workspace();
    const guard = new WorkspaceGuard(root);
    const controller = new AbortController();
    controller.abort(new Error("cancel git"));
    await expect(
      gitStatus({ ...context(root), guard, signal: controller.signal }),
    ).rejects.toThrow("cancel git");

    await expect(
      gitStatus({ ...context(root), guard }, { timeoutMs: 1 }),
    ).resolves.toMatchObject({
      metadata: { timedOut: true },
    });
  });

  it("terminates commands at the configured timeout", async () => {
    const root = await workspace();
    const guard = new WorkspaceGuard(root);
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ scripts: { test: "sleep 1" } }),
      "utf8",
    );
    const result = await runCommand(
      {
        command: ["npm", "test"],
        timeoutMs: 20,
      },
      { ...context(root), guard },
    );
    expect(result.metadata).toMatchObject({ timedOut: true });

    const controller = new AbortController();
    controller.abort(new Error("cancel command"));
    await expect(
      runCommand(
        { command: ["npm", "test"] },
        { ...context(root), guard, signal: controller.signal },
      ),
    ).rejects.toThrow("cancel command");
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

  it("reports binary byte changes as a snapshot diff", async () => {
    const root = await workspace();
    const store = new SnapshotStore({ root, guard: new WorkspaceGuard(root) });
    await writeFile(join(root, "binary.bin"), Buffer.from([0xff]));

    const snapshot = await store.capture(["binary.bin"]);
    await writeFile(join(root, "binary.bin"), Buffer.from([0xfe]));

    await expect(store.diff(snapshot)).resolves.toMatchObject({
      files: [
        {
          path: "binary.bin",
          status: "modified",
          before: { size: 1 },
          after: { size: 1 },
        },
      ],
    });
  });

  it("reports an explicit absent snapshot path as deleted", async () => {
    const root = await workspace();
    const store = new SnapshotStore({ root, guard: new WorkspaceGuard(root) });
    const snapshot = await store.capture(["missing.txt"]);

    await expect(store.diff(snapshot)).resolves.toMatchObject({
      files: [{ path: "missing.txt", status: "deleted" }],
    });
  });

  it("does not treat an existing directory snapshot path as deleted", async () => {
    const root = await workspace();
    const store = new SnapshotStore({ root, guard: new WorkspaceGuard(root) });
    const snapshot = await store.capture(["."]);

    await expect(store.diff(snapshot)).resolves.not.toMatchObject({
      files: expect.arrayContaining([expect.objectContaining({ path: "." })]),
    });
  });

  it("bounds aggregate snapshot bytes and observes cancellation", async () => {
    const root = await workspace();
    const store = new SnapshotStore({
      root,
      guard: new WorkspaceGuard(root),
      maxBytes: 1,
    });
    await expect(store.capture([])).rejects.toMatchObject({ code: "snapshot-limit" });

    const controller = new AbortController();
    controller.abort(new Error("cancel snapshot"));
    const cancellable = new SnapshotStore({ root, guard: new WorkspaceGuard(root) });
    await expect(cancellable.capture([], controller.signal)).rejects.toThrow(
      "cancel snapshot",
    );
  });
});
