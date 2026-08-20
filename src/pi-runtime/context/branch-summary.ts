import type { BranchSummaryEntry } from "../protocol/entries.js";
import type { BranchSummaryMessage, JsonValue, Usage } from "../protocol/messages.js";

export interface BranchSummaryOptions {
  id?: string;
  parentId?: string | null;
  timestamp?: string;
  details?: JsonValue;
  usage?: Usage;
  fromHook?: boolean;
}

export function createBranchSummaryEntry(
  fromId: string,
  summary: string,
  options: BranchSummaryOptions = {},
): BranchSummaryEntry {
  return {
    type: "branch_summary",
    id: options.id ?? `branch-summary-${fromId}`,
    parentId: options.parentId ?? null,
    timestamp: options.timestamp ?? new Date(0).toISOString(),
    fromId,
    summary,
    ...(options.details === undefined ? {} : { details: options.details }),
    ...(options.usage === undefined ? {} : { usage: options.usage }),
    ...(options.fromHook === undefined ? {} : { fromHook: options.fromHook }),
  };
}

export function createBranchSummaryMessage(
  fromId: string,
  summary: string,
  timestamp: string,
): BranchSummaryMessage {
  return {
    role: "branchSummary",
    fromId,
    summary,
    timestamp: Date.parse(timestamp),
  };
}
