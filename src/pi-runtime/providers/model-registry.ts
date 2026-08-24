export type ModelInputType = "text" | "image" | "audio" | "video";

export type MetadataValue =
  | string
  | number
  | boolean
  | null
  | readonly MetadataValue[]
  | { readonly [key: string]: MetadataValue };

export type RegistryMetadata = Readonly<Record<string, MetadataValue>>;
export type ModelMetadata = RegistryMetadata;

export interface ModelPricing {
  inputPerMillion?: number;
  outputPerMillion?: number;
  cacheReadPerMillion?: number;
  cacheWritePerMillion?: number;
}

export interface ModelCapabilities {
  inputTypes: ModelInputType[];
  toolCalling: boolean;
  thinking: boolean;
  contextWindow: number;
  maxTokens: number;
  pricing: ModelPricing;
}

export interface ModelDefinition {
  provider: string;
  id: string;
  name?: string;
  metadata?: RegistryMetadata;
  capabilities: ModelCapabilities;
}

export interface ModelFilter {
  provider?: string;
  id?: string;
  inputType?: ModelInputType;
  toolCalling?: boolean;
  thinking?: boolean;
}

export type ModelSelection = ModelFilter;

export class ModelRegistry {
  private readonly models = new Map<string, ModelDefinition>();

  public constructor(models: readonly ModelDefinition[] = []) {
    for (const model of models) {
      this.register(model);
    }
  }

  public register(model: ModelDefinition): () => void {
    const stored = cloneModel(model);
    const key = this.key(stored.provider, stored.id);
    if (this.models.has(key)) {
      throw new Error(`Model already registered: ${stored.provider}/${stored.id}`);
    }
    this.models.set(key, stored);
    return () => {
      if (this.models.get(key) === stored) {
        this.models.delete(key);
      }
    };
  }

  public list(filter: ModelFilter = {}): ModelDefinition[] {
    return [...this.models.values()].filter((model) => this.matches(model, filter));
  }

  public select(selection: ModelSelection): ModelDefinition | undefined {
    return this.list(selection)[0];
  }

  public scope(provider: string): ModelDefinition[] {
    return this.list({ provider });
  }

  private key(provider: string, id: string): string {
    return `${provider}\u0000${id}`;
  }

  private matches(model: ModelDefinition, filter: ModelFilter): boolean {
    return (
      (filter.provider === undefined || model.provider === filter.provider) &&
      (filter.id === undefined || model.id === filter.id) &&
      (filter.inputType === undefined ||
        model.capabilities.inputTypes.includes(filter.inputType)) &&
      (filter.toolCalling === undefined ||
        model.capabilities.toolCalling === filter.toolCalling) &&
      (filter.thinking === undefined || model.capabilities.thinking === filter.thinking)
    );
  }
}

export function cloneAndFreezeMetadata(
  metadata: RegistryMetadata | undefined,
): RegistryMetadata | undefined {
  if (metadata === undefined) return undefined;
  validateMetadata(metadata);
  return cloneMetadataObject(metadata);
}

export function validateMetadata(value: unknown): asserts value is RegistryMetadata {
  validateMetadataValue(value, "metadata");
}

function cloneModel(model: ModelDefinition): ModelDefinition {
  if (!model || typeof model !== "object") {
    throw new TypeError("Model registration must be an object");
  }
  if (!model.provider || !model.id) {
    throw new TypeError("Model registration requires provider and id");
  }
  if (model.name !== undefined && typeof model.name !== "string") {
    throw new TypeError("Model name must be a string");
  }
  const capabilities = cloneCapabilities(model.capabilities);
  const stored: ModelDefinition = {
    provider: model.provider,
    id: model.id,
    capabilities,
    ...(model.name === undefined ? {} : { name: model.name }),
    ...(model.metadata === undefined
      ? {}
      : { metadata: cloneAndFreezeMetadata(model.metadata) }),
  };
  return Object.freeze(stored);
}

function cloneCapabilities(capabilities: ModelCapabilities): ModelCapabilities {
  if (!capabilities || typeof capabilities !== "object") {
    throw new TypeError("Model capabilities are required");
  }
  if (
    !Array.isArray(capabilities.inputTypes) ||
    capabilities.inputTypes.some((type) => !isModelInputType(type))
  ) {
    throw new TypeError("Model inputTypes must contain supported input types");
  }
  if (typeof capabilities.toolCalling !== "boolean") {
    throw new TypeError("Model toolCalling must be a boolean");
  }
  if (typeof capabilities.thinking !== "boolean") {
    throw new TypeError("Model thinking must be a boolean");
  }
  validateNonNegativeInteger(capabilities.contextWindow, "contextWindow", false);
  validateNonNegativeInteger(capabilities.maxTokens, "maxTokens", false);
  const pricing = clonePricing(capabilities.pricing);
  const stored: ModelCapabilities = {
    inputTypes: [...capabilities.inputTypes],
    toolCalling: capabilities.toolCalling,
    thinking: capabilities.thinking,
    contextWindow: capabilities.contextWindow,
    maxTokens: capabilities.maxTokens,
    pricing,
  };
  Object.freeze(stored.inputTypes);
  Object.freeze(stored.pricing);
  return Object.freeze(stored);
}

function clonePricing(pricing: ModelPricing): ModelPricing {
  if (!pricing || typeof pricing !== "object" || Array.isArray(pricing)) {
    throw new TypeError("Model pricing must be an object");
  }
  const fields: (keyof ModelPricing)[] = [
    "inputPerMillion",
    "outputPerMillion",
    "cacheReadPerMillion",
    "cacheWritePerMillion",
  ];
  const stored: ModelPricing = {};
  for (const field of fields) {
    const value = pricing[field];
    if (value !== undefined) {
      validateNonNegativeNumber(value, field);
      stored[field] = value;
    }
  }
  return stored;
}

function validateMetadataValue(value: unknown, path: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return;
  }
  if (typeof value === "number") {
    if (Number.isFinite(value)) return;
    throw new TypeError(`${path} numbers must be finite`);
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateMetadataValue(item, `${path}[${index}]`));
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      validateMetadataValue(item, `${path}.${key}`);
    }
    return;
  }
  throw new TypeError(`${path} must contain JSON-compatible values`);
}

function cloneMetadataObject(value: RegistryMetadata): RegistryMetadata {
  const cloned = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, cloneMetadataValue(item)]),
  ) as RegistryMetadata;
  return Object.freeze(cloned);
}

function cloneMetadataValue(value: MetadataValue): MetadataValue {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((item) => cloneMetadataValue(item)));
  }
  if (isPlainObject(value)) {
    return cloneMetadataObject(value as RegistryMetadata);
  }
  return value;
}

function isModelInputType(value: unknown): value is ModelInputType {
  return (
    value === "text" || value === "image" || value === "audio" || value === "video"
  );
}

function validateNonNegativeInteger(
  value: number,
  name: string,
  allowZero: boolean,
): void {
  if (
    !Number.isInteger(value) ||
    !Number.isFinite(value) ||
    value < 0 ||
    (!allowZero && value === 0)
  ) {
    throw new TypeError(`${name} must be a positive integer`);
  }
}

function validateNonNegativeNumber(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} must be a finite non-negative number`);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}
