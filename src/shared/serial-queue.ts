/**
 * Последовательная очередь асинхронных задач: следующая стартует только после
 * завершения предыдущей (успешного или нет). Нужна там, где два вызова могут
 * пересечься на await: например, два одновременных start() оставили бы лишний
 * AudioContext и удвоенный поток кадров.
 */
export type SerialQueue = <T>(task: () => Promise<T>) => Promise<T>;

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task);
    // Ошибка одной задачи не должна блокировать очередь.
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
