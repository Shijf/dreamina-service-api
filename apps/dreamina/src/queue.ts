export class GenerationQueue {
  private userChains = new Map<string, Promise<void>>();
  private active = 0;
  private waiters: Array<() => void> = [];
  private queued = new Map<string, number>();

  constructor(private readonly concurrency: number) {}

  position(userId: string): number {
    return this.queued.get(userId) || 0;
  }

  enqueue<T>(userId: string, task: () => Promise<T>): Promise<T> {
    this.queued.set(userId, (this.queued.get(userId) || 0) + 1);
    const previous = this.userChains.get(userId) || Promise.resolve();
    const run = previous.then(() => this.withSlot(task));
    this.userChains.set(
      userId,
      run.then(
        () => undefined,
        () => undefined
      )
    );
    return run.finally(() => {
      const left = (this.queued.get(userId) || 1) - 1;
      if (left <= 0) this.queued.delete(userId);
      else this.queued.set(userId, left);
    });
  }

  private async withSlot<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      this.waiters.shift()?.();
    }
  }
}
