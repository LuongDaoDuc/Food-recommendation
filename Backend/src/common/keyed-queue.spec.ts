import { KeyedQueue } from './keyed-queue';

describe('KeyedQueue', () => {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 2));

  it('runs tasks of one key one at a time, in order, and forgets the key afterwards', async () => {
    const queue = new KeyedQueue();
    const log: string[] = [];
    const task = (name: string) => async () => {
      log.push(`${name} start`);
      await pause();
      log.push(`${name} end`);
      return name;
    };
    const results = await Promise.all(['a', 'b', 'c'].map((name) => queue.run('plan', task(name))));
    expect(results).toEqual(['a', 'b', 'c']);
    expect(log).toEqual(['a start', 'a end', 'b start', 'b end', 'c start', 'c end']);
    expect(queue.size).toBe(0);
  });

  it('does not hold up another key', async () => {
    const queue = new KeyedQueue();
    let release!: () => void;
    const first = queue.run('one', () => new Promise<void>((resolve) => { release = resolve; }));
    await expect(queue.run('two', async () => 'done')).resolves.toBe('done');
    expect(queue.size).toBe(1);
    release();
    await first;
    expect(queue.size).toBe(0);
  });

  it('passes a failure to its caller and still runs the next task', async () => {
    const queue = new KeyedQueue();
    const failed = queue.run('plan', async () => { throw new Error('no dish'); });
    const next = queue.run('plan', async () => 'done');
    await expect(failed).rejects.toThrow('no dish');
    await expect(next).resolves.toBe('done');
    expect(queue.size).toBe(0);
  });
});
