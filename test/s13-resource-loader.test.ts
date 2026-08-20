import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  ResourceLoader,
  type ResourceLoaderOptions,
} from "../src/pi-runtime/resources/resource-loader.js";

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

    const index = await new ResourceLoader().discover(
      options(cwd, globalRoot, projectRoot, cliRoot),
    );

    expect(index.themes.map((theme) => theme.name)).toEqual(["valid"]);
    expect(index.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "invalid", resource: "themes" }),
        expect.objectContaining({
          type: "conflict",
          resource: "keybindings",
          key: "ctrl-x",
        }),
      ]),
    );
  });
});
