import {
  Container,
  Input,
  Key,
  ProcessTerminal,
  Text,
  TuiMainScreen,
  matchesKey,
  type Terminal,
  type TUI,
} from "@earendil-works/pi-tui";

import type { StreamEvent } from "../../../../src/protocol/events.js";
import type {
  ApprovalOperation,
  ApprovalPrompter,
} from "../approvals/approval-policy.js";
import type { ApplicationEvent } from "./events.js";

export type PiTuiEvent = ApplicationEvent;

export interface PiTuiAdapterOptions {
  terminal?: Terminal;
  signal?: AbortSignal;
  onAbort?: () => void;
  approvalPrompter?: ApprovalPrompter;
}

export interface PiTuiHandle extends ApprovalPrompter {
  consume(event: StreamEvent | PiTuiEvent): void;
  prompt(): Promise<string | null>;
  close(): void;
}

export class PiTuiAdapter {
  public static async mount(options: PiTuiAdapterOptions = {}): Promise<PiTuiHandle> {
    const terminal = options.terminal ?? new ProcessTerminal();
    const tui = new TuiMainScreen(terminal);
    const transcript = new Container();
    const input = new Input();
    tui.addChild(transcript);
    tui.addChild(input);
    tui.setFocus(input);
    const adapter = new MountedPiTui(tui, transcript, input, options);
    adapter.start();
    return adapter;
  }
}

class MountedPiTui implements PiTuiHandle {
  private readonly removeInputListener: () => void;
  private readonly abortListener?: () => void;
  private assistantText?: Text;
  private assistantValue = "";
  private pendingPrompt?: (value: string | null) => void;
  private closed = false;

  public constructor(
    private readonly tui: TUI,
    private readonly transcript: Container,
    private readonly input: Input,
    private readonly options: PiTuiAdapterOptions,
  ) {
    this.input.onSubmit = (value) => this.resolvePrompt(value);
    this.removeInputListener = this.tui.addInputListener((data) => {
      if (!matchesKey(data, Key.ctrl("c"))) return undefined;
      this.options.onAbort?.();
      this.close();
      return { consume: true };
    });
    if (this.options.signal) {
      const abortListener = (): void => this.close();
      this.abortListener = abortListener;
      if (this.options.signal.aborted) abortListener();
      else this.options.signal.addEventListener("abort", abortListener, { once: true });
    }
  }

  public start(): void {
    if (!this.closed) this.tui.start();
  }

  public consume(event: StreamEvent | PiTuiEvent): void {
    if (this.closed) return;
    switch (event.type) {
      case "text-delta":
        this.assistantValue += event.text;
        this.assistantText ??= this.addText("");
        this.assistantText.setText(this.assistantValue);
        break;
      case "status":
        this.addText(`[status] ${event.status}`);
        break;
      case "tool-call":
        this.addText(`[tool-call] ${event.name} ${event.arguments}`);
        break;
      case "tool-result":
        this.addText(
          `[${event.isError ? "tool-error" : "tool-result"}] ${event.result}`,
        );
        break;
      case "usage":
        this.addText(`[usage] input=${event.inputTokens} output=${event.outputTokens}`);
        break;
      case "retry":
        this.addText(
          `[retry] attempt=${event.attempt}/${event.maxAttempts} delay=${event.delayMs}ms kind=${event.errorKind} ${event.message}`,
        );
        break;
      case "error":
        this.addText(`[error] ${event.message}${event.retryable ? " (可重试)" : ""}`);
        break;
      case "done":
        this.addText(`[done] ${event.reason}`);
        break;
      case "approval-request":
        this.addText(`[approval] ${event.operation}`);
        break;
      case "approval-result":
        this.addText(
          `[approval] ${event.operation} -> ${event.approved ? "approved" : "denied"}`,
        );
        break;
      case "tool-progress":
        this.addText(`[tool] ${event.message}`);
        break;
      case "diff-summary":
        this.addText(`[diff] ${event.summary}`);
        break;
      case "final-result":
        this.addText(`[final] ${event.summary}`);
        break;
    }
    this.tui.requestRender();
  }

  public prompt(): Promise<string | null> {
    if (this.closed || this.options.signal?.aborted) return Promise.resolve(null);
    this.pendingPrompt?.(null);
    return new Promise((resolve) => {
      this.pendingPrompt = resolve;
    });
  }

  public async confirm(operation: ApprovalOperation): Promise<boolean> {
    if (this.closed || this.options.signal?.aborted) return false;
    if (this.options.approvalPrompter) {
      return this.options.approvalPrompter.confirm(operation);
    }
    const description =
      operation.description ?? operation.command ?? operation.path ?? operation.kind;
    this.addText(`[approval] ${description}`);
    this.tui.requestRender();
    const answer = await this.prompt();
    return answer !== null && /^(?:y|yes)$/iu.test(answer.trim());
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.pendingPrompt?.(null);
    this.pendingPrompt = undefined;
    this.removeInputListener();
    if (this.options.signal && this.abortListener) {
      this.options.signal.removeEventListener("abort", this.abortListener);
    }
    this.tui.renderNow();
    this.tui.stop();
  }

  private addText(value: string): Text {
    const text = new Text(value);
    this.transcript.addChild(text);
    return text;
  }

  private resolvePrompt(value: string): void {
    const resolve = this.pendingPrompt;
    this.pendingPrompt = undefined;
    resolve?.(value);
  }
}
