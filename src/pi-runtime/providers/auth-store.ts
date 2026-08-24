export type AuthProfileType = "api-key" | "oauth";

export interface AuthProfile {
  id: string;
  provider: string;
  type: AuthProfileType;
  apiKey?: string;
  accessToken?: string;
  expiresAt?: string;
  metadata?: Record<string, string>;
}

export interface AuthProfileStore {
  load(): Promise<readonly AuthProfile[]>;
}

export interface OAuthResolver {
  resolve(provider: string): Promise<AuthProfile | undefined>;
}

export interface AuthStoreOptions {
  env?: Readonly<Record<string, string | undefined>>;
  profiles?: readonly AuthProfile[];
  profileStore?: AuthProfileStore;
  oauth?: OAuthResolver;
  envKeys?: Readonly<Record<string, readonly string[]>>;
  now?: () => number;
}

export class InMemoryAuthProfileStore implements AuthProfileStore {
  public constructor(private readonly profiles: readonly AuthProfile[]) {}

  public async load(): Promise<readonly AuthProfile[]> {
    return this.profiles;
  }
}

export class AuthStore {
  private readonly environment: Readonly<Record<string, string | undefined>>;
  private readonly profileStore: AuthProfileStore;
  private readonly oauth: OAuthResolver | undefined;
  private readonly envKeys: Readonly<Record<string, readonly string[]>>;
  private readonly now: () => number;

  public constructor(options: AuthStoreOptions = {}) {
    this.environment = options.env ?? process.env;
    this.profileStore =
      options.profileStore ?? new InMemoryAuthProfileStore(options.profiles ?? []);
    this.oauth = options.oauth;
    this.envKeys = options.envKeys ?? {};
    this.now = options.now ?? Date.now;
  }

  public async resolve(provider: string): Promise<AuthProfile | undefined> {
    const environmentProfile = this.resolveEnvironment(provider);
    if (environmentProfile) {
      return environmentProfile;
    }

    const profiles = await this.profileStore.load();
    const profile = profiles.find(
      (candidate) => candidate.provider === provider && this.isUsable(candidate),
    );
    if (profile) {
      return makePrivateProfile(profile);
    }

    const oauthProfile = await this.oauth?.resolve(provider);
    return oauthProfile && this.isUsable(oauthProfile)
      ? makePrivateProfile(oauthProfile)
      : undefined;
  }

  private resolveEnvironment(provider: string): AuthProfile | undefined {
    const keys = this.envKeys[provider] ?? defaultEnvironmentKeys(provider);
    for (const key of keys) {
      const value = this.environment[key];
      if (value) {
        const type: AuthProfileType = key.includes("ACCESS_TOKEN")
          ? "oauth"
          : "api-key";
        return makePrivateProfile({
          id: `env:${provider}`,
          provider,
          type,
          ...(type === "oauth" ? { accessToken: value } : { apiKey: value }),
        });
      }
    }
    return undefined;
  }

  private isUsable(profile: AuthProfile): boolean {
    if (profile.provider === "") return false;
    if (profile.expiresAt !== undefined) {
      const expiresAt = Date.parse(profile.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= this.now()) {
        return false;
      }
    }
    return Boolean(profile.apiKey || profile.accessToken);
  }
}

function defaultEnvironmentKeys(provider: string): string[] {
  const normalized = provider.replace(/[^a-zA-Z0-9]/g, "_").toUpperCase();
  return [
    `${normalized}_API_KEY`,
    `PI_${normalized}_API_KEY`,
    `${normalized}_ACCESS_TOKEN`,
    `PI_${normalized}_ACCESS_TOKEN`,
  ];
}

function makePrivateProfile(profile: AuthProfile): AuthProfile {
  const result: AuthProfile = {
    id: profile.id,
    provider: profile.provider,
    type: profile.type,
    ...(profile.expiresAt === undefined ? {} : { expiresAt: profile.expiresAt }),
    ...(profile.metadata === undefined ? {} : { metadata: { ...profile.metadata } }),
  };
  defineSecret(result, "apiKey", profile.apiKey);
  defineSecret(result, "accessToken", profile.accessToken);
  Object.defineProperty(result, "toJSON", {
    value: () => ({
      id: result.id,
      provider: result.provider,
      type: result.type,
      ...(result.expiresAt === undefined ? {} : { expiresAt: result.expiresAt }),
    }),
    enumerable: false,
  });
  return result;
}

function defineSecret(
  profile: AuthProfile,
  key: "apiKey" | "accessToken",
  value: string | undefined,
): void {
  if (value !== undefined) {
    Object.defineProperty(profile, key, { value, enumerable: false, writable: false });
  }
}
