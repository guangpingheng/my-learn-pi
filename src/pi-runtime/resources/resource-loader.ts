import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve, join, basename } from "node:path";

import { SkillRegistry, type SkillDescriptor, type SkillSearchPath } from "./skills.js";
import {
  PromptRegistry,
  type ExpandedPrompt,
  type PromptDescriptor,
  type PromptSearchPath,
} from "./prompts.js";
import { PackageManifest, type PiPackageManifest } from "./packages.js";
import {
  SettingsStore,
  loadSettingsFile,
  mergeAppSettings,
  type AppSettings,
} from "./settings.js";
import {
  KeybindingRegistry,
  ThemeRegistry,
  type KeybindingDescriptor,
  type KeybindingSearchPath,
  type ThemeDescriptor,
  type ThemeSearchPath,
} from "./themes.js";
import {
  canonicalPath,
  isPathInside,
  trustDecisionValue,
  trustAppliesToCwd,
  type TrustDecision,
  type TrustLevel,
} from "./trust.js";
import type { ExtensionFactory } from "./extension-host.js";

export type ResourceKind =
  | "skills"
  | "prompts"
  | "extensions"
  | "themes"
  | "keybindings"
  | "settings"
  | "packages";

export interface CloseableResource {
  close(): Promise<void> | void;
}

export interface ExtensionDescriptor {
  name: string;
  path: string;
  source: ResourceSource;
  trust: "trusted" | "untrusted";
  contentHash: string;
}

export interface PackageDescriptor {
  name: string;
  version: string;
  path: string;
  source: "package";
  trust: "trusted" | "untrusted";
  manifest: PiPackageManifest;
  contentHash: string;
}

export type ResourceSource = "global" | "user" | "project" | "package" | "cli";

const sourcePriority: Record<ResourceSource, number> = {
  global: 10,
  user: 20,
  package: 30,
  project: 40,
  cli: 50,
};

export interface ResourceDiagnostic {
  type: "duplicate" | "trust" | "invalid" | "conflict";
  resource: ResourceKind;
  name?: string;
  path?: string;
  message?: string;
  kept?: string;
  ignored?: string;
}

export interface ResourceIndex {
  skills: SkillDescriptor[];
  prompts: PromptDescriptor[];
  extensions: ExtensionDescriptor[];
  themes: ThemeDescriptor[];
  keybindings: KeybindingDescriptor[];
  settings: AppSettings;
  packages: PackageDescriptor[];
  diagnostics: ResourceDiagnostic[];
}

export interface PackageInstaller {
  resolve(source: string): Promise<string>;
}

export interface ResourceLoaderOptions {
  cwd?: string;
  globalRoot?: string;
  projectRoot?: string;
  userRoots?: readonly string[];
  cliRoots?: readonly string[];
  packageRoots?: readonly string[];
  packageSources?: readonly string[];
  allowHomeResources?: boolean;
  cliSettings?: AppSettings;
  trust?: TrustDecision | TrustLevel;
  disabled?: Partial<Record<ResourceKind, boolean>>;
  runtimeResources?: readonly CloseableResource[];
  extensionHost?: {
    close(): Promise<void> | void;
    reload(extensions: readonly ExtensionFactory[]): Promise<void>;
  };
  extensionFactoryLoader?: (
    extensions: readonly ExtensionDescriptor[],
  ) => Promise<readonly ExtensionFactory[]>;
  installer?: PackageInstaller;
}

export class ResourceLoader {
  private readonly defaults: ResourceLoaderOptions;
  private activeResources: CloseableResource[] = [];
  private current?: ResourceIndex;
  private currentPromptRegistry?: PromptRegistry;
  private discovered = false;

  constructor(options: ResourceLoaderOptions = {}) {
    this.defaults = { ...options };
  }

  async discover(options: ResourceLoaderOptions = {}): Promise<ResourceIndex> {
    const resolved = mergeOptions(this.defaults, options);
    const cwd = resolve(resolved.cwd ?? process.cwd());
    const trust = resolved.trust ?? "never";
    const diagnostics: ResourceDiagnostic[] = [];
    this.currentPromptRegistry = undefined;
    const paths = await createSearchPaths(resolved);

    const index: ResourceIndex = {
      skills: [],
      prompts: [],
      extensions: [],
      themes: [],
      keybindings: [],
      settings: {},
      packages: [],
      diagnostics,
    };

    if (!resolved.disabled?.packages) {
      index.packages = await discoverPackages(
        await resolvePackageRoots(resolved, trust, diagnostics),
        trust,
        diagnostics,
      );
      await addPackageResources(paths, index.packages, diagnostics);
    }
    if (!resolved.disabled?.skills) {
      const registry = new SkillRegistry({ cwd, isolateErrors: true });
      try {
        index.skills = await registry.discover(paths.skills, trust);
      } catch (error: unknown) {
        addInvalid(diagnostics, "skills", error);
      }
      diagnostics.push(...skillDiagnostics(registry.diagnostics));
    }
    if (!resolved.disabled?.prompts) {
      const registry = new PromptRegistry({ cwd });
      this.currentPromptRegistry = registry;
      index.prompts = await registry.discover(paths.prompts, trust);
      diagnostics.push(...promptDiagnostics(registry.diagnostics));
    }
    if (!resolved.disabled?.themes) {
      const registry = new ThemeRegistry();
      index.themes = await registry.discover(paths.themes, trust);
      diagnostics.push(...themeDiagnostics(registry.diagnostics, "themes"));
    }
    if (!resolved.disabled?.keybindings) {
      const registry = new KeybindingRegistry();
      index.keybindings = await registry.discover(paths.keybindings, trust);
      diagnostics.push(...themeDiagnostics(registry.diagnostics, "keybindings"));
    }
    if (!resolved.disabled?.extensions) {
      index.extensions = await discoverExtensions(paths.extensions, trust, diagnostics);
    }
    if (!resolved.disabled?.settings) {
      try {
        const settingsStore = new SettingsStore({
          globalPath: paths.globalSettings,
          projectPath: paths.projectSettings,
        });
        index.settings = settingsStore.resolve(
          cwd,
          await readCliSettings(paths.cliSettings, resolved.cliSettings, diagnostics),
          trust,
        );
        diagnostics.push(
          ...settingsStore.diagnostics.map((diagnostic) => ({
            type: "invalid" as const,
            resource: "settings" as const,
            path: diagnostic.path,
            message: `${diagnostic.source}: ${diagnostic.message}`,
          })),
        );
      } catch (error: unknown) {
        addInvalid(diagnostics, "settings", error);
      }
    }
    if (resolved.extensionHost && this.discovered) {
      await resolved.extensionHost.reload(
        (await resolved.extensionFactoryLoader?.(index.extensions)) ?? [],
      );
    }
    this.activeResources = [
      ...(resolved.runtimeResources ?? []),
      ...(resolved.extensionHost ? [resolved.extensionHost] : []),
    ];
    this.current = index;
    this.discovered = true;
    return index;
  }

  async reload(options: ResourceLoaderOptions = {}): Promise<ResourceIndex> {
    await this.close();
    return this.discover(options);
  }

  async close(): Promise<void> {
    const resources = this.activeResources;
    this.activeResources = [];
    this.current = undefined;
    this.currentPromptRegistry = undefined;
    const results = await Promise.allSettled(
      resources.map((resource) => Promise.resolve().then(() => resource.close())),
    );
    const failures = results
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason);
    if (failures.length > 0) {
      throw new AggregateError(failures, "Resource cleanup failed");
    }
  }

  attachExtensionHost(
    host: NonNullable<ResourceLoaderOptions["extensionHost"]>,
    factoryLoader: ResourceLoaderOptions["extensionFactoryLoader"],
  ): void {
    this.defaults.extensionHost = host;
    this.defaults.extensionFactoryLoader = factoryLoader;
    if (!this.activeResources.includes(host)) this.activeResources.push(host);
  }

  getIndex(): ResourceIndex | undefined {
    return this.current;
  }

  async expandPrompt(
    name: string,
    args: string | readonly string[] | Record<string, string> = [],
  ): Promise<ExpandedPrompt> {
    if (this.currentPromptRegistry === undefined) {
      throw new Error("No prompt resources have been discovered");
    }
    return this.currentPromptRegistry.expand(name, args);
  }
}

interface SearchPaths {
  skills: SkillSearchPath[];
  prompts: PromptSearchPath[];
  themes: ThemeSearchPath[];
  keybindings: KeybindingSearchPath[];
  extensions: Array<{ path: string; source: ResourceSource }>;
  globalSettings: string;
  projectSettings: string;
  packages: string[];
  cliSettings: string[];
}

async function createSearchPaths(options: ResourceLoaderOptions): Promise<SearchPaths> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const globalRoot = resolve(
    options.globalRoot ??
      (options.allowHomeResources
        ? join(homedir(), ".pi", "agent")
        : join(cwd, ".pi-global-resources")),
  );
  const projectRoot = resolve(options.projectRoot ?? join(cwd, ".pi"));
  const paths: SearchPaths = {
    skills: [],
    prompts: [],
    themes: [],
    keybindings: [],
    extensions: [],
    globalSettings: join(globalRoot, "settings.json"),
    projectSettings: join(projectRoot, "settings.json"),
    packages: (options.packageRoots ?? []).map((path) => resolve(path)),
    cliSettings: [],
  };
  await addRoot(paths, globalRoot, "global");
  paths.globalSettings = await resourceFile(globalRoot, "settings.json");
  for (const root of options.userRoots ?? []) await addRoot(paths, root, "user");
  await addRoot(paths, projectRoot, "project");
  paths.projectSettings = await resourceFile(projectRoot, "settings.json");
  const agentsRoot = join(cwd, ".agents");
  if (agentsRoot !== projectRoot && (await isDirectory(agentsRoot))) {
    await addRoot(paths, agentsRoot, "project");
  }
  for (const root of options.cliRoots ?? []) {
    await addRoot(paths, root, "cli");
    paths.cliSettings.push(await resourceFile(root, "settings.json"));
  }
  return paths;
}

async function addRoot(
  paths: SearchPaths,
  root: string,
  source: ResourceSource,
): Promise<void> {
  const resolvedRoot = resolve(root);
  for (const kind of [
    "skills",
    "prompts",
    "themes",
    "keybindings",
    "extensions",
  ] as const) {
    const path = await resourceDirectory(resolvedRoot, kind);
    if (kind === "skills") paths.skills.push({ path, source });
    if (kind === "prompts") paths.prompts.push({ path, source });
    if (kind === "themes") paths.themes.push({ path, source });
    if (kind === "keybindings") paths.keybindings.push({ path, source });
    if (kind === "extensions") paths.extensions.push({ path, source });
  }
}

async function resourceDirectory(root: string, kind: string): Promise<string> {
  const direct = join(root, kind);
  if (await isDirectory(direct)) return direct;
  return join(root, ".pi", kind);
}

async function resourceFile(root: string, file: string): Promise<string> {
  const direct = join(resolve(root), file);
  if (await isFile(direct)) return direct;
  return join(resolve(root), ".pi", file);
}

async function discoverExtensions(
  paths: Array<{ path: string; source: ResourceSource }>,
  trust: TrustDecision | TrustLevel,
  diagnostics: ResourceDiagnostic[],
): Promise<ExtensionDescriptor[]> {
  const candidates: ExtensionDescriptor[] = [];
  const trustValue = trustDecisionValue(trust);
  const trustRoot = typeof trust === "string" ? undefined : canonicalPath(trust.cwd);
  for (const item of paths) {
    const path = resolve(item.path);
    if (item.source === "project" && trustValue !== "always") continue;
    if (
      item.source === "project" &&
      (trustRoot === undefined || !isPathInside(trustRoot, path))
    ) {
      diagnostics.push({
        type: "trust",
        resource: "extensions",
        path,
        message: "Project extension path is not trusted",
      });
      continue;
    }
    for (const file of await filesUnder(path, new Set([".ts", ".js", ".mjs"]))) {
      try {
        const content = await readFile(file, "utf8");
        candidates.push({
          name: basename(file).replace(/\.(?:m?js|ts)$/u, ""),
          path: file,
          source: item.source,
          trust: "trusted",
          contentHash: createHash("sha256").update(content).digest("hex"),
        });
      } catch (error: unknown) {
        addInvalid(diagnostics, "extensions", error, file);
      }
    }
  }
  candidates.sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      sourcePriority[right.source] - sourcePriority[left.source] ||
      left.path.localeCompare(right.path),
  );
  return uniqueByName(candidates, "extensions", diagnostics);
}

async function discoverPackages(
  roots: string[],
  trust: TrustDecision | TrustLevel,
  diagnostics: ResourceDiagnostic[],
): Promise<PackageDescriptor[]> {
  const result: PackageDescriptor[] = [];
  const trustValue = trustDecisionValue(trust);
  const trustRoot = typeof trust === "string" ? undefined : canonicalPath(trust.cwd);
  for (const root of roots) {
    const manifestPath = root.endsWith("package.json")
      ? resolve(root)
      : join(resolve(root), "package.json");
    const packageRoot = dirname(manifestPath);
    if (
      trustValue !== "always" ||
      trustRoot === undefined ||
      !isPathInside(trustRoot, packageRoot)
    ) {
      diagnostics.push({
        type: "trust",
        resource: "packages",
        path: packageRoot,
        message: "Package path is not trusted",
      });
      continue;
    }
    try {
      const content = await readFile(manifestPath, "utf8");
      const manifest = PackageManifest.parse(JSON.parse(content) as unknown);
      result.push({
        name: manifest.name,
        version: manifest.version,
        path: packageRoot,
        source: "package",
        trust: "trusted",
        manifest,
        contentHash: createHash("sha256").update(content).digest("hex"),
      });
    } catch (error: unknown) {
      addInvalid(diagnostics, "packages", error, manifestPath);
    }
  }
  return result.sort((left, right) => left.name.localeCompare(right.name));
}

async function resolvePackageRoots(
  options: ResourceLoaderOptions,
  trust: TrustDecision | TrustLevel,
  diagnostics: ResourceDiagnostic[],
): Promise<string[]> {
  const roots = [...(options.packageRoots ?? [])].map((path) => resolve(path));
  if (
    (options.packageSources?.length ?? 0) > 0 &&
    (trustDecisionValue(trust) !== "always" ||
      typeof trust === "string" ||
      !trustAppliesToCwd(options.cwd ?? process.cwd(), trust))
  ) {
    diagnostics.push({
      type: "trust",
      resource: "packages",
      message: "Package sources require a scoped always trust decision",
    });
    return roots;
  }
  for (const source of options.packageSources ?? []) {
    if (options.installer === undefined) {
      diagnostics.push({
        type: "invalid",
        resource: "packages",
        message: `No package installer configured for ${source}`,
      });
      continue;
    }
    try {
      roots.push(resolve(await options.installer.resolve(source)));
    } catch (error: unknown) {
      addInvalid(diagnostics, "packages", error, source);
    }
  }
  return roots;
}

async function addPackageResources(
  paths: SearchPaths,
  packages: PackageDescriptor[],
  diagnostics: ResourceDiagnostic[],
): Promise<void> {
  for (const resource of packages) {
    const add = (
      kind: keyof Pick<
        PiPackageManifest["pi"],
        "skills" | "prompts" | "themes" | "extensions"
      >,
      path: string,
    ) => {
      if (kind === "skills") paths.skills.push({ path, source: "package" });
      if (kind === "prompts") paths.prompts.push({ path, source: "package" });
      if (kind === "themes") paths.themes.push({ path, source: "package" });
      if (kind === "extensions") paths.extensions.push({ path, source: "package" });
    };
    for (const path of resource.manifest.pi.skills) {
      const safePath = await packageResourcePath(resource.path, path, diagnostics);
      if (safePath !== undefined) add("skills", safePath);
    }
    for (const path of resource.manifest.pi.prompts) {
      const safePath = await packageResourcePath(resource.path, path, diagnostics);
      if (safePath !== undefined) add("prompts", safePath);
    }
    for (const path of resource.manifest.pi.themes) {
      const safePath = await packageResourcePath(resource.path, path, diagnostics);
      if (safePath !== undefined) add("themes", safePath);
    }
    for (const path of resource.manifest.pi.extensions) {
      const safePath = await packageResourcePath(resource.path, path, diagnostics);
      if (safePath !== undefined) add("extensions", safePath);
    }
  }
}

async function packageResourcePath(
  packageRoot: string,
  relativePath: string,
  diagnostics: ResourceDiagnostic[],
): Promise<string | undefined> {
  const root = await realpath(packageRoot).catch(() => undefined);
  const candidate = resolve(packageRoot, relativePath);
  const resolvedCandidate = await realpath(candidate).catch(() => undefined);
  if (
    root === undefined ||
    resolvedCandidate === undefined ||
    !isPathInside(root, resolvedCandidate)
  ) {
    diagnostics.push({
      type: "invalid",
      resource: "packages",
      path: candidate,
      message: "Package resource path escapes or is missing from its package root",
    });
    return undefined;
  }
  return resolvedCandidate;
}

async function readCliSettings(
  paths: string[],
  inline: AppSettings | undefined,
  diagnostics: ResourceDiagnostic[],
): Promise<AppSettings> {
  const values: AppSettings[] = [];
  for (const path of paths) {
    try {
      values.push(loadSettingsFile(path));
    } catch (error: unknown) {
      if (!isMissingSettingsPath(error))
        addInvalid(diagnostics, "settings", error, path);
    }
  }
  if (inline !== undefined) values.push(inline);
  return mergeAppSettings(...values);
}

function isMissingSettingsPath(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Unable to read settings");
}

async function filesUnder(root: string, extensions: Set<string>): Promise<string[]> {
  const files: string[] = [];
  const pending = [canonicalPath(root)];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) continue;
    let stat;
    try {
      stat = await lstat(current);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isFile()) {
      if ([...extensions].some((extension) => current.endsWith(extension)))
        files.push(current);
      continue;
    }
    if (!stat.isDirectory()) continue;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => right.name.localeCompare(left.name));
    for (const entry of entries) {
      if (!entry.isSymbolicLink()) pending.push(join(current, entry.name));
    }
  }
  return files.sort((left, right) => left.localeCompare(right));
}

function uniqueByName<T extends { name: string; path: string; source: ResourceSource }>(
  values: T[],
  resource: ResourceKind,
  diagnostics: ResourceDiagnostic[],
): T[] {
  const kept = new Map<string, T>();
  for (const value of values) {
    const current = kept.get(value.name);
    if (current === undefined) kept.set(value.name, value);
    else
      diagnostics.push({
        type: "duplicate",
        resource,
        name: value.name,
        kept: current.path,
        ignored: value.path,
      });
  }
  return [...kept.values()];
}

function skillDiagnostics(
  values: Array<{
    type: string;
    name?: string;
    kept?: string;
    ignored?: string;
    path?: string;
    message?: string;
  }>,
): ResourceDiagnostic[] {
  return values.map((value) => ({
    ...value,
    resource: "skills" as const,
    type: value.type as ResourceDiagnostic["type"],
  }));
}

function promptDiagnostics(
  values: Array<{
    type: string;
    name?: string;
    kept?: string;
    ignored?: string;
    path?: string;
    message?: string;
  }>,
): ResourceDiagnostic[] {
  return values.map((value) => ({
    ...value,
    resource: "prompts" as const,
    type: value.type as ResourceDiagnostic["type"],
  }));
}

function themeDiagnostics(
  values: Array<{
    type: string;
    name?: string;
    kept?: string;
    ignored?: string;
    path?: string;
    message?: string;
    key?: string;
  }>,
  resource: ResourceKind,
): ResourceDiagnostic[] {
  return values.map((value) => ({
    ...value,
    resource,
    type: value.type as ResourceDiagnostic["type"],
  }));
}

function addInvalid(
  diagnostics: ResourceDiagnostic[],
  resource: ResourceKind,
  error: unknown,
  path?: string,
): void {
  diagnostics.push({
    type: "invalid",
    resource,
    path,
    message: error instanceof Error ? error.message : String(error),
  });
}

function mergeOptions(
  base: ResourceLoaderOptions,
  override: ResourceLoaderOptions,
): ResourceLoaderOptions {
  return {
    ...base,
    ...override,
    userRoots: override.userRoots ?? base.userRoots,
    cliRoots: override.cliRoots ?? base.cliRoots,
    packageRoots: override.packageRoots ?? base.packageRoots,
    packageSources: override.packageSources ?? base.packageSources,
    cliSettings: override.cliSettings ?? base.cliSettings,
    disabled: { ...base.disabled, ...override.disabled },
    runtimeResources: override.runtimeResources ?? base.runtimeResources,
  };
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}
