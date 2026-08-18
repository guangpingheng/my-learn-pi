import type { ModelStreamEvent } from "../protocol/events.js";
import type { ModelProvider, ModelRequest } from "../llm/provider.js";

export class FakeProvider implements ModelProvider {
  public constructor(private readonly sequence: ModelStreamEvent[]) {}

  public async *stream(
    _request: ModelRequest,
    signal?: AbortSignal,
  ): AsyncIterable<ModelStreamEvent> {
    for (const event of this.sequence) {
      if (signal?.aborted) {
        return;
      }

      await Promise.resolve();

      if (signal?.aborted) {
        return;
      }

      yield event;
    }
  }
}
