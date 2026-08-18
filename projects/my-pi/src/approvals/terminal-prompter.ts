import { createInterface } from "node:readline/promises";
import { stdin, stderr } from "node:process";

import type { ApprovalOperation } from "./approval-policy.js";

export interface TerminalPrompterOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  interactive?: boolean;
}

export class TerminalPrompter {
  private readonly input: NodeJS.ReadableStream;
  private readonly output: NodeJS.WritableStream;
  private readonly interactive: boolean;

  public constructor(options: TerminalPrompterOptions = {}) {
    this.input = options.input ?? stdin;
    this.output = options.output ?? stderr;
    this.interactive = options.interactive ?? Boolean(process.stdin.isTTY);
  }

  public async confirm(operation: ApprovalOperation): Promise<boolean> {
    if (!this.interactive) {
      return false;
    }
    const prompt = createInterface({ input: this.input, output: this.output });
    try {
      const answer = await prompt.question(
        `[approval required] ${operation.description ?? describe(operation)} [y/N] `,
      );
      return /^y(?:es)?$/iu.test(answer.trim());
    } finally {
      prompt.close();
    }
  }
}

function describe(operation: ApprovalOperation): string {
  return operation.command ?? operation.path ?? operation.kind;
}
