export type SummaryStatus = "completed" | "failed" | "budget-exhausted";

export interface ResultSummary {
  status: SummaryStatus;
  task: string;
  turns: number;
  toolCalls: number;
  repairs: number;
  tests: { passed: boolean | null; failures: string[] };
  remainingFailures: string[];
}

export interface ResultSummaryInput {
  task: string;
  turns: number;
  toolCalls: number;
  repairs: number;
  testPassed: boolean | null;
  failures: string[];
  status: SummaryStatus;
}

export function createResultSummary(input: ResultSummaryInput): ResultSummary {
  return {
    status: input.status,
    task: input.task,
    turns: input.turns,
    toolCalls: input.toolCalls,
    repairs: input.repairs,
    tests: { passed: input.testPassed, failures: [...input.failures] },
    remainingFailures: [...input.failures],
  };
}

export function formatResultSummary(summary: ResultSummary): string {
  return JSON.stringify(summary);
}
