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

  it("canonicalizes a symlinked cwd before walking context ancestors", async () => {
    const root = await temporaryDirectory();
    const actual = join(root, "actual-project");
    const linked = join(root, "linked-project");
    const cwd = join(linked, "nested");
    await mkdir(join(actual, "nested"), { recursive: true });
    await writeFile(join(actual, "AGENTS.md"), "actual project instructions");
    await symlink(actual, linked);

    const files = await new ContextFileLoader().load(cwd);

    expect(files.map((file) => file.path)).toContain(join(actual, "AGENTS.md"));
    expect(files.every((file) => !file.path.startsWith(`${linked}/`))).toBe(true);
  });

  it("does not mark project B context trusted with project A trust", async () => {
    const projectA = await temporaryDirectory();
    const projectB = await temporaryDirectory();
    await writeFile(join(projectB, "AGENTS.md"), "project B instructions");

    const files = await new ContextFileLoader().load(projectB, {
      trust: { cwd: projectA, decision: "always" },
    });

    expect(
      files.find((file) => file.path === join(projectB, "AGENTS.md")),
    ).toMatchObject({
      trust: "untrusted",
    });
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

  it("defers reading the current skill body until explicit expansion", async () => {
    const root = await temporaryDirectory();
    const path = await createSkill(root, "deferred", "initial body");
    const registry = new SkillRegistry();

    await registry.discover([{ path: root, source: "global" }], "always");
    await writeFile(
      path,
      "---\nname: deferred\ndescription: deferred body\n---\nupdated body",
    );

    expect((await registry.expand("deferred")).content).toBe("updated body");
  });

  it("reports a full-content descriptor hash that changes with the body", async () => {
    const root = await temporaryDirectory();
    const path = await createSkill(root, "hashed", "first body");
    const registry = new SkillRegistry();

    const [before] = await registry.discover(
      [{ path: root, source: "global" }],
      "always",
    );
    await writeFile(
      path,
      "---\nname: hashed\ndescription: hash test\n---\nsecond body",
    );
    const [after] = await registry.discover(
      [{ path: root, source: "global" }],
      "always",
    );

    expect(before?.contentHash).toHaveLength(64);
    expect(after?.contentHash).toHaveLength(64);
    expect(after?.contentHash).not.toBe(before?.contentHash);
  });

  it("uses literal replacement values during argument expansion", async () => {
    const root = await temporaryDirectory();
    await createSkill(
      root,
      "literal-args",
      "one=$1\ntwo=$2\nthree=$3\nfour=$4\nall=$ARGUMENTS",
    );
    const registry = new SkillRegistry();
    await registry.discover([{ path: root, source: "global" }], "always");

    const args = ["$&", "$`", "$'", '"quoted"'];
    expect((await registry.expand("literal-args", args)).content).toBe(
      'one=$&\ntwo=$`\nthree=$\'\nfour="quoted"\nall=$& $` $\' "quoted"\n',
    );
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

  it("does not let trust for project A expose project B skills", async () => {
    const projectA = await temporaryDirectory();
    const projectB = await temporaryDirectory();
    await createSkill(join(projectA, ".pi", "skills"), "project-a", "A body");
    await createSkill(join(projectB, ".pi", "skills"), "project-b", "B body");
    const trust = { cwd: projectA, decision: "always" as const };
    const registry = new SkillRegistry();

    expect(resolveProjectResources(projectA, trust).skills).toBe(true);
    expect(resolveProjectResources(projectB, trust).skills).toBe(false);
    expect(await registry.discover([projectPath(projectB)], trust)).toEqual([]);
    expect(
      (
        await registry.discover([projectPath(projectA), projectPath(projectB)], trust)
      ).map((skill) => skill.name),
    ).toEqual(["project-a"]);
    const global = await temporaryDirectory();
    await createSkill(global, "global-skill", "global body");
    expect(
      (await registry.discover([global], trust)).map((skill) => skill.name),
    ).toEqual(["global-skill"]);
  });

  it("requires a trusted cwd for explicitly project-scoped bare always trust", async () => {
    const project = await temporaryDirectory();
    await createSkill(join(project, ".pi", "skills"), "scoped", "scoped body");

    const unscoped = new SkillRegistry();
    expect(await unscoped.discover([projectPath(project)], "always")).toEqual([]);
    expect(unscoped.diagnostics).toEqual([
      expect.objectContaining({ type: "trust", path: projectPath(project).path }),
    ]);

    const scoped = new SkillRegistry({ cwd: project });
    expect(
      (await scoped.discover([projectPath(project)], "always")).map(
        (skill) => skill.name,
      ),
    ).toEqual(["scoped"]);
  });

  it("rejects project skill roots whose real path escapes the trusted project", async () => {
    const projectA = await temporaryDirectory();
    const projectB = await temporaryDirectory();
    await mkdir(join(projectA, ".pi"), { recursive: true });
    await createSkill(join(projectB, ".pi", "skills"), "escaped", "B body");
    const escapedRoot = join(projectA, ".pi", "skills");
    await symlink(join(projectB, ".pi", "skills"), escapedRoot);

    expect(
      await new SkillRegistry().discover([{ path: escapedRoot, source: "project" }], {
        cwd: projectA,
        decision: "always",
      }),
    ).toEqual([]);
  });

  it("classifies an external symlink into the project as project-scoped", async () => {
    const project = await temporaryDirectory();
    const external = await temporaryDirectory();
    const global = await temporaryDirectory();
    const projectSkills = join(project, ".pi", "skills");
    await createSkill(projectSkills, "linked-project", "project body");
    await createSkill(global, "legitimate-global", "global body");
    const externalPath = join(external, "project-link");
    await symlink(projectSkills, externalPath);

    const registry = new SkillRegistry();
    expect(
      await registry.discover([externalPath], { cwd: project, decision: "never" }),
    ).toEqual([]);
    expect(
      (
        await registry.discover([{ path: global, source: "global" }], {
          cwd: project,
          decision: "never",
        })
      ).map((skill) => skill.name),
    ).toEqual(["legitimate-global"]);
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

  it("rejects non-empty frontmatter lines without a colon", async () => {
    const root = await temporaryDirectory();
    await mkdir(join(root, "malformed"), { recursive: true });
    await writeFile(
      join(root, "malformed", "SKILL.md"),
      "---\nname: malformed\ndescription: valid description\nnot valid\n---\nbody",
    );

    await expect(
      new SkillRegistry().discover([{ path: root, source: "global" }], "always"),
    ).rejects.toThrow(/frontmatter line|colon/i);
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
    const absentInteractive = new TrustStore({ homeDir: home });
    expect(absentInteractive.get(cwd).decision).toBe("ask");
    await mkdir(join(home, ".pi", "agent"), { recursive: true });
    await writeFile(join(home, ".pi", "agent", "trust.json"), "not json");
    expect(new TrustStore({ homeDir: home }).get(cwd).decision).toBe("never");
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

  it("fails closed when the trust file cannot be read", async () => {
    const home = await temporaryDirectory();
    const cwd = join(home, "project");
    const trustPath = join(home, "trust-directory");
    await mkdir(cwd);
    await mkdir(trustPath);

    expect(new TrustStore({ filePath: trustPath }).get(cwd).decision).toBe("never");
  });

  it("fails closed for a dangling trust-file symlink", async () => {
    const home = await temporaryDirectory();
    const cwd = join(home, "project");
    const trustPath = join(home, "trust.json");
    await mkdir(cwd);
    await symlink(join(home, "missing-trust.json"), trustPath);

    expect(new TrustStore({ filePath: trustPath }).get(cwd).decision).toBe("never");
  });
});
