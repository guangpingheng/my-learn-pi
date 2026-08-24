import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  createSanitizedChildEnvironment,
  runDocsSmoke,
} from "../scripts/docs-smoke.js";

const root = process.cwd();
const execFileAsync = promisify(execFile);
const PI_SOURCE_SHA = "b7bb00b936dbe21b8e160b3e89efdec361846699";

async function readRootFile(name: string): Promise<string> {
  return readFile(join(root, name), "utf8");
}

describe("S12-S14 documentation coverage", () => {
  it("executes all runtime chapter defaults through docs smoke", async () => {
    const result = await runDocsSmoke(root);

    expect(result.chapterCount).toBe(14);
    expect(result.defaultEntrypoints).toEqual(["s12", "s13", "s14"]);
  });

  it("documents runtime capabilities with explicit coverage status", async () => {
    const [readme, readmeZh] = await Promise.all([
      readRootFile("README.md"),
      readRootFile("README.zh.md"),
    ]);

    expect(readmeZh).toMatch(/14 步学习路径/u);
    for (const content of [readme, readmeZh]) {
      expect(content).toMatch(/S12/iu);
      expect(content).toMatch(/S13/iu);
      expect(content).toMatch(/S14/iu);
      expect(content).toMatch(/npm run s12/iu);
      expect(content).toMatch(/npm run s13/iu);
      expect(content).toMatch(/npm run s14/iu);
      expect(content).toMatch(/covered/iu);
      expect(content).toMatch(/partial/iu);
      expect(content).toMatch(/manual/iu);
      expect(content).toMatch(/not-in-core/iu);
      expect(content).toMatch(/Pi source path/iu);
      expect(content).toMatch(/security boundary/iu);
      expect(content).toMatch(/teaching Runtime/iu);
      expect(content).toMatch(/MCP/iu);
      expect(content).toMatch(/sub-agent/iu);
      expect(content).toMatch(/plan mode/iu);
      expect(content).toMatch(/todo/iu);
      expect(content).toMatch(/permission popup/iu);
      expect(content).toMatch(/real provider/iu);
      expect(content).toMatch(/Docker/iu);
      expect(content).toMatch(/production-oriented/iu);
      expect(content).toMatch(/resume/iu);
      expect(content).toMatch(/credential|凭据/iu);
      expect(content).not.toContain("s14-api-key-secret");
      expect(content).not.toContain("s14-metadata-secret");
    }
  });

  it("keeps the Pi source map and glossary aligned with S12-S14", async () => {
    const [sourceMap, glossary] = await Promise.all([
      readRootFile("references/pi-source-map.md"),
      readRootFile("references/glossary.md"),
    ]);

    expect(sourceMap).toMatch(/S12.*S13.*S14/isu);
    expect(sourceMap).toContain(PI_SOURCE_SHA);
    expect(sourceMap).not.toMatch(/github\.com\/earendil-works\/pi\/tree\/main/iu);
    expect(sourceMap).toContain(
      `https://github.com/earendil-works/pi/tree/${PI_SOURCE_SHA}/packages/agent`,
    );
    expect(sourceMap).toContain(
      `https://github.com/earendil-works/pi/tree/${PI_SOURCE_SHA}/packages/ai`,
    );
    expect(sourceMap).toContain(
      `https://github.com/earendil-works/pi/tree/${PI_SOURCE_SHA}/packages/coding-agent`,
    );
    expect(sourceMap).toContain(
      "https://github.com/earendil-works/pi/tree/v0.84.2/packages/tui",
    );
    expect(sourceMap).toMatch(/teaching Runtime/iu);
    expect(sourceMap).toMatch(/MCP/iu);
    expect(sourceMap).toMatch(/sub-agent/iu);
    expect(sourceMap).toMatch(/plan mode/iu);
    expect(sourceMap).toMatch(/todo/iu);
    expect(sourceMap).toMatch(/permission popup/iu);
    expect(sourceMap).toMatch(/manual/iu);
    expect(glossary).toMatch(/Runtime/iu);
    expect(glossary).toMatch(/Project Trust/iu);
    expect(glossary).toMatch(/ResourceLoader/iu);
    expect(glossary).toMatch(/ExtensionHost/iu);
    expect(glossary).toMatch(/ProviderRegistry/iu);
    expect(glossary).toMatch(/manual/iu);
  });

  it("requires meaningful deterministic S14 release markers", async () => {
    const { stdout } = await execFileAsync("npm", ["run", "s14"], {
      cwd: root,
      env: createSanitizedChildEnvironment(tmpdir(), tmpdir()),
      maxBuffer: 256 * 1024,
    });

    for (const marker of [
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
    ]) {
      expect(stdout).toContain(marker);
    }
  });

  it("builds a minimal child environment without credentials", () => {
    const environment = createSanitizedChildEnvironment(
      "/tmp/docs-home",
      "/tmp/docs-temp",
    );

    expect(environment).toMatchObject({
      HOME: "/tmp/docs-home",
      TMPDIR: "/tmp/docs-temp",
      TMP: "/tmp/docs-temp",
      TEMP: "/tmp/docs-temp",
      CI: "1",
    });
    expect(environment).not.toHaveProperty("OPENAI_API_KEY");
    expect(environment).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(environment).not.toHaveProperty("AWS_SECRET_ACCESS_KEY");
    expect(
      Object.keys(environment).every((key) =>
        [
          "PATH",
          "HOME",
          "TMPDIR",
          "TMP",
          "TEMP",
          "NODE_COMPILE_CACHE",
          "CI",
          "NODE_ENV",
          "npm_config_cache",
          "npm_config_update_notifier",
          "npm_config_fund",
          "npm_config_audit",
        ].includes(key),
      ),
    ).toBe(true);
  });
});
