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
    this.byName = new Map(tools.map((tool) => [tool.name, tool]));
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
    const input = JSON.parse(rawArguments) as unknown;
    return tool.execute(input, { ...context, guard: this.guard });
  }
}

export function createFinalToolRegistry(workspaceRoot: string): FinalToolRegistry {
  return new FinalToolRegistry(new WorkspaceGuard(workspaceRoot));
}
