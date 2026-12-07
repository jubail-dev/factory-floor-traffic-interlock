/**
 * Single-process per-junction serializer.
 * Guarantees that all API state mutations, timer callbacks, and controller ACKs
 * for the same junctionId execute strictly one at a time in FIFO order,
 * while different junctions proceed independently.
 */
export class JunctionQueue {
  constructor() {
    this.tails = new Map();
  }

  enqueue(junctionId, taskFn) {
    const prev = this.tails.get(junctionId) || Promise.resolve();
    const run = prev.then(() => taskFn());

    // Keep queue alive even if a single task rejects (e.g. validation error)
    const settled = run.catch(() => {});
    this.tails.set(junctionId, settled);

    settled.finally(() => {
      if (this.tails.get(junctionId) === settled) {
        this.tails.delete(junctionId);
      }
    });

    return run;
  }

  hasActiveQueue(junctionId) {
    return this.tails.has(junctionId);
  }
}
