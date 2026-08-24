import { describe, expect, it } from "vitest";
import { runDocsSmoke } from "../scripts/docs-smoke.js";

describe("documentation smoke checks", () => {
  it("validates the chapter layout, commands, and tracked-file hygiene", async () => {
    const result = await runDocsSmoke(process.cwd());

    expect(result.chapterCount).toBe(14);
    expect(result.commandCount).toBeGreaterThan(0);
    expect(result.trackedFileCount).toBeGreaterThan(0);
  });
});
