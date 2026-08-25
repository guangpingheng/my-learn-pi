import type { ModelPricing } from "./model-registry.js";

export type UsageUpdateMode = "snapshot" | "delta";

/**
 * A requestId identifies one logical request. Snapshots replace/merge the
 * latest state for that request; deltas are accepted once and duplicate
 * requestIds are ignored. Records without requestId are independent deltas.
 * record() is synchronous, so same-request updates are applied in call order.
 */
export interface UsageRecord {
  provider: string;
  model: string;
  sessionId?: string;
  requestId?: string;
  updateMode?: UsageUpdateMode;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  contextTokens?: number;
  contextWindow?: number;
  pricing?: ModelPricing;
  metadata?: unknown;
}

export interface UsageCost {
  input: number | undefined;
  output: number | undefined;
  cacheRead: number | undefined;
  cacheWrite: number | undefined;
  total: number | undefined;
  unknown: boolean;
  diagnostics: string[];
}

export interface UsageContext {
  latestTokens: number;
  contextWindow: number;
  utilization: number;
  overflow: boolean;
  overflowTokens: number;
}

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cost: UsageCost;
  context?: UsageContext;
}

export interface UsageTrackerOptions {
  costPrecision?: number;
  telemetryEnabled?: boolean;
}

export interface UsageTelemetry {
  type: "usage";
  provider: string;
  model: string;
  sessionId?: string;
  requestId?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cost: UsageCost;
  context?: UsageContext;
  metadata?: unknown;
}

interface StoredUsageRecord {
  provider: string;
  model: string;
  sessionId?: string;
  requestId?: string;
  updateMode: UsageUpdateMode;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  contextTokens?: number;
  contextWindow?: number;
  pricing: ModelPricing;
  metadata?: unknown;
}

export class UsageTracker {
  private readonly requestRecords = new Map<string, StoredUsageRecord>();
  private readonly orderedRecords: StoredUsageRecord[] = [];
  private readonly costPrecision: number;
  private readonly telemetryEnabled: boolean;

  public constructor(options: UsageTrackerOptions = {}) {
    this.costPrecision = options.costPrecision ?? 6;
    if (!Number.isInteger(this.costPrecision) || this.costPrecision < 0) {
      throw new RangeError("costPrecision must be a non-negative integer");
    }
    this.telemetryEnabled = options.telemetryEnabled ?? false;
  }

  public record(record: UsageRecord): void {
    validateRecord(record);
    const updateMode = record.updateMode ?? "delta";
    if (record.requestId === undefined) {
      this.orderedRecords.push(normalizeRecord(record, updateMode));
      return;
    }

    const previous = this.requestRecords.get(record.requestId);
    if (previous === undefined) {
      const next = normalizeRecord(record, updateMode);
      this.requestRecords.set(record.requestId, next);
      this.orderedRecords.push(next);
      return;
    }
    if (previous.updateMode !== updateMode) {
      throw new TypeError(
        `Request ${record.requestId} cannot change update mode from ${previous.updateMode} to ${updateMode}`,
      );
    }
    if (updateMode === "delta") {
      return;
    }
    const next = mergeSnapshot(previous, record);
    this.requestRecords.set(record.requestId, next);
    this.orderedRecords[this.orderedRecords.indexOf(previous)] = next;
  }

  public summary(sessionId?: string): UsageSummary {
    const records = this.records().filter(
      (record) => sessionId === undefined || record.sessionId === sessionId,
    );
    const inputTokens = sum(records, "inputTokens");
    const outputTokens = sum(records, "outputTokens");
    const cacheReadTokens = sum(records, "cacheReadTokens");
    const cacheWriteTokens = sum(records, "cacheWriteTokens");
    const latest = [...records]
      .reverse()
      .find(
        (record) =>
          record.contextTokens !== undefined && record.contextWindow !== undefined,
      );
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
      cost: calculateCost(records, this.costPrecision),
      ...(latest === undefined ? {} : { context: contextFor(latest) }),
    };
  }

  public redactedTelemetry(): UsageTelemetry[] {
    if (!this.telemetryEnabled) return [];
    return this.records().map((record) => ({
      type: "usage",
      provider: record.provider,
      model: record.model,
      ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
      ...(record.requestId === undefined ? {} : { requestId: record.requestId }),
      inputTokens: record.inputTokens,
      outputTokens: record.outputTokens,
      cacheReadTokens: record.cacheReadTokens,
      cacheWriteTokens: record.cacheWriteTokens,
      cost: calculateCost([record], this.costPrecision),
      ...(contextFor(record) === undefined ? {} : { context: contextFor(record) }),
      ...(record.metadata === undefined
        ? {}
        : { metadata: redactTelemetry(record.metadata) }),
    }));
  }

  private records(): StoredUsageRecord[] {
    return [...this.orderedRecords];
  }
}

function normalizeRecord(
  record: UsageRecord,
  updateMode: UsageUpdateMode,
): StoredUsageRecord {
  return {
    provider: record.provider,
    model: record.model,
    ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
    ...(record.requestId === undefined ? {} : { requestId: record.requestId }),
    updateMode,
    inputTokens: record.inputTokens ?? 0,
    outputTokens: record.outputTokens ?? 0,
    cacheReadTokens: record.cacheReadTokens ?? 0,
    cacheWriteTokens: record.cacheWriteTokens ?? 0,
    ...(record.contextTokens === undefined
      ? {}
      : { contextTokens: record.contextTokens }),
    ...(record.contextWindow === undefined
      ? {}
      : { contextWindow: record.contextWindow }),
    pricing: { ...(record.pricing ?? {}) },
    ...(record.metadata === undefined
      ? {}
      : { metadata: redactTelemetry(record.metadata) }),
  };
}

function mergeSnapshot(
  previous: StoredUsageRecord,
  update: UsageRecord,
): StoredUsageRecord {
  const next = normalizeRecord(update, "snapshot");
  return {
    ...previous,
    ...next,
    sessionId: update.sessionId === undefined ? previous.sessionId : update.sessionId,
    inputTokens:
      update.inputTokens === undefined ? previous.inputTokens : next.inputTokens,
    outputTokens:
      update.outputTokens === undefined ? previous.outputTokens : next.outputTokens,
    cacheReadTokens:
      update.cacheReadTokens === undefined
        ? previous.cacheReadTokens
        : next.cacheReadTokens,
    cacheWriteTokens:
      update.cacheWriteTokens === undefined
        ? previous.cacheWriteTokens
        : next.cacheWriteTokens,
    contextTokens:
      update.contextTokens === undefined ? previous.contextTokens : next.contextTokens,
    contextWindow:
      update.contextWindow === undefined ? previous.contextWindow : next.contextWindow,
    pricing: { ...previous.pricing, ...(update.pricing ?? {}) },
    metadata: update.metadata === undefined ? previous.metadata : next.metadata,
  };
}

function calculateCost(records: StoredUsageRecord[], precision: number): UsageCost {
  const componentNames = [
    ["input", "inputPerMillion", "inputTokens"],
    ["output", "outputPerMillion", "outputTokens"],
    ["cacheRead", "cacheReadPerMillion", "cacheReadTokens"],
    ["cacheWrite", "cacheWritePerMillion", "cacheWriteTokens"],
  ] as const;
  const raw: Record<(typeof componentNames)[number][0], number> = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  };
  const unknown = new Set<string>();
  for (const [name, priceKey, tokenKey] of componentNames) {
    for (const record of records) {
      const price = record.pricing[priceKey];
      if (price === undefined) {
        unknown.add(`${name} price is unknown`);
      } else {
        raw[name] += tokenCost(record[tokenKey], price);
      }
    }
  }
  const diagnostics = componentNames
    .map(([name]) => `${name} price is unknown`)
    .filter((diagnostic) => unknown.has(diagnostic));
  return {
    input: unknown.has("input price is unknown") ? undefined : raw.input,
    output: unknown.has("output price is unknown") ? undefined : raw.output,
    cacheRead: unknown.has("cacheRead price is unknown") ? undefined : raw.cacheRead,
    cacheWrite: unknown.has("cacheWrite price is unknown") ? undefined : raw.cacheWrite,
    total:
      diagnostics.length === 0
        ? round(raw.input + raw.output + raw.cacheRead + raw.cacheWrite, precision)
        : undefined,
    unknown: diagnostics.length > 0,
    diagnostics,
  };
}

function contextFor(record: StoredUsageRecord): UsageContext | undefined {
  if (record.contextTokens === undefined || record.contextWindow === undefined) {
    return undefined;
  }
  const overflowTokens = Math.max(0, record.contextTokens - record.contextWindow);
  return {
    latestTokens: record.contextTokens,
    contextWindow: record.contextWindow,
    utilization: Math.min(1, roundRatio(record.contextTokens / record.contextWindow)),
    overflow: overflowTokens > 0,
    overflowTokens,
  };
}

function tokenCost(tokens: number, pricePerMillion: number): number {
  return (tokens * pricePerMillion) / 1_000_000;
}

function sum(records: StoredUsageRecord[], key: keyof StoredUsageRecord): number {
  return records.reduce((total, record) => total + Number(record[key] ?? 0), 0);
}

function round(value: number, precision: number): number {
  const factor = 10 ** precision;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function roundRatio(value: number): number {
  return Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;
}

function validateRecord(record: UsageRecord): void {
  if (!record || typeof record.provider !== "string" || record.provider.length === 0) {
    throw new TypeError("Usage provider is required");
  }
  if (!record.model || typeof record.model !== "string") {
    throw new TypeError("Usage model is required");
  }
  if (record.updateMode !== undefined && !isUpdateMode(record.updateMode)) {
    throw new TypeError("Usage updateMode must be snapshot or delta");
  }
  const numbers = [
    record.inputTokens,
    record.outputTokens,
    record.cacheReadTokens,
    record.cacheWriteTokens,
    record.contextTokens,
    record.contextWindow,
  ];
  if (
    numbers.some(
      (value) => value !== undefined && (!Number.isFinite(value) || value < 0),
    )
  ) {
    throw new RangeError("Usage token values must be finite and non-negative");
  }
  if (record.contextWindow !== undefined && record.contextWindow === 0) {
    throw new RangeError("contextWindow must be greater than zero");
  }
  if (record.pricing !== undefined) {
    for (const value of Object.values(record.pricing)) {
      if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
        throw new RangeError("Usage pricing must be finite and non-negative");
      }
    }
  }
}

function isUpdateMode(value: unknown): value is UsageUpdateMode {
  return value === "snapshot" || value === "delta";
}

export function redactTelemetry(
  value: unknown,
  key?: string,
  active = new WeakSet<object>(),
): unknown {
  if (isSensitiveKey(key)) return "[REDACTED]";
  if (typeof value === "string") return redactSecretText(value);
  if (Array.isArray(value)) {
    if (active.has(value)) return "[Circular]";
    active.add(value);
    const result = value.map((item) => redactTelemetry(item, undefined, active));
    active.delete(value);
    return result;
  }
  if (value && typeof value === "object") {
    if (active.has(value)) return "[Circular]";
    active.add(value);
    const result = Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        redactTelemetry(entryValue, entryKey, active),
      ]),
    );
    active.delete(value);
    return result;
  }
  return value;
}

function redactSecretText(value: string): string {
  return value
    .replace(/\bBearer\s+[^\s,;]+/giu, "Bearer [REDACTED]")
    .replace(/\b(?:sk|pk)-[A-Za-z0-9_-]+\b/gu, "[REDACTED]")
    .replace(
      /(api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|auth(?:orization)?|token|secret|credential)\s*[:=]\s*(?!Bearer\s)[^\s,;]+/giu,
      "$1=[REDACTED]",
    );
}

function isSensitiveKey(key: string | undefined): boolean {
  if (key === undefined) return false;
  const normalized = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
  return (
    normalized === "apikey" ||
    normalized === "accesstoken" ||
    normalized === "authtoken" ||
    normalized === "refreshtoken" ||
    normalized === "token" ||
    normalized === "authheader" ||
    normalized === "authorization" ||
    normalized === "secret" ||
    normalized === "password" ||
    normalized === "key" ||
    normalized === "credential" ||
    normalized === "credentials" ||
    normalized === "headers" ||
    normalized === "prompt" ||
    normalized === "prompts" ||
    normalized === "content" ||
    normalized === "messages" ||
    normalized === "file" ||
    normalized === "files" ||
    normalized === "values" ||
    normalized === "value" ||
    normalized === "sessionprivate" ||
    normalized === "sessiondata" ||
    normalized === "sessionentry" ||
    normalized === "private" ||
    normalized.includes("apikey") ||
    normalized.includes("accesstoken") ||
    normalized.includes("authtoken") ||
    normalized.includes("refreshtoken")
  );
}
