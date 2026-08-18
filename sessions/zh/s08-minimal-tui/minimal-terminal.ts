import { createInterface } from "node:readline";

import type { StreamEvent } from "../../../src/protocol/events.js";

export interface OutputWriter {
  write(chunk: string): unknown;
}

export interface MinimalTerminalOptions {
  input?: NodeJS.ReadableStream;
  output?: OutputWriter;
}

type PendingReader = (line: string | null) => void;
type ActiveLine = "text" | "refreshable" | null;

const clearCurrentLine = "\r\x1b[2K";

export class MinimalTerminal {
  private readonly output: OutputWriter;
  private readonly readline;
  private readonly pendingLines: string[] = [];
  private readonly pendingReaders: PendingReader[] = [];
  private activeLine: ActiveLine = null;
  private inputEnded = false;
  private closed = false;
  private stopped = false;

  public constructor(options: MinimalTerminalOptions = {}) {
    this.output = options.output ?? process.stdout;
    this.readline = createInterface({
      input: options.input ?? process.stdin,
      crlfDelay: Infinity,
    });
    this.readline.on("line", (line: string) => {
      const resolve = this.pendingReaders.shift();
      if (resolve) {
        resolve(line);
      } else {
        this.pendingLines.push(line);
      }
    });
    this.readline.on("close", () => this.finishReading());
  }

  public render(event: StreamEvent): void {
    if (this.stopped) {
      return;
    }

    switch (event.type) {
      case "text-delta": {
        if (event.text.length === 0) {
          return;
        }
        const prefix = this.activeLine === "refreshable" ? "\n" : "";
        this.output.write(`${prefix}${event.text}`);
        this.activeLine = this.hasActiveLine(event.text) ? "text" : null;
        return;
      }
      case "status":
        this.renderRefreshableLine("status", event.status);
        return;
      case "tool-call":
        this.renderRefreshableLine("tool", event.name);
        return;
      case "tool-result":
        this.renderRefreshableLine(
          event.isError ? "tool-error" : "tool-result",
          event.result,
        );
        return;
      case "error":
        this.renderCompletedLine("error", event.message);
        this.stopped = true;
        return;
      case "done":
        if (this.activeLine !== null) {
          this.output.write("\n");
        }
        this.activeLine = null;
        this.stopped = true;
        return;
      case "usage":
        return;
    }
  }

  public readLine(): Promise<string | null> {
    const line = this.pendingLines.shift();
    if (line !== undefined) {
      return Promise.resolve(line);
    }
    if (this.closed || this.inputEnded) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => this.pendingReaders.push(resolve));
  }

  public close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.readline.close();
    this.finishReading();
  }

  private renderRefreshableLine(label: string, value: string): void {
    const prefix =
      this.activeLine === "text"
        ? "\n"
        : this.activeLine === "refreshable"
          ? clearCurrentLine
          : "";
    this.output.write(`${prefix}[${label}] ${value}`);
    this.activeLine = "refreshable";
  }

  private renderCompletedLine(label: string, value: string): void {
    const prefix =
      this.activeLine === "text"
        ? "\n"
        : this.activeLine === "refreshable"
          ? clearCurrentLine
          : "";
    this.output.write(`${prefix}[${label}] ${value}\n`);
    this.activeLine = null;
  }

  private hasActiveLine(text: string): boolean {
    const lastNewline = text.lastIndexOf("\n");
    return lastNewline === -1
      ? this.activeLine === "text" || text.length > 0
      : text.length > lastNewline + 1;
  }

  private finishReading(): void {
    this.inputEnded = true;
    while (this.pendingReaders.length > 0) {
      this.pendingReaders.shift()?.(null);
    }
  }
}
