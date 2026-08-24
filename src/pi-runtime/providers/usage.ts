import type { ModelPricing } from "./model-registry.js";

export interface UsageRecord {
  provider: string;
  model: string;
  sessionId?: string;
  requestId?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  contextTokens?: number;
  contextWindow?: number;
  pricing: ModelPricing;
  metadata?: unknown;
}

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  context?: {
    latestTokens: number;
    contextWindow: number;
    utilization: number;
  };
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
  cost: UsageSummary["cost"];
  context?: UsageSummary["context"];
  metadata?: unknown;
}

export class UsageTracker {
  private readonly records: UsageRecord[] = [];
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
    this.records.push({
      ...record,
      cacheReadTokens: record.cacheReadTokens ?? 0,
      cacheWriteTokens: record.cacheWriteTokens ?? 0,
      metadata:
        record.metadata === undefined ? undefined : redactTelemetry(record.metadata),
    });
  }

  public summary(sessionId?: string): UsageSummary {
    const records = this.records.filter(
      (record) => sessionId === undefined || record.sessionId === sessionId,
    );
    const inputTokens = sum(records, "inputTokens");
    const outputTokens = sum(records, "outputTokens");
    const cacheReadTokens = sum(records, "cacheReadTokens");
    const cacheWriteTokens = sum(records, "cacheWriteTokens");
    const cost = {
      input: this.round(
        records.reduce(
          (total, record) =>
            total + tokenCost(record.inputTokens, record.pricing.inputPerMillion),
          0,
        ),
      ),
      output: this.round(
        records.reduce(
          (total, record) =>
            total + tokenCost(record.outputTokens, record.pricing.outputPerMillion),
          0,
        ),
      ),
      cacheRead: this.round(
        records.reduce(
          (total, record) =>
            total +
            tokenCost(record.cacheReadTokens ?? 0, record.pricing.cacheReadPerMillion),
          0,
        ),
      ),
      cacheWrite: this.round(
        records.reduce(
          (total, record) =>
            total +
            tokenCost(
              record.cacheWriteTokens ?? 0,
              record.pricing.cacheWritePerMillion,
            ),
          0,
        ),
      ),
      total: 0,
    };
    cost.total = this.round(
      cost.input + cost.output + cost.cacheRead + cost.cacheWrite,
    );
    const latest = records.at(-1);
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
      cost,
      ...(latest?.contextTokens === undefined || latest.contextWindow === undefined
        ? {}
        : {
            context: {
              latestTokens: latest.contextTokens,
              contextWindow: latest.contextWindow,
              utilization: this.roundRatio(latest.contextTokens / latest.contextWindow),
            },
          }),
    };
  }

  public redactedTelemetry(): UsageTelemetry[] {
    if (!this.telemetryEnabled) return [];
    return this.records.map((record) => {
      return {
        type: "usage",
        provider: record.provider,
        model: record.model,
        ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
        ...(record.requestId === undefined ? {} : { requestId: record.requestId }),
        inputTokens: record.inputTokens,
        outputTokens: record.outputTokens,
        cacheReadTokens: record.cacheReadTokens ?? 0,
        cacheWriteTokens: record.cacheWriteTokens ?? 0,
        cost: costForRecord(record, this.costPrecision),
        ...(record.contextTokens === undefined || record.contextWindow === undefined
          ? {}
          : {
              context: {
                latestTokens: record.contextTokens,
                contextWindow: record.contextWindow,
                utilization: this.roundRatio(
                  record.contextTokens / record.contextWindow,
                ),
              },
            }),
        ...(record.metadata === undefined
          ? {}
          : { metadata: redactTelemetry(record.metadata) }),
      };
    });
  }

  private round(value: number): number {
    const factor = 10 ** this.costPrecision;
    return Math.round((value + Number.EPSILON) * factor) / factor;
  }

  private roundRatio(value: number): number {
    return Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;
  }
}

function costForRecord(record: UsageRecord, precision: number): UsageSummary["cost"] {
  const round = (value: number) => {
    const factor = 10 ** precision;
    return Math.round((value + Number.EPSILON) * factor) / factor;
  };
  const input = round(tokenCost(record.inputTokens, record.pricing.inputPerMillion));
  const output = round(tokenCost(record.outputTokens, record.pricing.outputPerMillion));
  const cacheRead = round(
    tokenCost(record.cacheReadTokens ?? 0, record.pricing.cacheReadPerMillion),
  );
  const cacheWrite = round(
    tokenCost(record.cacheWriteTokens ?? 0, record.pricing.cacheWritePerMillion),
  );
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    total: round(input + output + cacheRead + cacheWrite),
  };
}

function tokenCost(tokens: number, pricePerMillion: number): number {
  return (tokens * pricePerMillion) / 1_000_000;
}

function sum(records: UsageRecord[], key: keyof UsageRecord): number {
  return records.reduce((total, record) => total + Number(record[key] ?? 0), 0);
}

function validateRecord(record: UsageRecord): void {
  const numbers = [
    record.inputTokens,
    record.outputTokens,
    record.cacheReadTokens ?? 0,
    record.cacheWriteTokens ?? 0,
    record.contextTokens ?? 0,
    record.contextWindow ?? 0,
    record.pricing.inputPerMillion,
    record.pricing.outputPerMillion,
    record.pricing.cacheReadPerMillion,
    record.pricing.cacheWritePerMillion,
  ];
  if (numbers.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new RangeError("Usage values and pricing must be finite and non-negative");
  }
  if (record.contextWindow !== undefined && record.contextWindow === 0) {
    throw new RangeError("contextWindow must be greater than zero");
  }
}

export function redactTelemetry(value: unknown, key?: string): unknown {
  if (isSensitiveKey(key)) return "[REDACTED]";
  if (Array.isArray(value)) return value.map((item) => redactTelemetry(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        redactTelemetry(entryValue, entryKey),
      ]),
    );
  }
  return value;
}

function isSensitiveKey(key: string | undefined): boolean {
  return (
    key !== undefined &&
    /api.?key|access.?token|authorization|password|secret|credential|prompt|content|file|session.*(entry|data)/i.test(
      key,
    )
  );
}
