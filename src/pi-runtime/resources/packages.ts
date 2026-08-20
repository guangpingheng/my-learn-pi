import { isAbsolute, normalize } from "node:path";

const packageNamePattern = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u;
const packageVersionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;

export interface PiPackageResources {
  extensions: string[];
  skills: string[];
  prompts: string[];
  themes: string[];
}

export interface PiPackageManifest {
  name: string;
  version: string;
  pi: PiPackageResources;
}

export class PackageManifest {
  static parse(value: unknown): PiPackageManifest {
    if (!isRecord(value)) throw new Error("Pi package manifest must be an object");
    const name = value.name;
    const version = value.version;
    if (
      typeof name !== "string" ||
      name.trim() !== name ||
      !packageNamePattern.test(name)
    ) {
      throw new Error("Pi package manifest name is required");
    }
    if (
      typeof version !== "string" ||
      version.trim() !== version ||
      !isStrictSemVer(version)
    ) {
      throw new Error("Pi package manifest version is required");
    }
    const rawPi = value.pi;
    if (!isRecord(rawPi)) {
      throw new Error("Pi package manifest pi entrypoints are required");
    }
    const pi = rawPi;
    const resources = {
      extensions: parsePaths(pi.extensions, "extensions"),
      skills: parsePaths(pi.skills, "skills"),
      prompts: parsePaths(pi.prompts, "prompts"),
      themes: parsePaths(pi.themes, "themes"),
    };
    if (Object.values(resources).every((paths) => paths.length === 0)) {
      throw new Error("Pi package manifest must declare an entrypoint");
    }
    return {
      name,
      version,
      pi: resources,
    };
  }
}

function isStrictSemVer(value: string): boolean {
  const match = packageVersionPattern.exec(value);
  if (match === null) return false;
  const prerelease = match[4];
  if (prerelease === undefined) return true;
  return prerelease.split(".").every((identifier) => !/^0\d+$/u.test(identifier));
}

export function parsePackageManifest(value: unknown): PiPackageManifest {
  return PackageManifest.parse(value);
}

function parsePaths(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`Pi package manifest ${field} must be an array of paths`);
  }
  return value.map((path) => {
    if (!isSafeRelativePath(path)) {
      throw new Error(`Unsafe Pi package resource path in ${field}: ${path}`);
    }
    return path;
  });
}

function isSafeRelativePath(path: string): boolean {
  if (
    path.length === 0 ||
    path.trim() !== path ||
    path.includes("\0") ||
    isAbsolute(path)
  )
    return false;
  if (path.split(/[\\/]/u).some((segment) => segment === "..")) return false;
  const normalized = normalize(path);
  return normalized !== ".." && !normalized.startsWith("../") && normalized !== ".";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
