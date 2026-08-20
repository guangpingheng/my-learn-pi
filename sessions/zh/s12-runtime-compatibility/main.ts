import { pathToFileURL } from "node:url";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ContextFileLoader } from "../../../src/pi-runtime/context/context-files.js";
import { SkillRegistry } from "../../../src/pi-runtime/resources/skills.js";
import {
  resolveProjectResources,
  TrustStore,
} from "../../../src/pi-runtime/resources/trust.js";

export function printUsage(): void {
  console.log(`S12 Runtime Compatibility

用法:
  npm run s12 -- --help
  npm run s12

本章演示 context files、Agent Skills 的渐进式展开，以及独立于工具审批的 Project Trust。
所有 fixture 都在临时目录中创建，不读取凭据，不执行 SKILL.md 中的命令。
`);
}

export async function runRuntimeCompatibilityExample(): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "my-learn-pi-s12-home-"));
  const project = await mkdtemp(join(tmpdir(), "my-learn-pi-s12-project-"));
  try {
    await mkdir(join(home, ".pi", "agent"), { recursive: true });
    await mkdir(join(home, ".pi", "skills", "summarize"), { recursive: true });
    await mkdir(join(project, ".pi", "skills", "project-only"), { recursive: true });
    await writeFile(join(home, ".pi", "agent", "AGENTS.md"), "global instructions");
    await writeFile(join(project, "AGENTS.md"), "project instructions");
    await writeFile(
      join(home, ".pi", "skills", "summarize", "SKILL.md"),
      "---\nname: summarize\ndescription: summarize a fixture\n---\nSummarize $ARGUMENTS.",
    );
    await writeFile(
      join(project, ".pi", "skills", "project-only", "SKILL.md"),
      "---\nname: project-only\ndescription: project fixture\n---\nProject content.",
    );

    const trustStore = new TrustStore({ homeDir: home, nonInteractive: true });
    const trust = trustStore.get(project);
    const contextFiles = await new ContextFileLoader({ homeDir: home }).load(project, {
      trust,
    });
    const registry = new SkillRegistry();
    const skills = await registry.discover(
      [
        { path: join(home, ".pi", "skills"), source: "global" },
        { path: join(project, ".pi", "skills"), source: "project" },
      ],
      trust,
    );
    const expanded = await registry.expand("summarize", ["the fixture"]);

    console.log(
      "Context files:",
      contextFiles.map((file) => file.path),
    );
    console.log(
      "Skills:",
      skills.map(({ name, description }) => ({ name, description })),
    );
    console.log("Expanded skill:", expanded.content);
    console.log("Trust:", trust);
    console.log("Project resources:", resolveProjectResources(project, trust));
    console.log(
      "Blocked project skill:",
      !skills.some((skill) => skill.name === "project-only"),
    );
  } finally {
    await Promise.all([
      rm(home, { recursive: true, force: true }),
      rm(project, { recursive: true, force: true }),
    ]);
  }
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) {
    printUsage();
  } else {
    await runRuntimeCompatibilityExample();
  }
}
