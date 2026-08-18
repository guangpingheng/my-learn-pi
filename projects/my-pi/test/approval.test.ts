import { describe, expect, it, vi } from "vitest";

import { ApprovalPolicy } from "../src/approvals/approval-policy.js";
import { TerminalPrompter } from "../src/approvals/terminal-prompter.js";

describe("final-agent approvals", () => {
  it("maps safe, auto-edit, and full-auto to the requested run modes", () => {
    const read = { kind: "read", description: "read source.ts" } as const;
    const write = {
      kind: "write",
      path: "source.ts",
      description: "write source.ts",
    } as const;
    const command = {
      kind: "command",
      command: "npm test",
      description: "run tests",
    } as const;

    expect(
      new ApprovalPolicy({ mode: "safe", runMode: "edit" }).canAutoApprove(
        read,
        "safe",
      ),
    ).toBe(true);
    expect(
      new ApprovalPolicy({ mode: "safe", runMode: "edit" }).canAutoApprove(
        write,
        "safe",
      ),
    ).toBe(false);
    expect(
      new ApprovalPolicy({ mode: "auto-edit", runMode: "edit" }).canAutoApprove(
        write,
        "auto-edit",
      ),
    ).toBe(true);
    expect(
      new ApprovalPolicy({ mode: "auto-edit", runMode: "edit" }).canAutoApprove(
        command,
        "auto-edit",
      ),
    ).toBe(false);
    expect(
      new ApprovalPolicy({ mode: "full-auto", runMode: "implement" }).canAutoApprove(
        command,
        "full-auto",
      ),
    ).toBe(true);
    expect(
      new ApprovalPolicy({ mode: "full-auto", runMode: "explain" }).canAutoApprove(
        write,
        "full-auto",
      ),
    ).toBe(false);
  });

  it("rejects dangerous commands even in full-auto and fails closed without a prompt", async () => {
    const policy = new ApprovalPolicy({ mode: "full-auto", runMode: "implement" });
    expect(
      policy.canAutoApprove(
        { kind: "command", command: "git reset --hard" },
        "full-auto",
      ),
    ).toBe(false);
    await expect(policy.approve("command:git reset --hard", {} as never)).resolves.toBe(
      false,
    );

    const prompter = new TerminalPrompter({ interactive: false });
    await expect(
      prompter.confirm({ kind: "command", command: "npm test" }),
    ).resolves.toBe(false);
  });

  it("uses the terminal prompter only for operations that are not auto-approved", async () => {
    const confirm = vi.fn(async () => true);
    const policy = new ApprovalPolicy({
      mode: "safe",
      runMode: "edit",
      prompter: { confirm },
    });

    await expect(policy.approve("write:source.ts", {} as never)).resolves.toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("fails closed for delete and unknown operation prefixes in every mode", async () => {
    for (const mode of ["safe", "auto-edit", "full-auto"] as const) {
      const confirm = vi.fn(async () => true);
      const policy = new ApprovalPolicy({
        mode,
        runMode: "implement",
        prompter: { confirm },
      });

      expect(policy.canAutoApprove("delete:source.ts", mode)).toBe(false);
      expect(policy.canAutoApprove("mystery:source.ts", mode)).toBe(false);
      expect(policy.canAutoApprove({ kind: "delete" } as never, mode)).toBe(false);
      expect(policy.canAutoApprove(null as never, mode)).toBe(false);
      await expect(policy.approve("delete:source.ts", {} as never)).resolves.toBe(
        false,
      );
      await expect(policy.approve("mystery:source.ts", {} as never)).resolves.toBe(
        false,
      );
      expect(confirm).not.toHaveBeenCalled();
    }
  });
});
