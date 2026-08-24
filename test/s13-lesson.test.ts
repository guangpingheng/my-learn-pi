import { describe, expect, it } from "vitest";

import { runResourceExtensionExample } from "../sessions/zh/s13-resource-extension-platform/main.js";

describe("S13 resource and extension lesson", () => {
  it("teaches resource visibility, priority, and extension boundaries offline", async () => {
    const lines: string[] = [];
    const result = await runResourceExtensionExample((...values) => {
      lines.push(values.map((value) => String(value)).join(" "));
    });
    const output = lines.join("\n");

    expect(output).toContain("Resources: skills, prompts, settings, themes, packages");
    expect(output).toContain(
      "Resource names: skills=global-skill,project-only prompts=package,project-only,review packages=fixture-package",
    );
    expect(output).toContain("Prompt priority: review=project");
    expect(output).toContain("Package resources: prompts=package");
    expect(output).toContain("Expanded prompt: project review for src/app.ts");
    expect(output).toContain("Package prompt: package prompt for src/app.ts");
    expect(output).toContain("Settings: model=project");
    expect(output).toContain("Theme priority: base=project");
    expect(output).toContain(
      "Trust never: skills=false prompts=false settings=false themes=false packages=false",
    );
    expect(output).toContain(
      "Trust always: skills=true prompts=true settings=true themes=true packages=true",
    );
    expect(output).toContain("Extension hook: before_agent_start=transformed");
    expect(output).toContain("Extension tool: fixture-tool -> tool result");
    expect(output).toContain("Extension command: fixture-command -> command result");
    expect(output).toContain("Custom UI: unavailable");
    expect(output).toContain("Cleanup: host-closed=true fixture-removed=true");

    expect(result.hostClosed).toBe(true);
    expect(result.fixtureRemoved).toBe(true);
    expect(result.cleanupEvents).toEqual(["extension", "runtime"]);

    const repeat: string[] = [];
    await runResourceExtensionExample((...values) => {
      repeat.push(values.map((value) => String(value)).join(" "));
    });
    expect(repeat).toEqual(lines);
  });
});
