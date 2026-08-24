export type ExecutionKind = "read" | "write";

export interface ExecutionLaneOptions {
  readConcurrency?: number;
}

interface QueueItem<T> {
  task: () => T | Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

/** Coordinates concurrent reads with an exclusive, ordered write lane. */
export class ExecutionLane {
  private readonly readConcurrency: number;
  private readonly reads: QueueItem<unknown>[] = [];
  private readonly writes: QueueItem<unknown>[] = [];
  private activeReads = 0;
  private activeWrite = false;

  public constructor(options: ExecutionLaneOptions = {}) {
    const concurrency = options.readConcurrency ?? 4;
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new RangeError("readConcurrency must be a positive integer");
    }
    this.readConcurrency = concurrency;
  }

  public run<T>(kind: ExecutionKind, task: () => T | Promise<T>): Promise<T> {
    if (kind !== "read" && kind !== "write") {
      return Promise.reject(new Error(`Unknown execution lane: ${String(kind)}`));
    }

    return new Promise<T>((resolve, reject) => {
      const item: QueueItem<T> = { task, resolve, reject };
      if (kind === "read") this.reads.push(item as QueueItem<unknown>);
      else this.writes.push(item as QueueItem<unknown>);
      this.drain();
    });
  }

  private drain(): void {
    if (this.activeWrite) return;

    if (this.writes.length > 0) {
      if (this.activeReads > 0) return;
      const item = this.writes.shift();
      if (item) this.startWrite(item);
      return;
    }

    while (this.activeReads < this.readConcurrency) {
      const item = this.reads.shift();
      if (!item) break;
      this.startRead(item);
    }
  }

  private startRead(item: QueueItem<unknown>): void {
    this.activeReads += 1;
    Promise.resolve()
      .then(item.task)
      .then(item.resolve, item.reject)
      .finally(() => {
        this.activeReads -= 1;
        this.drain();
      });
  }

  private startWrite(item: QueueItem<unknown>): void {
    this.activeWrite = true;
    Promise.resolve()
      .then(item.task)
      .then(item.resolve, item.reject)
      .finally(() => {
        this.activeWrite = false;
        this.drain();
      });
  }
}
