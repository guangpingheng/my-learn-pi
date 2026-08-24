import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { dirname, join, parse, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);

const CHAPTERS = Array.from(
  { length: 11 },
  (_, index) => `s${String(index + 1).padStart(2, "0")}`,
);
const RUNTIME_CHAPTERS = ["s12", "s13", "s14"] as const;

const SECRET_PATTERNS = [
  /\b(?:OPENAI|ANTHROPIC|GEMINI|GOOGLE)_API_KEY[ \t]*=[ \t]*["']?(?!$|your(?:[-_ ]|$)|你的|replace(?:[-_ ]|$)|placeholder|<|\$\{)[^\s"'`]+/imu,
  /\b(?:AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY)[ \t]*=[ \t]*["']?(?!$|your|replace|placeholder|<|\$\{)[^\s"'`]+/iu,
  /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|AKIA[A-Z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/u,
  /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/u,
];
const PI_SOURCE_SHA = "b7bb00b936dbe21b8e160b3e89efdec361846699";
const PI_TUI_RELEASE = "v0.84.2";
const CREDENTIAL_ENV_NAMES = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "PI_API_KEY",
  "API_KEY",
  "AUTH_TOKEN",
  "ACCESS_TOKEN",
] as const;
const EXPECTED_PI_SOURCE_URLS = [
  `https://github.com/earendil-works/pi/tree/${PI_SOURCE_SHA}/packages/agent`,
  `https://github.com/earendil-works/pi/tree/${PI_SOURCE_SHA}/packages/ai`,
  `https://github.com/earendil-works/pi/tree/${PI_SOURCE_SHA}/packages/coding-agent`,
  `https://github.com/earendil-works/pi/tree/${PI_TUI_RELEASE}/packages/tui`,
  `https://github.com/earendil-works/pi/tree/${PI_TUI_RELEASE}/packages/tui/src/tui.ts`,
  `https://github.com/earendil-works/pi/tree/${PI_TUI_RELEASE}/packages/tui/src/tui-main-screen.ts`,
  `https://github.com/earendil-works/pi/tree/${PI_TUI_RELEASE}/packages/tui/src/tui-alt-screen.ts`,
  `https://github.com/earendil-works/pi/tree/${PI_TUI_RELEASE}/packages/tui/src/terminal.ts`,
  `https://github.com/earendil-works/pi/tree/${PI_TUI_RELEASE}/packages/tui/src/components/text.ts`,
  `https://github.com/earendil-works/pi/tree/${PI_TUI_RELEASE}/packages/tui/src/components/input.ts`,
  `https://github.com/earendil-works/pi/tree/${PI_TUI_RELEASE}/packages/tui/src/keys.ts`,
  `https://github.com/earendil-works/pi/tree/${PI_TUI_RELEASE}/packages/tui/src/index.ts`,
] as const;

export interface DocsSmokeResult {
  chapterCount: number;
  commandCount: number;
  trackedFileCount: number;
  defaultEntrypoints: string[];
}

async function trackedFiles(root: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const { stdout } = await execFileAsync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: root,
      env,
      maxBuffer: 4 * 1024 * 1024,
      encoding: "utf8",
    },
  );
  return stdout.split("\0").filter(Boolean);
}

export function createSanitizedChildEnvironment(
  homeDir: string,
  tempDir: string,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: homeDir,
    TMPDIR: tempDir,
    TMP: tempDir,
    TEMP: tempDir,
    NODE_COMPILE_CACHE: join(tempDir, "node-compile-cache"),
    CI: "1",
    NODE_ENV: "test",
    npm_config_cache: join(tempDir, "npm-cache"),
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
  };
  for (const name of CREDENTIAL_ENV_NAMES) delete environment[name];
  return environment;
}

async function assertFile(path: string, failures: string[]): Promise<void> {
  try {
    const details = await stat(path);
    if (!details.isFile()) {
      failures.push(`${path} is not a file`);
    }
  } catch {
    failures.push(`${path} is missing`);
  }
}

function readNpmCommands(content: string): string[] {
  return [...content.matchAll(/\bnpm\s+run\s+([a-z0-9:_-]+)/giu)]
    .map((match) => match[1])
    .filter((command): command is string => command !== undefined);
}

function assertNoSecret(content: string, path: string, failures: string[]): void {
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(content)) {
      failures.push(`possible secret value in ${path}`);
      return;
    }
  }
}

function assertPiSourceMap(content: string, path: string, failures: string[]): void {
  const urls = [
    ...content.matchAll(/https:\/\/github\.com\/earendil-works\/pi\/tree\/[^)\s]+/gu),
  ].map((match) => match[0]);
  const expected = new Set<string>(EXPECTED_PI_SOURCE_URLS);

  for (const url of urls) {
    if (!expected.has(url)) {
      failures.push(`unexpected or unpinned Pi source URL in ${path}: ${url}`);
    }
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const reference = parts[3];
    const target = parts.slice(4).join("/");
    const expectedReference = target.startsWith("packages/tui")
      ? PI_TUI_RELEASE
      : PI_SOURCE_SHA;
    if (reference !== expectedReference) {
      failures.push(`Pi source URL has wrong baseline in ${path}: ${url}`);
    }
    if (target.length === 0) {
      failures.push(`Pi source URL has no target path in ${path}: ${url}`);
    }
  }

  for (const url of EXPECTED_PI_SOURCE_URLS) {
    if (!content.includes(url)) {
      failures.push(`Pi source map is missing expected URL: ${url}`);
    }
  }
}

async function assertS13Result(path: string, failures: string[]): Promise<void> {
  try {
    const result: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isRecord(result) || result.hostClosed !== true) {
      failures.push("s13 cleanup result did not close the extension host");
    }
    if (!isRecord(result) || result.fixtureRemoved !== true) {
      failures.push("s13 cleanup result did not remove the temporary fixture");
    }
    if (
      !isRecord(result) ||
      !Array.isArray(result.cleanupEvents) ||
      result.cleanupEvents.join(",") !== "extension,runtime"
    ) {
      failures.push("s13 cleanup result did not drain extension and runtime resources");
    }
  } catch (error) {
    failures.push(
      `s13 cleanup result was unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function runDocsSmoke(root: string): Promise<DocsSmokeResult> {
  const failures: string[] = [];
  const environmentRoot = await mkdtemp(join(tmpdir(), "my-learn-pi-docs-env-"));
  const homeDir = join(environmentRoot, "home");
  const tempDir = join(environmentRoot, "tmp");
  await mkdir(homeDir, { recursive: true });
  await mkdir(tempDir, { recursive: true });
  const childEnvironment = createSanitizedChildEnvironment(homeDir, tempDir);

  try {
    const packageJson = JSON.parse(
      await readFile(join(root, "package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };
    const scripts = new Set(Object.keys(packageJson.scripts ?? {}));
    const chapterExamples: Record<string, string | readonly string[]> = {
      s01: "S01 deterministic example",
      s04: "S04 deterministic example",
      s11: "S11 deterministic example",
      s12: "Trust:",
      s13: "Cleanup: host-closed=true fixture-removed=true",
      s14: [
        "S14 deterministic example",
        "Provider: offline/fixture-model",
        "Auth profile: offline-fixture-profile",
        "Credentials required: true",
        "Usage: tokens=7 cost=0.00001",
        'Telemetry: {"apiKey":"[REDACTED]","label":"fixture"}',
        "JSON events: 2",
        "RPC exchange: 7 responses",
        "SDK subscription: text-delta,usage,done,text-delta,done,text-delta,usage,done,text-delta,done",
        "Parallel reads: read-a:started,read-b:started,A,B",
        "Fake MCP: mcp-ok",
        "Container policy: network=none runner=not-started",
      ],
    };
    const files = await trackedFiles(root, childEnvironment);
    const readmes = files.filter((path) =>
      parse(path).base.toLowerCase().startsWith("readme"),
    );

    for (const chapter of CHAPTERS) {
      const matches = files.filter(
        (path) =>
          path.startsWith(`sessions/zh/${chapter}-`) &&
          (path.endsWith("/main.ts") || path.endsWith("/README.md")),
      );
      const chapterDirectories = new Set(
        matches.map((path) => dirname(join(root, path))),
      );
      if (chapterDirectories.size !== 1) {
        failures.push(`expected one directory for ${chapter}`);
        continue;
      }
      const chapterDirectory = [...chapterDirectories][0];
      if (chapterDirectory === undefined) {
        continue;
      }
      await assertFile(join(chapterDirectory, "main.ts"), failures);
      await assertFile(join(chapterDirectory, "README.md"), failures);
    }

    for (const chapter of RUNTIME_CHAPTERS) {
      const matches = files.filter(
        (path) =>
          path.startsWith(`sessions/zh/${chapter}-`) &&
          (path.endsWith("/main.ts") || path.endsWith("/README.md")),
      );
      if (matches.length === 0) {
        if (chapter === "s14" && !scripts.has("s14")) continue;
        failures.push(`expected one directory for ${chapter}`);
        continue;
      }
      const chapterDirectories = new Set(
        matches.map((path) => dirname(join(root, path))),
      );
      if (chapterDirectories.size !== 1) {
        failures.push(`expected one directory for ${chapter}`);
        continue;
      }
      const chapterDirectory = [...chapterDirectories][0];
      if (chapterDirectory === undefined) continue;
      await assertFile(join(chapterDirectory, "main.ts"), failures);
      await assertFile(join(chapterDirectory, "README.md"), failures);
    }

    let commandCount = 0;
    for (const path of readmes) {
      const content = await readFile(join(root, path), "utf8");
      for (const command of readNpmCommands(content)) {
        commandCount += 1;
        if (!scripts.has(command)) {
          failures.push(`${path} references missing npm script: ${command}`);
        }
      }
      if (/\bnpx\s+tsx\b/iu.test(content)) {
        failures.push(`${path} uses npx tsx instead of a declared npm script`);
      }
    }

    const sourceMapPath = "references/pi-source-map.md";
    const sourceMap = await readFile(join(root, sourceMapPath), "utf8");
    assertPiSourceMap(sourceMap, sourceMapPath, failures);

    for (const path of files) {
      assertNoSecret(await readFile(join(root, path), "utf8"), path, failures);
    }

    const optionalExamples = new Set(["s14"]);
    const defaultEntrypoints = RUNTIME_CHAPTERS.filter((script) => scripts.has(script));

    for (const [script, markers] of Object.entries(chapterExamples)) {
      if (!scripts.has(script) && optionalExamples.has(script)) continue;
      const resultDirectory =
        script === "s13"
          ? await mkdtemp(join(tempDir, "my-learn-pi-docs-s13-"))
          : undefined;
      const resultPath =
        resultDirectory === undefined
          ? undefined
          : join(resultDirectory, "result.json");
      try {
        const result = await execFileAsync("npm", ["run", script], {
          cwd: root,
          env: {
            ...childEnvironment,
            ...(resultPath === undefined ? {} : { PI_S13_RESULT_FILE: resultPath }),
          },
          maxBuffer: 256 * 1024,
        });
        const expectedMarkers = Array.isArray(markers) ? markers : [markers];
        for (const marker of expectedMarkers) {
          if (!result.stdout.includes(marker)) {
            failures.push(`${script} did not print deterministic marker: ${marker}`);
          }
        }
        if (resultPath !== undefined) await assertS13Result(resultPath, failures);
      } catch (error) {
        failures.push(
          `${script} default example failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        if (resultDirectory !== undefined) {
          await rm(resultDirectory, { recursive: true, force: true });
        }
      }
    }

    const requiredIgnoredPaths: Array<[string, string]> = [
      [".env", ".env"],
      ["node_modules", "node_modules/"],
      ["coverage", "coverage/"],
      ["dist", "dist/"],
      ["sessions-data", "sessions-data/"],
      [".my-pi", ".my-pi/"],
      ["output", "output/"],
      ["node-compile-cache", "node-compile-cache/"],
      ["tsx-*", "tsx-test/"],
    ];
    const gitignore = await readFile(join(root, ".gitignore"), "utf8");
    for (const [ignoredPath, probe] of requiredIgnoredPaths) {
      const ignored = await execFileAsync("git", ["check-ignore", "-q", probe], {
        cwd: root,
        env: childEnvironment,
      }).then(
        () => true,
        () => false,
      );
      if (!ignored || !gitignore.includes(ignoredPath)) {
        failures.push(`.gitignore does not cover ${ignoredPath}`);
      }
    }

    if (failures.length > 0) {
      throw new Error(`Documentation smoke failed:\n- ${failures.join("\n- ")}`);
    }

    return {
      chapterCount: CHAPTERS.length + RUNTIME_CHAPTERS.length,
      commandCount,
      trackedFileCount: files.length,
      defaultEntrypoints: [...defaultEntrypoints],
    };
  } finally {
    await rm(environmentRoot, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const result = await runDocsSmoke(root);
  console.log(
    `Documentation smoke passed: ${result.chapterCount} chapters, ${result.commandCount} npm commands, ${result.trackedFileCount} tracked files.`,
  );
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(entrypoint).href) {
  await main();
}
