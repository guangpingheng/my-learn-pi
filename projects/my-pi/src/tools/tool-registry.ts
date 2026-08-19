import type { ToolDefinition } from "../../../../src/protocol/messages.js";
import type {
  ToolExecutionContext,
  ToolExecutionResult,
  ToolRegistry,
} from "../agent/task-loop.js";
import { createApplyPatchTool } from "./apply-patch.js";
import { createGitTools } from "./git-tools.js";
import { createListFilesTool } from "./list-files.js";
import { createReadFileTool } from "./read-file.js";
import { createRunCommandTool } from "./run-command.js";
import { createSearchFilesTool } from "./search-files.js";
import { createWriteFileTool } from "./write-file.js";
import type { FinalTool } from "./tool-types.js";
import { WorkspaceGuard } from "../workspace/workspace-guard.js";
import { validateArguments, validateSchema } from "./schema-validation.js";

export class FinalToolRegistry implements ToolRegistry {
  private readonly byName: ReadonlyMap<string, FinalTool>;

  public constructor(
    private readonly guard: WorkspaceGuard,
    tools: FinalTool[] = [
      createReadFileTool(),
      createWriteFileTool(),
      createApplyPatchTool(),
      createListFilesTool(),
      createSearchFilesTool(),
      createRunCommandTool(),
      ...createGitTools(),
    ],
  ) {
    const entries: Array<[string, FinalTool]> = [];
    for (const tool of tools) {
      if (!tool.name || thisHas(entries, tool.name)) {
        throw new Error(`Duplicate final-agent tool: ${tool.name}`);
      }
      if (!tool.description)
        throw new TypeError(`Tool ${tool.name} requires a description`);
      validateSchema(tool.parameters);
      entries.push([tool.name, tool]);
    }
    this.byName = new Map(entries);
  }

  public schemas(): ToolDefinition[] {
    return [...this.byName.values()].map(({ name, description, parameters }) => ({
      name,
      description,
      parameters: structuredClone(parameters),
    }));
  }

  public async execute(
    name: string,
    rawArguments: string,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const tool = this.byName.get(name);
    if (!tool) throw new Error(`Unknown final-agent tool: ${name}`);
    let input: unknown;
    try {
      input = JSON.parse(rawArguments) as unknown;
    } catch (error) {
      throw new TypeError(`Malformed arguments for ${name}`, { cause: error });
    }
    const toolDefinition = this.byName.get(name)!;
    validateArguments(input, toolDefinition.parameters);
    return tool.execute(input, { ...context, guard: this.guard });
  }
}

function thisHas(entries: Array<[string, FinalTool]>, name: string): boolean {
  return entries.some(([entryName]) => entryName === name);
}

export function createFinalToolRegistry(workspaceRoot: string): FinalToolRegistry {
  return new FinalToolRegistry(new WorkspaceGuard(workspaceRoot));
}
