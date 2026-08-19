import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { ModelProvider } from "../../../src/llm/provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import { createApp } from "../src/app.js";
import { resolveConfig } from "../src/config/config.js";
import type { ApplicationEvent } from "../src/tui/events.js";

describe("my-pi application event path", () => {
  it("emits progress, diff, and final events for an application run", async () => {
    const root = await mkdtemp(join(tmpdir(), "my-pi-events-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-events-sessions-"));
    try {
      const responses: StreamEvent[][] = [
        [
          {
            type: "tool-call",
            id: "write-1",
            name: "write_file",
            arguments: JSON.stringify({ path: "fixture.txt", content: "changed\n" }),
          },
          { type: "done", reason: "tool_calls" },
        ],
        [
          { type: "text-delta", text: "finished" },
          { type: "done", reason: "stop" },
        ],
      ];
      let request = 0;
      const provider: ModelProvider = {
        async *stream(): AsyncIterable<StreamEvent> {
          yield* responses[request++] ?? [];
        },
      };
      const approvalOperations: string[] = [];
      const applicationEvents: ApplicationEvent[] = [];
      const app = createApp({
        config: resolveConfig(
          ["--workspace", root, "--session-root", sessions, "--mode", "edit"],
          {},
          {},
        ),
        provider,
        approvalPrompter: {
          confirm: async (operation) => {
            approvalOperations.push(operation.description ?? operation.kind);
            return true;
          },
        },
        uiEventSinkFactory: () => async (event) => {
          applicationEvents.push(event);
        },
      });

      for await (const event of app.agent.run("edit fixture", {
        sessionId: "events",
      })) {
        void event;
      }

      expect(await readFile(join(root, "fixture.txt"), "utf8")).toBe("changed\n");
      expect(approvalOperations).toEqual(["write:fixture.txt"]);
      expect(applicationEvents.map((event) => event.type)).toEqual([
        "tool-progress",
        "approval-request",
        "approval-result",
        "tool-progress",
        "audit",
        "diff-summary",
        "final-result",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });
});
