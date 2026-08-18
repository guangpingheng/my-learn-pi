import { ProtocolError } from "./provider.js";

export interface SseRecord {
  data: unknown;
}

export class SseProtocolError extends ProtocolError {
  public constructor(message: string, cause?: unknown) {
    super(message, cause);
    this.name = "SseProtocolError";
  }
}

function parseRecord(lines: string[]): SseRecord | "done" | undefined {
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith(":")) {
      continue;
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).startsWith(" ") ? line.slice(6) : line.slice(5));
    }
  }

  if (dataLines.length === 0) {
    return undefined;
  }

  const data = dataLines.join("\n");
  if (data === "[DONE]") {
    return "done";
  }

  try {
    return { data: JSON.parse(data) as unknown };
  } catch (error) {
    throw new SseProtocolError("Invalid JSON in SSE data record", error);
  }
}

export async function* parseSseLines(
  input: AsyncIterable<Uint8Array | string>,
): AsyncIterable<SseRecord> {
  const decoder = new TextDecoder();
  let buffer = "";
  let recordLines: string[] = [];

  for await (const chunk of input) {
    buffer +=
      typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });

    while (true) {
      const newline = buffer.search(/[\r\n]/);
      if (newline === -1) {
        break;
      }

      const line = buffer.slice(0, newline);
      if (buffer[newline] === "\r" && newline + 1 === buffer.length) {
        break;
      }
      const lineBreakLength =
        buffer[newline] === "\r" && buffer[newline + 1] === "\n" ? 2 : 1;
      buffer = buffer.slice(newline + lineBreakLength);

      if (line === "") {
        const record = parseRecord(recordLines);
        recordLines = [];
        if (record === "done") {
          return;
        }
        if (record) {
          yield record;
        }
        continue;
      }

      recordLines.push(line);
    }
  }

  buffer += decoder.decode();
  if (buffer.endsWith("\r")) {
    buffer += "\n";
  }

  while (true) {
    const newline = buffer.search(/[\r\n]/);
    if (newline === -1) {
      break;
    }

    const line = buffer.slice(0, newline);
    const lineBreakLength =
      buffer[newline] === "\r" && buffer[newline + 1] === "\n" ? 2 : 1;
    buffer = buffer.slice(newline + lineBreakLength);

    if (line === "") {
      const finalRecord = parseRecord(recordLines);
      recordLines = [];
      if (finalRecord === "done") {
        return;
      }
      if (finalRecord) {
        yield finalRecord;
      }
      continue;
    }

    recordLines.push(line);
  }

  if (buffer.length > 0) {
    recordLines.push(buffer);
  }
  const record = parseRecord(recordLines);
  if (record && record !== "done") {
    yield record;
  }
}
