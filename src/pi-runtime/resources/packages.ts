import { isAbsolute, normalize } from "node:path";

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
    if (typeof name !== "string" || name.length === 0) {
      throw new Error("Pi package manifest name is required");
    }
    if (typeof version !== "string" || version.length === 0) {
      throw new Error("Pi package manifest version is required");
    }
    const rawPi = value.pi;
    if (rawPi !== undefined && !isRecord(rawPi)) {
      throw new Error("Pi package manifest pi field must be an object");
    }
    const pi = rawPi ?? {};
    return {
      name,
      version,
      pi: {
        extensions: parsePaths(pi.extensions, "extensions"),
        skills: parsePaths(pi.skills, "skills"),
        prompts: parsePaths(pi.prompts, "prompts"),
        themes: parsePaths(pi.themes, "themes"),
      },
    };
  }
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
  if (path.length === 0 || path.includes("\0") || isAbsolute(path)) return false;
  if (path.split(/[\\/]/u).some((segment) => segment === "..")) return false;
  const normalized = normalize(path);
  return normalized !== ".." && !normalized.startsWith("../") && normalized !== ".";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
