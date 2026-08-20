import { mkdtemp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ContextFileLoader } from "../src/pi-runtime/context/context-files.js";
import {
  SkillRegistry,
  type SkillSearchPath,
} from "../src/pi-runtime/resources/skills.js";
import {
  resolveProjectResources,
  TrustStore,
  type TrustLevel,
} from "../src/pi-runtime/resources/trust.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await import("node:fs/promises").then(({ rm }) =>
        rm(directory, { recursive: true, force: true }),
      );
    }),
  );
});

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), "pi-resources-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function createSkill(
  root: string,
  name: string,
  body: string,
  description = `${name} description`,
) {
  const directory = join(root, name);
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`,
  );
  return join(directory, "SKILL.md");
}

function projectPath(root: string): SkillSearchPath {
  return { path: join(root, ".pi", "skills"), source: "project" };
}

describe("S12 context files", () => {
  it("loads global and ancestor files in deterministic precedence order", async () => {
    const home = await temporaryDirectory();
    const project = await temporaryDirectory();
    const nested = join(project, "packages", "app");
    await mkdir(nested, { recursive: true });
    await mkdir(join(home, ".pi", "agent"), { recursive: true });
    await writeFile(join(home, ".pi", "agent", "AGENTS.md"), "global agents");
    await writeFile(join(home, ".pi", "agent", "SYSTEM.md"), "global system");
    await writeFile(join(project, "AGENTS.md"), "root agents");
    await writeFile(join(project, "CLAUDE.md"), "root claude");
    await writeFile(join(nested, "AGENTS.md"), "nested agents");
    await writeFile(join(nested, "AGENTS.override.md"), "nested override");
    await writeFile(join(project, "SYSTEM.md"), "project system");
    await writeFile(join(nested, "APPEND_SYSTEM.md"), "append system");

    const files = await new ContextFileLoader({ homeDir: home }).load(nested);

    expect(files.map((file) => file.path)).toEqual([
      join(home, ".pi", "agent", "AGENTS.md"),
      join(project, "AGENTS.md"),
      join(project, "CLAUDE.md"),
      join(nested, "AGENTS.override.md"),
      join(home, ".pi", "agent", "SYSTEM.md"),
      join(project, "SYSTEM.md"),
      join(nested, "APPEND_SYSTEM.md"),
    ]);
    expect(files.map((file) => file.content)).toEqual([
      "global agents",
      "root agents",
      "root claude",
      "nested override",
      "global system",
      "project system",
      "append system",
    ]);
    expect(files.every((file) => file.contentHash.length === 64)).toBe(true);
    expect(
      files.every((file) => file.source === "global" || file.source === "project"),
    ).toBe(true);
  });

  it("supports disabling context files and bounds ancestor traversal", async () => {
    const root = await temporaryDirectory();
    let cwd = root;
    for (let index = 0; index < 4; index += 1) {
      cwd = join(cwd, `level-${index}`);
      await mkdir(cwd);
      await writeFile(join(cwd, "AGENTS.md"), `level ${index}`);
    }

    const loader = new ContextFileLoader({ maxDepth: 1 });
    expect((await loader.load(cwd)).map((file) => file.content)).toEqual(["level 3"]);
    expect(await loader.load(cwd, { noContextFiles: true })).toEqual([]);
  });

  it("does not follow context-file symlinks outside the project", async () => {
    const project = await temporaryDirectory();
    const outside = await temporaryDirectory();
    await writeFile(join(outside, "AGENTS.md"), "outside instructions");
    await symlink(join(outside, "AGENTS.md"), join(project, "AGENTS.md"));

    expect(await new ContextFileLoader().load(project)).toEqual([]);
  });
});

describe("S12 skills", () => {
  it("discovers metadata without loading bodies and expands arguments progressively", async () => {
    const root = await temporaryDirectory();
    const path = await createSkill(
      root,
      "repair-tests",
      "Fix $1 with these additional instructions: $ARGUMENTS.\nRaw: {{args}}",
    );
    const registry = new SkillRegistry();
    const [descriptor] = await registry.discover(
      [{ path: root, source: "global" }],
      "always",
    );

    expect(descriptor).toMatchObject({
      name: "repair-tests",
      description: "repair-tests description",
    });
    expect(descriptor).not.toHaveProperty("content");
    expect(descriptor?.contentHash).toHaveLength(64);

    const expanded = await registry.expand("repair-tests", ["src/a.ts", "run tests"]);
    expect(expanded).toMatchObject({ name: "repair-tests", path });
    expect(expanded.content).toContain("Fix src/a.ts");
    expect(expanded.content).toContain("src/a.ts run tests");
    expect(expanded.content).toContain("Raw: src/a.ts run tests");
  });

  it("filters project skills until trust permits them and diagnoses duplicates", async () => {
    const project = await temporaryDirectory();
    const global = await temporaryDirectory();
    await createSkill(join(project, ".pi", "skills"), "same-name", "project body");
    await createSkill(global, "same-name", "global body");
    await createSkill(global, "global-only", "global body");

    const registry = new SkillRegistry();
    const paths = [projectPath(project), { path: global, source: "global" as const }];
    const blocked = await registry.discover(paths, { cwd: project, decision: "never" });
    expect(blocked.map((skill) => skill.name)).toEqual(["global-only", "same-name"]);
    expect(blocked[1]?.trust).toBe("trusted");
    expect(registry.diagnostics).toEqual([]);

    const allowed = await registry.discover(paths, {
      cwd: project,
      decision: "always",
    });
    expect(allowed.map((skill) => skill.name)).toEqual(["global-only", "same-name"]);
    expect(allowed[1]?.path).toBe(
      join(project, ".pi", "skills", "same-name", "SKILL.md"),
    );
    expect(registry.diagnostics).toEqual([
      expect.objectContaining({ type: "duplicate", name: "same-name" }),
    ]);
  });

  it("rejects unsafe skill names, malformed frontmatter, and symlink escapes", async () => {
    const root = await temporaryDirectory();
    const outside = await temporaryDirectory();
    await createSkill(root, "bad_name", "body");
    await mkdir(join(root, "malformed"), { recursive: true });
    await writeFile(
      join(root, "malformed", "SKILL.md"),
      "---\nname: missing-description\n---\nbody",
    );
    await symlink(outside, join(root, "escape"));

    await expect(
      new SkillRegistry().discover([{ path: root, source: "global" }], "always"),
    ).rejects.toThrow(/invalid skill name|description/i);
    expect(await readFile(join(root, "bad_name", "SKILL.md"), "utf8")).toContain(
      "bad_name",
    );
  });

  it("does not recurse through a skill directory symlink", async () => {
    const root = await temporaryDirectory();
    const outside = await temporaryDirectory();
    await createSkill(outside, "outside", "outside body");
    await symlink(outside, join(root, "linked-skills"));

    expect(
      await new SkillRegistry().discover([{ path: root, source: "global" }], "always"),
    ).toEqual([]);
  });
});

describe("S12 project trust", () => {
  it.each<[TrustLevel, boolean]>([
    ["always", true],
    ["ask", false],
    ["never", false],
  ])("maps %s to project resource visibility", (decision, visible) => {
    expect(resolveProjectResources("/project", { decision, cwd: "/project" })).toEqual({
      settings: visible,
      skills: visible,
      extensions: visible,
      packages: visible,
    });
  });

  it("persists remembered decisions and fails closed for noninteractive asks", async () => {
    const home = await temporaryDirectory();
    const cwd = join(home, "project");
    await mkdir(cwd);
    const store = new TrustStore({ homeDir: home, nonInteractive: true });

    expect(store.get(cwd).decision).toBe("never");
    await mkdir(join(home, ".pi", "agent"), { recursive: true });
    await writeFile(join(home, ".pi", "agent", "trust.json"), "not json");
    expect(
      new TrustStore({ homeDir: home, nonInteractive: true }).get(cwd).decision,
    ).toBe("never");
    await store.set(cwd, "always", true);
    expect(
      new TrustStore({ homeDir: home, nonInteractive: true }).get(cwd).decision,
    ).toBe("always");
    await store.set(cwd, "never", false);
    expect(store.get(cwd).decision).toBe("never");
    expect(await readFile(join(home, ".pi", "agent", "trust.json"), "utf8")).toContain(
      cwd,
    );
  });
});
