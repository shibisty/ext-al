/**
 * Sequential queue of async tasks: the next one starts only after
 * the previous one has finished (successfully or not). Needed wherever two calls could
 * interleave across an await: e.g. two simultaneous start() calls would leave an extra
 * AudioContext and a doubled stream of frames.
 */
export type SerialQueue = <T>(task: () => Promise<T>) => Promise<T>;

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task);
    // One task's failure must not block the queue.
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
