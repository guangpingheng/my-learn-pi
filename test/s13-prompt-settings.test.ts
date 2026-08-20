import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { PackageManifest } from "../src/pi-runtime/resources/packages.js";
import { PromptRegistry } from "../src/pi-runtime/resources/prompts.js";
import { SettingsStore } from "../src/pi-runtime/resources/settings.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), "pi-s13-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("S13 prompt templates", () => {
  it("discovers templates and expands positional and named arguments", async () => {
    const root = await temporaryDirectory();
    await mkdir(root, { recursive: true });
    await writeFile(
      join(root, "review.md"),
      "---\nname: review\ndescription: Review a change\n---\nReview $1 as {{role}}.\nAll: $ARGUMENTS\n",
    );

    const registry = new PromptRegistry();
    await registry.discover([{ path: root, source: "global" }], "always");

    await expect(
      registry.expand("review", { role: "a maintainer", input: "the diff" }),
    ).resolves.toMatchObject({
      name: "review",
      content: "Review the diff as a maintainer.\nAll: the diff\n",
    });
  });

  it("uses the higher-priority project template and blocks untrusted projects", async () => {
    const project = await temporaryDirectory();
    const global = await temporaryDirectory();
    await writeFile(
      join(global, "same.md"),
      "---\nname: same\ndescription: global\n---\nglobal",
    );
    await writeFile(
      join(project, "same.md"),
      "---\nname: same\ndescription: project\n---\nproject",
    );

    const registry = new PromptRegistry({ cwd: project });
    expect(
      await registry.discover(
        [
          { path: global, source: "global" },
          { path: project, source: "project" },
        ],
        { cwd: project, decision: "never" },
      ),
    ).toEqual([expect.objectContaining({ name: "same", source: "global" })]);
    expect(
      (
        await registry.discover(
          [
            { path: global, source: "global" },
            { path: project, source: "project" },
          ],
          { cwd: project, decision: "always" },
        )
      )[0],
    ).toMatchObject({ source: "project", path: join(project, "same.md") });
  });
});

describe("S13 settings", () => {
  it("validates JSON objects and merges global, trusted project, and CLI settings", async () => {
    const root = await temporaryDirectory();
    const globalPath = join(root, "global.json");
    const projectPath = join(root, "project.json");
    await writeFile(
      globalPath,
      JSON.stringify({ model: "global", nested: { global: true, shared: "global" } }),
    );
    await writeFile(
      projectPath,
      JSON.stringify({ nested: { project: true, shared: "project" } }),
    );

    const trusted = new SettingsStore({ globalPath, projectPath });
    expect(
      trusted.resolve(
        root,
        { model: "cli", nested: { cli: true } },
        {
          cwd: root,
          decision: "always",
        },
      ),
    ).toEqual({
      model: "cli",
      nested: { global: true, project: true, shared: "project", cli: true },
    });

    expect(
      trusted.resolve(root, { model: "cli" }, { cwd: root, decision: "never" }),
    ).toEqual({ model: "cli", nested: { global: true, shared: "global" } });
  });

  it("fails closed for malformed settings instead of accepting non-objects", async () => {
    const root = await temporaryDirectory();
    const path = join(root, "settings.json");
    await writeFile(path, "[]");

    const store = new SettingsStore({ globalPath: path });
    expect(store.resolve(root, {})).toEqual({});
    expect(store.diagnostics).toEqual([
      expect.objectContaining({ source: "global", path }),
    ]);
  });

  it("does not let project A trust authorize project B settings", async () => {
    const projectA = await temporaryDirectory();
    const projectB = await temporaryDirectory();
    const projectPath = join(projectB, "settings.json");
    await writeFile(projectPath, '{"model":"project-b"}');

    const store = new SettingsStore({
      globalPath: join(projectA, "global.json"),
      projectPath,
    });

    expect(store.resolve(projectB, {}, { cwd: projectA, decision: "always" })).toEqual(
      {},
    );
  });
});

describe("S13 package manifests", () => {
  it("parses the pi resource manifest and rejects unsafe resource paths", () => {
    expect(
      PackageManifest.parse({
        name: "lesson-package",
        version: "1.0.0",
        pi: {
          extensions: ["./extensions/main.ts"],
          skills: ["./skills"],
          prompts: ["./prompts"],
          themes: ["./themes/dark.json"],
        },
      }),
    ).toMatchObject({
      name: "lesson-package",
      pi: { extensions: ["./extensions/main.ts"] },
    });

    expect(() =>
      PackageManifest.parse({
        name: "unsafe",
        version: "1.0.0",
        pi: { extensions: ["../../outside.ts"] },
      }),
    ).toThrow(/path|unsafe/i);
    expect(() => PackageManifest.parse({ name: "missing-version" })).toThrow(
      /version/i,
    );
    expect(() =>
      PackageManifest.parse({
        name: "bad package",
        version: "1.0.0",
        pi: { prompts: ["./prompts"] },
      }),
    ).toThrow(/name/i);
    expect(() =>
      PackageManifest.parse({
        name: "valid-package",
        version: "1.0",
        pi: { prompts: ["./prompts"] },
      }),
    ).toThrow(/version/i);
    expect(() =>
      PackageManifest.parse({ name: "valid-package", version: "1.0.0", pi: {} }),
    ).toThrow(/entrypoint|resource/i);
    expect(() =>
      PackageManifest.parse({
        name: "valid-package",
        version: "1.0.0",
        pi: { prompts: [" "] },
      }),
    ).toThrow(/path/i);
  });

  it.each([
    "0.0.0",
    "1.2.3-alpha",
    "1.2.3-alpha.1",
    "1.2.3+build.7",
    "1.2.3-alpha.1+build.7",
  ])("accepts valid SemVer %s", (version) => {
    expect(
      PackageManifest.parse({
        name: "valid-package",
        version,
        pi: { prompts: ["./prompts"] },
      }).version,
    ).toBe(version);
  });

  it.each([
    "01.0.0",
    "1.02.0",
    "1.0.03",
    "1.0.0-01",
    "1.0.0-alpha..1",
    "1.0.0-",
    "1.0.0+",
    "1.0",
    "1.0.0.1",
  ])("rejects malformed SemVer %s", (version) => {
    expect(() =>
      PackageManifest.parse({
        name: "valid-package",
        version,
        pi: { prompts: ["./prompts"] },
      }),
    ).toThrow(/version/i);
  });
});

describe("S13 prompt omission", () => {
  it("expands omitted positional arguments to empty text", async () => {
    const root = await temporaryDirectory();
    await writeFile(
      join(root, "omitted.md"),
      "---\nname: omitted\ndescription: omission\n---\nfirst=$1 second=$2",
    );
    const registry = new PromptRegistry();
    await registry.discover([{ path: root, source: "global" }], "always");

    await expect(registry.expand("omitted", ["one"])).resolves.toMatchObject({
      content: "first=one second=",
    });
  });
});
