export type ApplicationEvent =
  | { type: "approval-request"; operation: string }
  | { type: "approval-result"; operation: string; approved: boolean }
  | { type: "tool-progress"; message: string }
  | { type: "diff-summary"; summary: string }
  | { type: "final-result"; summary: string };
