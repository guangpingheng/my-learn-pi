export type LaneTask<T> = () => Promise<T> | T;

export class SerialLane {
  private tail: Promise<void> = Promise.resolve();

  public constructor(public readonly name: string) {}

  public run<T>(task: LaneTask<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
