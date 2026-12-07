import { describe, expect, it } from 'vitest';
import { createSerialQueue } from '../../src/shared/serial-queue';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('createSerialQueue', () => {
  it('runs tasks strictly one after another, in call order', async () => {
    const run = createSerialQueue();
    const log: string[] = [];
    const task = (name: string, ms: number) => async () => {
      log.push(`start ${name}`);
      await sleep(ms);
      log.push(`end ${name}`);
      return name;
    };
    const results = await Promise.all([run(task('a', 30)), run(task('b', 5)), run(task('c', 1))]);
    expect(results).toEqual(['a', 'b', 'c']);
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  });

  it('never overlaps two tasks, even when they are queued at the same instant', async () => {
    const run = createSerialQueue();
    let active = 0;
    let maxActive = 0;
    const task = async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await sleep(2);
      active--;
    };
    await Promise.all(Array.from({ length: 10 }, () => run(task)));
    expect(maxActive).toBe(1);
  });

  it('an error in one task does not block the queue and is delivered to its caller', async () => {
    const run = createSerialQueue();
    const failing = run(async () => {
      throw new Error('boom');
    });
    const next = run(async () => 'ok');
    await expect(failing).rejects.toThrow('boom');
    expect(await next).toBe('ok');
  });

  it('returns the task result and works again after the queue has drained', async () => {
    const run = createSerialQueue();
    expect(await run(async () => 1)).toBe(1);
    await sleep(5);
    expect(await run(async () => 2)).toBe(2);
  });
});
