export type ModelInputType = "text" | "image" | "audio" | "video";

export interface ModelPricing {
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion: number;
  cacheWritePerMillion: number;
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
    const key = this.key(model.provider, model.id);
    if (this.models.has(key)) {
      throw new Error(`Model already registered: ${model.provider}/${model.id}`);
    }
    this.models.set(key, model);
    return () => {
      if (this.models.get(key) === model) {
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
