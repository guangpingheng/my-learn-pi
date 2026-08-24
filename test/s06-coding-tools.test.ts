import {
  mkdtemp,
  mkdir,
  readFile as readText,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ToolExecutionContext } from "../sessions/zh/s03-tool-use/tool-registry.js";
import { WorkspaceGuard } from "../sessions/zh/s06-coding-tools/workspace-guard.js";
import { listFiles } from "../sessions/zh/s06-coding-tools/list-files.js";
import { readFile } from "../sessions/zh/s06-coding-tools/read-file.js";
import { runCommand } from "../sessions/zh/s06-coding-tools/run-command.js";
import {
  MAX_SEARCH_RESULTS,
  searchFiles,
} from "../sessions/zh/s06-coding-tools/search-files.js";
import { writeFileAtomically } from "../sessions/zh/s06-coding-tools/write-file.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function workspace(): Promise<{
  root: string;
  outside: string;
  context: ToolExecutionContext;
}> {
  const root = await mkdtemp(join(tmpdir(), "s06-workspace-"));
  const outside = await mkdtemp(join(tmpdir(), "s06-outside-"));
  directories.push(root, outside);
  return {
    root,
    outside,
    context: {
      workspaceRoot: root,
      signal: new AbortController().signal,
      requestId: "s06-test",
    },
  };
}

describe("S06 WorkspaceGuard", () => {
  it("rejects traversal and absolute paths", async () => {
    const { root } = await workspace();
    const guard = new WorkspaceGuard(root);

    await expect(guard.resolve("../outside.txt")).rejects.toThrow(/workspace|outside/i);
    await expect(guard.resolve("/tmp/outside.txt")).rejects.toThrow(
      /absolute|workspace|outside/i,
    );
  });

  it("rejects a symlink that resolves outside the workspace", async () => {
    const { root, outside } = await workspace();
    await writeFile(join(outside, "secret.txt"), "fixture-content", "utf8");
    await symlink(outside, join(root, "linked-outside"));
    const guard = new WorkspaceGuard(root);

    await expect(guard.assertReadable("linked-outside/secret.txt")).rejects.toThrow(
      /symlink|outside|workspace/i,
    );
  });

  it("rejects environment and key material for reads and writes", async () => {
    const { root, context } = await workspace();
    await writeFile(join(root, ".env"), "TOKEN=fixture-value", "utf8");
    await writeFile(join(root, "private.key"), "fixture-content", "utf8");
    const guard = new WorkspaceGuard(root);

    await expect(guard.assertReadable(".env")).rejects.toThrow(
      /sensitive|credential|environment/i,
    );
    await expect(readFile({ path: "private.key" }, context)).rejects.toThrow(
      /sensitive|credential|key/i,
    );
    await expect(
      writeFileAtomically({ path: ".env", content: "changed" }, context),
    ).rejects.toThrow(/sensitive|credential|environment/i);
  });
});

describe("S06 file tools", () => {
  it("lists and searches deterministically while ignoring protected directories", async () => {
    const { root, context } = await workspace();
    await mkdir(join(root, "src"));
    await mkdir(join(root, ".git"));
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "src", "one.ts"), "needle here\n", "utf8");
    await writeFile(join(root, ".git", "hidden.ts"), "needle hidden\n", "utf8");
    await writeFile(
      join(root, "node_modules", "dependency.ts"),
      "needle hidden\n",
      "utf8",
    );

    await expect(listFiles({ path: "." }, context)).resolves.toEqual({
      files: ["src/one.ts"],
      truncated: false,
    });
    await expect(searchFiles({ query: "needle" }, context)).resolves.toMatchObject({
      matches: [{ path: "src/one.ts", line: 1, column: 1, text: "needle here" }],
      truncated: false,
    });
  });

  it("bounds reads without decoding a partial UTF-8 character", async () => {
    const { root, context } = await workspace();
    await writeFile(join(root, "large.txt"), "你好，workspace", "utf8");

    const result = await readFile({ path: "large.txt", maxBytes: 7 }, context);

    expect(result.content).toBe("你好");
    expect(result.truncated).toBe(true);
    expect(result.bytes).toBe(Buffer.byteLength("你好"));
  });

  it("uses an expected-content precondition and atomically replaces text", async () => {
    const { root, context } = await workspace();
    await writeFile(join(root, "note.txt"), "before", "utf8");

    await expect(
      writeFileAtomically(
        { path: "note.txt", content: "after", expectedContent: "wrong" },
        context,
      ),
    ).rejects.toMatchObject({ code: "write-conflict" });
    await expect(
      writeFileAtomically(
        { path: "note.txt", content: "after", expectedContent: "before" },
        context,
      ),
    ).resolves.toMatchObject({ path: "note.txt", bytes: 5 });
    await expect(readText(join(root, "note.txt"), "utf8")).resolves.toBe("after");
  });

  it("marks list and search results truncated only when another item exists", async () => {
    const { root, context } = await workspace();
    await writeFile(join(root, "one.txt"), "needle\n", "utf8");

    await expect(listFiles({ maxResults: 1 }, context)).resolves.toEqual({
      files: ["one.txt"],
      truncated: false,
    });
    await expect(
      searchFiles({ query: "needle", maxResults: 1 }, context),
    ).resolves.toMatchObject({
      matches: [{ path: "one.txt" }],
      truncated: false,
    });

    await writeFile(join(root, "two.txt"), "needle\n", "utf8");
    await expect(listFiles({ maxResults: 1 }, context)).resolves.toMatchObject({
      files: ["one.txt"],
      truncated: true,
    });
    await expect(
      searchFiles({ query: "needle", maxResults: 1 }, context),
    ).resolves.toMatchObject({
      matches: [{ path: "one.txt" }],
      truncated: true,
      truncationReason: "max-results",
    });
  });

  it("reports traversal truncation when an uninspected file may contain a match", async () => {
    const { root, context } = await workspace();
    await Promise.all(
      Array.from({ length: MAX_SEARCH_RESULTS + 1 }, (_, index) =>
        writeFile(
          join(root, `file-${String(index).padStart(4, "0")}.txt`),
          index === MAX_SEARCH_RESULTS ? "needle\n" : "plain\n",
          "utf8",
        ),
      ),
    );

    await expect(
      searchFiles({ query: "needle", maxResults: 1 }, context),
    ).resolves.toMatchObject({
      matches: [],
      truncated: true,
      truncationReason: "traversal",
    });
  });

  it("rejects oversized expected-content comparisons without reading them unboundedly", async () => {
    const { root, context } = await workspace();
    const oversized = "x".repeat(64 * 1024 + 1);
    await writeFile(join(root, "large.txt"), oversized, "utf8");

    await expect(
      writeFileAtomically(
        { path: "large.txt", content: "replacement", expectedContent: oversized },
        context,
      ),
    ).rejects.toMatchObject({ code: "comparison-too-large" });
  });
});

describe("S06 command tool", () => {
  it("captures stderr and preserves a non-zero exit as a result", async () => {
    const { context } = await workspace();

    const result = await runCommand(
      {
        command: process.execPath,
        args: ["-e", "process.stderr.write('bad'); process.exit(3)"],
      },
      context,
    );
    expect(result.stderr).toBe("bad");
    expect(result.exitCode).toBe(3);
    expect(result.timedOut).toBe(false);
  });

  it("terminates a command that exceeds its timeout", async () => {
    const { context } = await workspace();

    await expect(
      runCommand(
        {
          command: process.execPath,
          args: ["-e", "setTimeout(() => {}, 1000)"],
          timeoutMs: 30,
        },
        context,
      ),
    ).resolves.toMatchObject({ timedOut: true });
  });

  it("propagates cancellation to the child process", async () => {
    const controller = new AbortController();
    const { root } = await workspace();
    const context: ToolExecutionContext = {
      workspaceRoot: root,
      signal: controller.signal,
      requestId: "cancel-test",
    };
    const command = runCommand(
      {
        command: process.execPath,
        args: ["-e", "setTimeout(() => {}, 1000)"],
        timeoutMs: 5000,
      },
      context,
    );
    controller.abort();

    await expect(command).resolves.toMatchObject({ timedOut: false, exitCode: null });
  });

  it("force-kills a cancelled child that ignores SIGTERM", async () => {
    const controller = new AbortController();
    const { root } = await workspace();
    const context: ToolExecutionContext = {
      workspaceRoot: root,
      signal: controller.signal,
      requestId: "force-cancel-test",
    };
    const started = performance.now();
    const command = runCommand(
      {
        command: process.execPath,
        args: ["-e", "process.on('SIGTERM', () => {}); setTimeout(() => {}, 1000)"],
        timeoutMs: 5000,
      },
      context,
    );
    setTimeout(() => controller.abort(), 100);

    const result = await command;
    expect(result).toMatchObject({ timedOut: false, exitCode: null });
    expect(performance.now() - started).toBeLessThan(800);
  });
});
