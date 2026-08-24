import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { ExtensionHost } from "../../../src/pi-runtime/resources/extension-host.js";
import { ResourceLoader } from "../../../src/pi-runtime/resources/resource-loader.js";

export type LessonLogger = (...values: unknown[]) => void;

export interface ResourceExtensionExampleResult {
  hostClosed: boolean;
  fixtureRemoved: boolean;
  cleanupEvents: string[];
}

export function printUsage(): void {
  console.log(`S13 Resource and Extension Platform

用法:
  npm run s13 -- --help
  npm run s13

本章演示 ResourceLoader 的资源发现、信任边界和来源优先级，以及 ExtensionHost 的 hook、tool、command 与无 UI 降级。
所有 fixture 都在临时目录中创建，执行过程不读取用户目录、不使用凭据、不访问网络。
`);
}

export async function runResourceExtensionExample(
  log: LessonLogger = console.log,
): Promise<ResourceExtensionExampleResult> {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "my-learn-pi-s13-"));
  const projectRoot = join(fixtureRoot, "project");
  const globalRoot = join(fixtureRoot, "global");
  const packageRoot = join(projectRoot, "package");
  const unsafePackageRoot = join(projectRoot, "unsafe-package");
  const cleanupEvents: string[] = [];
  let hostClosed = false;
  let fixtureRemoved = false;
  const loader = new ResourceLoader();
  const host = new ExtensionHost({ trusted: true });

  let failure: unknown;
  let didFail = false;
  try {
    await createFixture({ globalRoot, projectRoot, packageRoot, unsafePackageRoot });

    const blocked = await loader.discover({
      cwd: projectRoot,
      globalRoot,
      projectRoot,
      packageRoots: [packageRoot],
      trust: { cwd: projectRoot, decision: "never" },
    });
    const trusted = await loader.reload({
      cwd: projectRoot,
      globalRoot,
      projectRoot,
      packageRoots: [packageRoot, unsafePackageRoot],
      trust: { cwd: projectRoot, decision: "always" },
      runtimeResources: [
        {
          close: () => {
            cleanupEvents.push("runtime");
          },
        },
      ],
    });
    const review = trusted.prompts.find((prompt) => prompt.name === "review");
    if (review === undefined) throw new Error("S13 review prompt was not discovered");
    const expanded = await loader.expandPrompt("review", ["src/app.ts"]);
    const expandedPackage = await loader.expandPrompt("package", ["src/app.ts"]);
    const trustedProjectResources = {
      skills: trusted.skills.some((skill) => skill.name === "project-only"),
      prompts: trusted.prompts.some((prompt) => prompt.name === "project-only"),
      settings: trusted.settings.projectOnly === true,
      themes: trusted.themes.some((theme) => theme.name === "project-only"),
      packages: trusted.packages.some((item) => item.name === "fixture-package"),
    };
    const blockedProjectResources = {
      skills: blocked.skills.some((skill) => skill.name === "project-only"),
      prompts: blocked.prompts.some((prompt) => prompt.name === "project-only"),
      settings: blocked.settings.projectOnly === true,
      themes: blocked.themes.some((theme) => theme.name === "project-only"),
      packages: blocked.packages.some((item) => item.name === "fixture-package"),
    };

    log("Resources: skills, prompts, settings, themes, packages");
    log(
      `Resource names: skills=${trusted.skills.map((skill) => skill.name).join(",")} prompts=${trusted.prompts.map((prompt) => prompt.name).join(",")} packages=${trusted.packages.map((item) => item.name).join(",")}`,
    );
    log(
      `Package resources: prompts=${trusted.prompts
        .filter((prompt) => prompt.source === "package")
        .map((prompt) => prompt.name)
        .join(",")}`,
    );
    log(`Prompt priority: review=${review.source}`);
    log(`Expanded prompt: ${expanded.content.trim()}`);
    log(`Package prompt: ${expandedPackage.content.trim()}`);
    log(`Settings: model=${String(trusted.settings.model)}`);
    log(
      `Theme priority: base=${trusted.themes.find((theme) => theme.name === "base")?.source}`,
    );
    log(
      `Trust never: skills=${blockedProjectResources.skills} prompts=${blockedProjectResources.prompts} settings=${blockedProjectResources.settings} themes=${blockedProjectResources.themes} packages=${blockedProjectResources.packages}`,
    );
    log(
      `Trust always: skills=${trustedProjectResources.skills} prompts=${trustedProjectResources.prompts} settings=${trustedProjectResources.settings} themes=${trustedProjectResources.themes} packages=${trustedProjectResources.packages}`,
    );

    await host.load({
      name: "s13-fixture-extension",
      setup: (api) => {
        api.on("before_agent_start", () => ({
          action: "transform",
          payload: { marker: "transformed" },
        }));
        api.registerTool({
          name: "fixture-tool",
          description: "S13 local fixture tool",
          parameters: { type: "object" },
          execute: async () => "tool result",
        });
        api.registerCommand("fixture-command", async () => "command result");
      },
      close: () => {
        cleanupEvents.push("extension");
      },
    });

    const hook = await host.dispatch<{ marker?: string }>("before_agent_start", {});
    const marker = hook.action === "continue" ? hook.payload.marker : hook.action;
    const toolResult = await host.executeTool("fixture-tool", {});
    const commandResult = await host.executeCommand("fixture-command");
    const customUi = await host
      .ui()
      .custom({ id: "s13-custom-ui", title: "S13 custom UI" });
    log(`Extension hook: before_agent_start=${marker}`);
    log(`Extension tool: fixture-tool -> ${String(toolResult)}`);
    log(`Extension command: fixture-command -> ${String(commandResult)}`);
    log(`Custom UI: ${customUi === undefined ? "unavailable" : "available"}`);

    await host.close("lesson-finished");
    hostClosed = true;
    await loader.close();
  } catch (error: unknown) {
    failure = error;
    didFail = true;
  } finally {
    if (!hostClosed) await host.close("lesson-cleanup").catch(() => undefined);
    await loader.close().catch(() => undefined);
    await rm(fixtureRoot, { recursive: true, force: true });
    fixtureRemoved = !(await pathExists(fixtureRoot));
  }

  if (didFail) throw failure;
  log(`Cleanup: host-closed=${hostClosed} fixture-removed=${fixtureRemoved}`);
  return { hostClosed, fixtureRemoved, cleanupEvents };
}

async function createFixture(options: {
  globalRoot: string;
  projectRoot: string;
  packageRoot: string;
  unsafePackageRoot: string;
}): Promise<void> {
  await writeFixture(
    options.globalRoot,
    "skills/global-skill/SKILL.md",
    "---\nname: global-skill\ndescription: Global S13 skill\n---\nGlobal skill body",
  );
  await writeFixture(
    options.projectRoot,
    "skills/project-only/SKILL.md",
    "---\nname: project-only\ndescription: Project S13 skill\n---\nProject skill body",
  );
  await writeFixture(
    options.globalRoot,
    "prompts/review.md",
    "---\nname: review\ndescription: Global review\n---\nglobal review for $1",
  );
  await writeFixture(
    options.projectRoot,
    "prompts/review.md",
    "---\nname: review\ndescription: Project review\n---\nproject review for $1",
  );
  await writeFixture(
    options.projectRoot,
    "prompts/project-only.md",
    "---\nname: project-only\ndescription: Project-only prompt\n---\nproject-only prompt",
  );
  await writeFixture(
    options.globalRoot,
    "themes/base.json",
    '{"name":"base","colors":{"text":"white"}}',
  );
  await writeFixture(
    options.projectRoot,
    "themes/base.json",
    '{"name":"base","colors":{"text":"green"}}',
  );
  await writeFixture(
    options.projectRoot,
    "themes/project-only.json",
    '{"name":"project-only","colors":{"text":"green"}}',
  );
  await writeFixture(
    options.globalRoot,
    "settings.json",
    '{"model":"global","retries":1,"projectOnly":false}',
  );
  await writeFixture(
    options.projectRoot,
    "settings.json",
    '{"model":"project","retries":2,"projectOnly":true}',
  );
  await writeFixture(
    options.packageRoot,
    "package.json",
    JSON.stringify({
      name: "fixture-package",
      version: "1.0.0",
      pi: { extensions: [], skills: [], prompts: ["./prompts"], themes: [] },
    }),
  );
  await writeFixture(
    options.packageRoot,
    "prompts/package.md",
    "---\nname: package\ndescription: Package prompt\n---\npackage prompt for $1",
  );
  await writeFixture(
    options.unsafePackageRoot,
    "package.json",
    JSON.stringify({
      name: "unsafe-package",
      version: "1.0.0",
      pi: { extensions: [], skills: [], prompts: ["../outside"], themes: [] },
    }),
  );
}

async function writeFixture(
  root: string,
  relativePath: string,
  content: string,
): Promise<void> {
  const path = join(root, relativePath);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content, "utf8");
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) printUsage();
  else {
    const result = await runResourceExtensionExample();
    const resultPath = process.env.PI_S13_RESULT_FILE;
    if (resultPath !== undefined) {
      await writeFile(resultPath, `${JSON.stringify(result)}\n`, "utf8");
    }
  }
}
