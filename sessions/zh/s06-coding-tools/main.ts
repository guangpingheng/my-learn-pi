import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

import { ToolRegistry } from "../s03-tool-use/tool-registry.js";
import { listFilesTool } from "./list-files.js";
import { readFile } from "./read-file.js";
import { readFileTool } from "./read-file.js";
import { runCommand } from "./run-command.js";
import { runCommandTool } from "./run-command.js";
import { searchFilesTool } from "./search-files.js";
import { WorkspaceGuard } from "./workspace-guard.js";
import { writeFileAtomically, writeFileTool } from "./write-file.js";

export function createCodingToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(readFileTool);
  registry.register(writeFileTool);
  registry.register(listFilesTool);
  registry.register(searchFilesTool);
  registry.register(runCommandTool);
  return registry;
}

export async function runCodingToolsExample(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "s06-example-"));
  const context = {
    workspaceRoot: root,
    signal: new AbortController().signal,
    requestId: "s06-example",
  };
  try {
    await writeFile(join(root, "hello.txt"), "你好，workspace\n", "utf8");
    const before = await readFile({ path: "hello.txt" }, context);
    await writeFileAtomically(
      { path: "hello.txt", content: `${before.content}已编辑。\n` },
      context,
    );
    console.log(`安全读取: ${JSON.stringify(before.content.trim())}`);
    console.log(
      `允许编辑: ${(await readFile({ path: "hello.txt" }, context)).content.trim()}`,
    );

    try {
      await new WorkspaceGuard(root).resolve("../outside.txt");
    } catch (error) {
      console.log(
        `拒绝越界: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const timedOut = await runCommand(
      {
        command: process.execPath,
        args: ["-e", "setTimeout(() => {}, 1000)"],
        timeoutMs: 25,
      },
      context,
    );
    console.log(`命令超时: ${timedOut.timedOut ? "是" : "否"}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function printUsage(): void {
  console.log(`S06 Coding Tools

用法:
  npm run s06 -- --help
  npm run s06

本章展示工作区路径守卫、忽略目录、受限读写、搜索和无 shell 命令执行。
--help 不读取凭据、不修改项目，也不会执行外部命令。
`);
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) {
    printUsage();
  } else {
    runCodingToolsExample().catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
  }
}
