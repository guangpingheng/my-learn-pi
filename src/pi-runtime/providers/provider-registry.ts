import { AuthenticationError } from "../../llm/provider.js";
import type { ModelProvider, ModelRequest, ProviderError } from "../../llm/provider.js";
import { OpenAICompatibleProvider } from "../../llm/openai-compatible-provider.js";
import { AuthStore, type AuthProfile, type AuthStoreOptions } from "./auth-store.js";
import type {
  ModelCapabilities,
  ModelDefinition,
  ModelRegistry,
} from "./model-registry.js";

export { AuthenticationError } from "../../llm/provider.js";

export interface ProviderAdapterContext {
  providerId: string;
  model: ModelDefinition;
  auth: AuthProfile | undefined;
}

export interface ProviderAdapter {
  readonly protocol: string;
  create(context: ProviderAdapterContext): ModelProvider;
}

export interface ProviderRegistration {
  id: string;
  adapter: ProviderAdapter;
  requiresAuth?: boolean;
}

export interface ProviderRequest {
  provider: string;
  model: string;
  request: ModelRequest;
}

export interface ResolvedProviderRequest extends ProviderRequest {
  adapter: ProviderAdapter;
  auth: AuthProfile | undefined;
  capabilities: ModelCapabilities;
  modelProvider: ModelProvider;
}

export type ProviderResolutionCode =
  "provider-not-found" | "model-not-found" | "adapter-failed";

export class ProviderResolutionError extends Error {
  public constructor(
    message: string,
    public readonly code: ProviderResolutionCode,
    options: { cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ProviderResolutionError";
  }
}

export class ProviderRegistry {
  private readonly providers = new Map<string, ProviderRegistration>();
  private readonly models: ModelRegistry;
  private readonly auth: AuthStore;

  public constructor(models: ModelRegistry, auth?: AuthStore | AuthStoreOptions) {
    this.models = models;
    this.auth = auth instanceof AuthStore ? auth : new AuthStore(auth);
  }

  public register(registration: ProviderRegistration): () => void;
  public register(
    id: string,
    adapter: ProviderAdapter,
    requiresAuth?: boolean,
  ): () => void;
  public register(
    registrationOrId: ProviderRegistration | string,
    adapter?: ProviderAdapter,
    requiresAuth = true,
  ): () => void {
    const registration: ProviderRegistration =
      typeof registrationOrId === "string"
        ? { id: registrationOrId, adapter: adapter!, requiresAuth }
        : registrationOrId;
    if (!registration.id || !registration.adapter) {
      throw new TypeError("Provider registration requires an id and adapter");
    }
    if (this.providers.has(registration.id)) {
      throw new Error(`Provider already registered: ${registration.id}`);
    }
    this.providers.set(registration.id, registration);
    return () => {
      if (this.providers.get(registration.id) === registration) {
        this.providers.delete(registration.id);
      }
    };
  }

  public get(id: string): ProviderRegistration | undefined {
    return this.providers.get(id);
  }

  public list(): ProviderRegistration[] {
    return [...this.providers.values()];
  }

  public async resolveRequest(
    input: ProviderRequest,
  ): Promise<ResolvedProviderRequest> {
    const registration = this.providers.get(input.provider);
    if (!registration) {
      throw new ProviderResolutionError(
        `Provider is not registered: ${input.provider}`,
        "provider-not-found",
      );
    }
    const model = this.models.select({ provider: input.provider, id: input.model });
    if (!model) {
      throw new ProviderResolutionError(
        `Model is not registered: ${input.provider}/${input.model}`,
        "model-not-found",
      );
    }
    const auth = await this.auth.resolve(input.provider);
    if (registration.requiresAuth !== false && !auth) {
      throw new AuthenticationError(
        `No credentials available for ${input.provider}`,
        401,
      );
    }
    let modelProvider: ModelProvider;
    try {
      modelProvider = registration.adapter.create({
        providerId: input.provider,
        model,
        auth,
      });
    } catch (error) {
      if (isProviderError(error)) {
        throw error;
      }
      throw new ProviderResolutionError(
        `Provider adapter failed for ${input.provider}/${input.model}`,
        "adapter-failed",
        { cause: error },
      );
    }
    return {
      ...input,
      adapter: registration.adapter,
      auth,
      capabilities: model.capabilities,
      modelProvider,
    };
  }
}

export function createOpenAICompatibleAdapter(options: {
  baseUrl: string;
  fetch?: typeof globalThis.fetch;
}): ProviderAdapter {
  return {
    protocol: "openai-chat-completions",
    create({ model, auth }) {
      const apiKey = auth?.apiKey ?? auth?.accessToken;
      if (!apiKey) {
        throw new AuthenticationError(
          "OpenAI-compatible adapter requires credentials",
          401,
        );
      }
      return new OpenAICompatibleProvider({
        apiKey,
        baseUrl: options.baseUrl,
        model: model.id,
        fetch: options.fetch,
      });
    },
  };
}

function isProviderError(error: unknown): error is ProviderError {
  return (
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    typeof error.kind === "string"
  );
}
