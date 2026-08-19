import type { SnapshotDiffFile } from "../workspace/snapshots.js";

export type ApplicationEvent =
  | { type: "approval-request"; operation: string }
  | { type: "approval-result"; operation: string; approved: boolean }
  | { type: "tool-progress"; message: string }
  | { type: "diff-summary"; summary: string; files?: SnapshotDiffFile[] }
  | {
      type: "audit";
      operation: string;
      outcome: "started" | "completed" | "failed" | "cancelled";
      requestId?: string;
      sessionId?: string;
    }
  | { type: "final-result"; summary: string };
