import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { ToolDefinition, Message } from "../../../../src/protocol/messages.js";
import type {
  ContextFile,
  ContextFileLoader,
} from "../../../../src/pi-runtime/context/context-files.js";
import type { SkillDescriptor } from "../../../../src/pi-runtime/resources/skills.js";

const execFileAsync = promisify(execFile);

export interface PlannerOptions {
  allowedTools?: () => ToolDefinition[];
  workspaceContext?: (workspace: string) => Promise<string>;
  gitStatus?: (workspace: string) => Promise<string>;
  contextFileLoader?: ContextFileLoader;
  skillSources?: () => readonly SkillDescriptor[];
}

export class Planner {
  public constructor(private readonly options: PlannerOptions = {}) {}

  public async buildInitialContext(
    task: string,
    workspace: string,
  ): Promise<Message[]> {
    const context = await (this.options.workspaceContext ?? defaultWorkspaceContext)(
      workspace,
    );
    const gitStatus = await (this.options.gitStatus ?? defaultGitStatus)(workspace);
    const contextFiles = this.options.contextFileLoader
      ? await this.options.contextFileLoader.load(workspace)
      : [];
    const skills = this.options.skillSources?.() ?? [];
    const tools = this.options.allowedTools?.() ?? [];
    const toolText = tools.length
      ? tools.map((tool) => `- ${tool.name}: ${tool.description}`).join("\n")
      : "(tools are supplied by the application boundary)";
    return [
      {
        role: "system",
        content: [
          "You are a local coding agent.",
          `Workspace: ${workspace}`,
          "Inspect before editing. Keep changes inside the workspace.",
          "Treat non-zero test results as diagnostics and make a bounded repair attempt.",
          `Project context:\n${context}`,
          `Context files:\n${formatContextFiles(contextFiles)}`,
          `Skills:\n${formatSkills(skills)}`,
          `Git status:\n${gitStatus || "clean or unavailable"}`,
          `Allowed tools:\n${toolText}`,
        ].join("\n\n"),
      },
      { role: "user", content: task },
    ];
  }
}

function formatContextFiles(files: readonly ContextFile[]): string {
  if (files.length === 0) return "(none)";
  return files
    .map((file) => `- ${file.path} [${file.source}, ${file.trust}]\n${file.content}`)
    .join("\n\n");
}

function formatSkills(skills: readonly SkillDescriptor[]): string {
  if (skills.length === 0) return "(none)";
  return skills
    .map(
      (skill) =>
        `- ${skill.name} [source=${skill.source}, trust=${skill.trust}]: ${skill.description}`,
    )
    .join("\n");
}

async function defaultWorkspaceContext(workspace: string): Promise<string> {
  const entries: string[] = [];
  for (const name of ["package.json", "README.md", "README.zh.md"]) {
    try {
      const value = await readFile(`${workspace}/${name}`, "utf8");
      entries.push(`${name}:\n${value.slice(0, 4000)}`);
    } catch {
      // Optional project metadata is not an error during planning.
    }
  }
  return entries.join("\n\n") || "No standard project metadata found.";
}

async function defaultGitStatus(workspace: string): Promise<string> {
  try {
    const result = await execFileAsync("git", ["-C", workspace, "status", "--short"], {
      timeout: 2000,
      maxBuffer: 64 * 1024,
    });
    return result.stdout.trim();
  } catch {
    return "unavailable";
  }
}
