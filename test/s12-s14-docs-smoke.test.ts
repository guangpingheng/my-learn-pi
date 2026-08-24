import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runDocsSmoke } from "../scripts/docs-smoke.js";

const root = process.cwd();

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
    expect(sourceMap).toMatch(/teaching Runtime/iu);
    expect(sourceMap).toMatch(/MCP/iu);
    expect(sourceMap).toMatch(/sub-agent/iu);
    expect(sourceMap).toMatch(/plan mode/iu);
    expect(sourceMap).toMatch(/manual/iu);
    expect(glossary).toMatch(/Runtime/iu);
    expect(glossary).toMatch(/Project Trust/iu);
    expect(glossary).toMatch(/ResourceLoader/iu);
    expect(glossary).toMatch(/ExtensionHost/iu);
    expect(glossary).toMatch(/ProviderRegistry/iu);
    expect(glossary).toMatch(/manual/iu);
  });
});
