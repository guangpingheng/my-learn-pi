import {
  isSessionEntry,
  type CustomMessageEntry,
  type SessionEntry,
  type SessionHeader,
} from "../protocol/entries.js";
import {
  type LegacySessionMessageEntry,
  type SessionDocument,
  type SessionDocumentEntry,
} from "./jsonl-codec.js";

export interface MigrationResult {
  document: SessionDocument;
  migratedFrom: SessionHeader["version"] | undefined;
  diagnostics: string[];
  invalidTail: string[];
}

export function migrateSession(document: SessionDocument): MigrationResult {
  const diagnostics: string[] = [];
  const migratedFrom =
    document.header.version === 3 ? undefined : document.header.version;
  let entries: SessionDocumentEntry[] = [...document.entries];
  let version = document.header.version;

  if (version === 1) {
    entries = migrateV1Entries(entries, diagnostics);
    version = 2;
  }
  if (version === 2) {
    entries = entries.flatMap((entry, index) => {
      const migrated = migrateV2Entry(entry, index, diagnostics);
      return migrated === undefined ? [] : [migrated];
    });
    version = 3;
  }

  const migratedDocument: SessionDocument = {
    header: { ...document.header, version },
    entries,
    ...(document.invalidTail === undefined
      ? {}
      : { invalidTail: document.invalidTail }),
  };

  return {
    document: migratedDocument,
    migratedFrom,
    diagnostics,
    invalidTail: document.invalidTail ?? [],
  };
}

export function formatSessionInspection(result: MigrationResult): string {
  const { document } = result;
  const activeLeaf = document.entries.at(-1);
  const lines = [
    `session ${document.header.id}`,
    `version ${document.header.version}`,
    `migrated from: ${result.migratedFrom ?? "none"}`,
    `diagnostics: ${result.diagnostics.length === 0 ? "none" : result.diagnostics.join("; ")}`,
    `active leaf: ${activeLeaf && "id" in activeLeaf ? activeLeaf.id : "none"}`,
  ];

  for (const entry of document.entries) {
    if ("id" in entry && "parentId" in entry) {
      lines.push(`- ${entry.id} (parent: ${entry.parentId ?? "none"})`);
    }
  }
  return lines.join("\n");
}

function migrateV1Entries(
  entries: SessionDocumentEntry[],
  diagnostics: string[],
): SessionDocumentEntry[] {
  let parentId: string | null = null;
  return entries.flatMap((entry, index): SessionDocumentEntry[] => {
    if (isLegacyEntry(entry)) {
      const id = `v1-entry-${index + 1}`;
      const migrated: SessionEntry = {
        type: "message",
        id,
        parentId,
        timestamp: entry.timestamp,
        message: entry.message,
      };
      parentId = id;
      return [migrated];
    }
    if (!isSessionEntry(entry)) {
      diagnostics.push(
        `ignored invalid v1 entry at index ${index}: ${describeDiscriminator(entry)}`,
      );
      return [];
    }
    const id = `v1-entry-${index + 1}`;
    const migrated = { ...entry, id, parentId };
    parentId = id;
    return [migrated];
  });
}

function migrateV2Entry(
  entry: SessionDocumentEntry,
  index: number,
  diagnostics: string[],
): SessionDocumentEntry | undefined {
  if (!isSessionEntry(entry)) {
    diagnostics.push(
      `ignored invalid v2 entry at index ${index}: ${describeDiscriminator(entry)}`,
    );
    return undefined;
  }
  if (entry.type !== "message" || entry.message.role !== "custom") {
    return entry;
  }

  const customMessage: CustomMessageEntry = {
    type: "custom_message",
    id: entry.id,
    parentId: entry.parentId,
    timestamp: entry.timestamp,
    customType: entry.message.customType,
    content: entry.message.content,
    display: entry.message.display,
    ...(entry.message.details === undefined ? {} : { details: entry.message.details }),
  };
  return customMessage;
}

function isLegacyEntry(
  entry: SessionDocumentEntry,
): entry is LegacySessionMessageEntry {
  return !Object.hasOwn(entry, "id") && entry.type === "message";
}

function describeDiscriminator(value: unknown): string {
  if (isRecord(value) && typeof value.type === "string") {
    return `type "${value.type}"`;
  }
  return "missing type discriminator";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
