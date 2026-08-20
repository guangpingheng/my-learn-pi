import { randomUUID } from "node:crypto";

import type { CompactionEntry } from "../protocol/entries.js";
import type { AgentMessage, JsonValue, Usage } from "../protocol/messages.js";
import type { SessionManager } from "../session/session-manager.js";

export interface CompactionPreparation {
  summary: string;
  firstKeptEntryId?: string;
  tokensBefore: number;
  retainedTail?: AgentMessage[];
  details?: JsonValue;
  usage?: Usage;
  fromHook?: boolean;
}

export interface CompactionOptions {
  id?: string;
  timestamp?: string;
  firstKeptEntryId?: string;
}

export class CompactionManager {
  public constructor(private readonly session: SessionManager) {}

  public async compact(
    preparation: CompactionPreparation,
    options: CompactionOptions = {},
  ): Promise<CompactionEntry> {
    const firstKeptEntryId =
      preparation.firstKeptEntryId ??
      options.firstKeptEntryId ??
      this.session.getLeafId() ??
      "";
    if (!firstKeptEntryId) throw new Error("Compaction requires firstKeptEntryId");
    return this.session.appendCompaction({
      ...preparation,
      firstKeptEntryId,
      id: options.id ?? randomUUID(),
      timestamp: options.timestamp,
    });
  }
}
