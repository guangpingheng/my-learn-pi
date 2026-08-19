import { describe, expect, it } from "vitest";

import { slugify } from "../src/slugify.js";

describe("slugify", () => {
  it("removes punctuation while creating a stable lowercase slug", () => {
    expect(slugify("Hello, TypeScript! 2026")).toBe("hello-typescript-2026");
  });
});
