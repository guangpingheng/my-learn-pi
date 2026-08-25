import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  ResourceLoader,
  type ResourceLoaderOptions,
} from "../src/pi-runtime/resources/resource-loader.js";
import { ExtensionHost } from "../src/pi-runtime/resources/extension-host.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), "pi-s13-loader-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function writeResource(root: string, relativePath: string, value: string) {
  const path = join(root, relativePath);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, value);
}

function options(
  cwd: string,
  globalRoot: string,
  projectRoot: string,
  cliRoot: string,
): ResourceLoaderOptions {
  return {
    cwd,
    globalRoot,
    projectRoot,
    cliRoots: [cliRoot],
    trust: { cwd, decision: "always" },
  };
}

describe("S13 ResourceLoader", () => {
  it("merges global, project, and CLI resources by source priority", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();

    await writeResource(
      globalRoot,
      "prompts/review.md",
      "---\nname: review\ndescription: global\n---\nglobal",
    );
    await writeResource(
      projectRoot,
      "prompts/review.md",
      "---\nname: review\ndescription: project\n---\nproject",
    );
    await writeResource(
      cliRoot,
      "prompts/review.md",
      "---\nname: review\ndescription: cli\n---\ncli",
    );
    await writeResource(
      globalRoot,
      "themes/base.json",
      '{"name":"base","colors":{"text":"white"}}',
    );
    await writeResource(
      projectRoot,
      "themes/base.json",
      '{"name":"base","colors":{"text":"green"}}',
    );
    await writeResource(
      cliRoot,
      "keybindings/main.json",
      '{"name":"main","bindings":{"submit":"enter"}}',
    );

    const index = await new ResourceLoader().discover(
      options(cwd, globalRoot, projectRoot, cliRoot),
    );

    expect(index.prompts).toEqual([
      expect.objectContaining({
        name: "review",
        source: "cli",
        path: join(cliRoot, "prompts/review.md"),
      }),
    ]);
    expect(index.themes).toEqual([
      expect.objectContaining({ name: "base", source: "project" }),
    ]);
    expect(index.keybindings).toEqual([
      expect.objectContaining({ name: "main", source: "cli" }),
    ]);
    expect(index.prompts[0]?.contentHash).toHaveLength(64);
    expect(index.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "duplicate", name: "review" }),
      ]),
    );
  });

  it("blocks project resources at the Task 4 trust boundary and honors disabled kinds", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();
    await writeResource(
      projectRoot,
      "prompts/project.md",
      "---\nname: project\ndescription: p\n---\nproject",
    );
    await writeResource(
      projectRoot,
      "themes/project.json",
      '{"name":"project","colors":{"text":"red"}}',
    );
    await writeResource(
      globalRoot,
      "prompts/global.md",
      "---\nname: global\ndescription: g\n---\nglobal",
    );

    const index = await new ResourceLoader().discover({
      ...options(cwd, globalRoot, projectRoot, cliRoot),
      trust: { cwd, decision: "never" },
      disabled: { prompts: true },
    });

    expect(index.prompts).toEqual([]);
    expect(index.themes).toEqual([]);
    expect(index.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "trust" })]),
    );
  });

  it("does not invoke a package installer when package trust is denied", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();
    let calls = 0;

    const index = await new ResourceLoader().discover({
      ...options(cwd, globalRoot, projectRoot, cliRoot),
      trust: { cwd, decision: "never" },
      packageSources: ["npm:untrusted-package@1.0.0"],
      installer: {
        async resolve() {
          calls += 1;
          return join(cwd, "never-installed");
        },
      },
    });

    expect(calls).toBe(0);
    expect(index.packages).toEqual([]);
  });

  it("does not load project B settings with project A trust", async () => {
    const projectA = await temporaryDirectory();
    const projectB = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const cliRoot = await temporaryDirectory();
    const projectRoot = join(projectB, ".pi");
    await writeResource(projectRoot, "settings.json", '{"model":"project-b"}');

    const index = await new ResourceLoader().discover({
      cwd: projectB,
      globalRoot,
      projectRoot,
      cliRoots: [cliRoot],
      trust: { cwd: projectA, decision: "always" },
    });

    expect(index.settings).not.toHaveProperty("model", "project-b");
  });

  it("closes active runtime resources before reload and on close", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();
    const events: string[] = [];
    const loader = new ResourceLoader();
    const first = {
      close: async () => {
        events.push("first");
      },
    };
    const second = {
      close: async () => {
        events.push("second");
      },
    };

    await loader.discover({
      ...options(cwd, globalRoot, projectRoot, cliRoot),
      runtimeResources: [first],
    });
    await loader.reload({
      ...options(cwd, globalRoot, projectRoot, cliRoot),
      runtimeResources: [second],
    });
    expect(events).toEqual(["first"]);
    await loader.close();
    await loader.close();
    expect(events).toEqual(["first", "second"]);
  });

  it("does not leave a trusted extension executable after a trusted-to-never reload", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    await writeResource(
      projectRoot,
      "extensions/trusted.ts",
      "export default { name: 'trusted', setup(api) { api.registerCommand('trusted-command', () => 'still-live'); } };",
    );
    const host = new ExtensionHost({
      extensions: [
        {
          name: "trusted",
          setup(api) {
            api.registerCommand("trusted-command", () => "still-live");
          },
        },
      ],
    });
    const loader = new ResourceLoader({
      cwd,
      globalRoot,
      projectRoot,
      trust: { cwd, decision: "always" },
      extensionHost: host,
    });

    await loader.discover();
    expect(host.commands()).toContain("trusted-command");
    await loader.reload({ trust: { cwd, decision: "never" } });

    expect(host.commands()).not.toContain("trusted-command");
    await expect(host.executeCommand("trusted-command")).rejects.toThrow();
    await host.close();
  });

  it("attempts every closeable and reports synchronous and async failures", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();
    const events: string[] = [];
    const loader = new ResourceLoader();

    await loader.discover({
      ...options(cwd, globalRoot, projectRoot, cliRoot),
      runtimeResources: [
        {
          close() {
            events.push("sync");
            throw new Error("sync close failed");
          },
        },
        {
          async close() {
            events.push("async");
            throw new Error("async close failed");
          },
        },
        {
          close() {
            events.push("last");
          },
        },
      ],
    });

    await expect(loader.close()).rejects.toMatchObject({
      name: "AggregateError",
      errors: [expect.any(Error), expect.any(Error)],
    });
    expect(events).toEqual(["sync", "async", "last"]);
    await expect(loader.close()).resolves.toBeUndefined();
  });

  it("loads local package resources through a validated pi manifest", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();
    const packageRoot = join(cwd, "local-package");
    await writeResource(
      packageRoot,
      "package.json",
      JSON.stringify({
        name: "local-package",
        version: "1.2.3",
        pi: { prompts: ["./prompts"] },
      }),
    );
    await writeResource(
      packageRoot,
      "prompts/package-review.md",
      "---\nname: package-review\ndescription: package\n---\npackage",
    );

    const index = await new ResourceLoader().discover({
      ...options(cwd, globalRoot, projectRoot, cliRoot),
      packageSources: ["npm:local-package@1.2.3"],
      installer: {
        async resolve(source: string) {
          expect(source).toBe("npm:local-package@1.2.3");
          return packageRoot;
        },
      },
    });

    expect(index.packages).toEqual([
      expect.objectContaining({ name: "local-package", version: "1.2.3" }),
    ]);
    expect(index.prompts).toEqual([
      expect.objectContaining({ name: "package-review", source: "package" }),
    ]);
  });

  it("rejects package resources whose real path escapes the package root", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();
    const packageRoot = join(cwd, "local-package");
    const outside = await temporaryDirectory();
    await writeResource(
      packageRoot,
      "package.json",
      JSON.stringify({
        name: "symlink-package",
        version: "1.0.0",
        pi: { prompts: ["./prompts"] },
      }),
    );
    await writeResource(
      outside,
      "review.md",
      "---\nname: escaped\ndescription: outside\n---\noutside",
    );
    await mkdir(packageRoot, { recursive: true });
    await symlink(outside, join(packageRoot, "prompts"));

    const index = await new ResourceLoader().discover({
      ...options(cwd, globalRoot, projectRoot, cliRoot),
      packageRoots: [packageRoot],
    });

    expect(index.prompts.map((prompt) => prompt.name)).not.toContain("escaped");
    expect(index.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "invalid", resource: "packages" }),
      ]),
    );
  });

  it("applies CLI settings after global and trusted project settings", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();
    await writeResource(
      globalRoot,
      "settings.json",
      '{"model":"global","nested":{"global":true}}',
    );
    await writeResource(
      projectRoot,
      "settings.json",
      '{"model":"project","nested":{"project":true}}',
    );
    await writeResource(
      cliRoot,
      "settings.json",
      '{"model":"cli","nested":{"cli":true}}',
    );

    const index = await new ResourceLoader().discover(
      options(cwd, globalRoot, projectRoot, cliRoot),
    );

    expect(index.settings).toEqual({
      model: "cli",
      nested: { global: true, project: true, cli: true },
    });
  });

  it("keeps valid CLI settings when global and project settings are malformed", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();
    await writeResource(globalRoot, "settings.json", "[]");
    await writeResource(projectRoot, "settings.json", "{not-json");
    await writeResource(cliRoot, "settings.json", '{"model":"cli"}');

    const index = await new ResourceLoader().discover(
      options(cwd, globalRoot, projectRoot, cliRoot),
    );

    expect(index.settings).toEqual({ model: "cli" });
    const settingsDiagnostics = index.diagnostics.filter(
      (item) => item.resource === "settings",
    );
    expect(settingsDiagnostics).toHaveLength(2);
    expect(settingsDiagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: join(globalRoot, "settings.json") }),
        expect.objectContaining({ path: join(projectRoot, "settings.json") }),
      ]),
    );
  });

  it("uses documented source priority for duplicate extensions", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();
    for (const [root, body] of [
      [globalRoot, "global"],
      [projectRoot, "project"],
      [cliRoot, "cli"],
    ] as const) {
      await writeResource(
        root,
        "extensions/shared.ts",
        `export const source = "${body}";`,
      );
    }

    const index = await new ResourceLoader().discover(
      options(cwd, globalRoot, projectRoot, cliRoot),
    );

    expect(index.extensions).toEqual([
      expect.objectContaining({ name: "shared", source: "cli" }),
    ]);
  });

  it("isolates invalid themes and reports conflicting keybindings", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();
    await writeResource(
      globalRoot,
      "themes/valid.json",
      '{"name":"valid","colors":{"text":"white"}}',
    );
    await writeResource(
      globalRoot,
      "themes/invalid.json",
      '{"name":"invalid","colors":{"text":false}}',
    );
    await writeResource(
      globalRoot,
      "keybindings/conflict.json",
      '{"name":"conflict","bindings":[{"key":"ctrl-x","command":"one"},{"key":"ctrl-x","command":"two"}]}',
    );
    await writeResource(globalRoot, "themes/empty.json", '{"name":"","colors":{}}');
    await writeResource(
      globalRoot,
      "themes/whitespace.json",
      '{"name":"   ","colors":{"text":"white"}}',
    );
    await writeResource(
      globalRoot,
      "keybindings/empty.json",
      '{"name":"empty","bindings":{"":"command","ctrl-y":" "}}',
    );
    await writeResource(
      globalRoot,
      "keybindings/whitespace.json",
      '{"name":"   ","bindings":{"ctrl-y":"command"}}',
    );

    const index = await new ResourceLoader().discover(
      options(cwd, globalRoot, projectRoot, cliRoot),
    );

    expect(index.themes.map((theme) => theme.name)).toEqual(["valid"]);
    expect(index.keybindings.map((keybinding) => keybinding.name)).toEqual([
      "conflict",
    ]);
    expect(index.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "invalid", resource: "themes" }),
        expect.objectContaining({
          type: "conflict",
          resource: "keybindings",
          key: "ctrl-x",
        }),
        expect.objectContaining({ type: "invalid", resource: "keybindings" }),
        expect.objectContaining({ type: "invalid", resource: "keybindings" }),
      ]),
    );
  });

  it("isolates malformed skills from valid skills", async () => {
    const cwd = await temporaryDirectory();
    const globalRoot = await temporaryDirectory();
    const projectRoot = join(cwd, ".pi");
    const cliRoot = await temporaryDirectory();
    await writeResource(
      globalRoot,
      "skills/good/SKILL.md",
      "---\nname: good\ndescription: valid\n---\nvalid",
    );
    await writeResource(
      globalRoot,
      "skills/bad/SKILL.md",
      "---\nname: bad\n---\ninvalid",
    );

    const index = await new ResourceLoader().discover(
      options(cwd, globalRoot, projectRoot, cliRoot),
    );

    expect(index.skills.map((skill) => skill.name)).toEqual(["good"]);
    expect(index.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "invalid", resource: "skills" }),
      ]),
    );
  });

  it("loads persistent S13 fixtures for priority, templates, settings, and packages", async () => {
    const fixtureRoot = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "fixtures/s13-resources",
    );
    const index = await new ResourceLoader().discover({
      cwd: fixtureRoot,
      globalRoot: join(fixtureRoot, "global"),
      projectRoot: join(fixtureRoot, "project"),
      packageRoots: [join(fixtureRoot, "package"), join(fixtureRoot, "unsafe-package")],
      trust: { cwd: fixtureRoot, decision: "always" },
      disabled: { themes: true },
    });

    expect(index.prompts.find((prompt) => prompt.name === "review")).toMatchObject({
      source: "project",
    });
    expect(index.prompts.find((prompt) => prompt.name === "template")).toBeDefined();
    expect(index.themes).toEqual([]);
    expect(index.settings).toMatchObject({ model: "project", retries: 2 });
    expect(index.packages).toEqual([
      expect.objectContaining({ name: "fixture-package", version: "1.0.0" }),
    ]);
    expect(index.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          resource: "packages",
          type: "invalid",
          path: expect.stringContaining("unsafe-package"),
        }),
      ]),
    );
  });
});
