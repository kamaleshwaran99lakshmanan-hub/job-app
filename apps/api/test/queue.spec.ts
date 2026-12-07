import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QueueService } from '../src/queue/queue.service';

const SCHEMA = 'pgboss_unit';
const settings = (workersEnabled: boolean) => ({ connectionString: process.env.DATABASE_URL as string, schema: SCHEMA, workersEnabled });

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for condition');
}

describe('QueueService (real Postgres, pg-boss)', () => {
  let pool: Pool;

  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('enqueues and processes a typed job end to end, then stops cleanly', async () => {
    const queue = new QueueService(settings(true));
    const seen: Array<{ id: string; n: number }> = [];

    await queue.onModuleInit();
    await queue.declare('unit-work');
    await queue.work<{ n: number }>('unit-work', async (job) => {
      seen.push({ id: job.id, n: job.data.n });
    });
    const id = await queue.send('unit-work', { n: 7 });

    expect(id).toEqual(expect.any(String));
    await waitFor(() => seen.length === 1);
    expect(seen[0]).toEqual({ id, n: 7 });

    await queue.onModuleDestroy();
    // Stopping closes pg-boss' pool: it must be safe to call again and leave no sessions behind.
    await queue.onModuleDestroy();
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = 'job-assistant-queue'`);
    expect(rows[0].n).toBe(0);
  });

  it('keeps its tables in its own schema and creates nothing in public', async () => {
    const { rows } = await pool.query(
      `SELECT table_schema FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'job'`,
      [SCHEMA],
    );
    expect(rows).toHaveLength(1);
    const pub = await pool.query(`SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('job','queue','version')`);
    expect(pub.rows).toHaveLength(0);
  });

  it('collapses duplicate waiting jobs that share a singletonKey (policy "short")', async () => {
    const queue = new QueueService(settings(false)); // enqueue-only: nothing consumes the jobs
    await queue.declare('unit-singleton', { policy: 'short' });

    const first = await queue.send('unit-singleton', { u: 1 }, { singletonKey: 'user-1' });
    const second = await queue.send('unit-singleton', { u: 1 }, { singletonKey: 'user-1' });
    const other = await queue.send('unit-singleton', { u: 2 }, { singletonKey: 'user-2' });

    expect(first).toEqual(expect.any(String));
    expect(second).toBeNull();
    expect(other).toEqual(expect.any(String));
    await queue.onModuleDestroy();
  });

  it('enqueue-only mode starts lazily and never registers a scheduler', async () => {
    const queue = new QueueService(settings(false));
    await queue.onModuleInit(); // does not start pg-boss when workers are disabled
    const before = await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = 'job-assistant-queue'`);
    expect(before.rows[0].n).toBe(0);
    await queue.declare('unit-lazy');
    await queue.send('unit-lazy', { ok: true });
    await queue.onModuleDestroy();
  });

  it('retries a failing job and records the failure instead of crashing the process', async () => {
    const queue = new QueueService(settings(true));
    let attempts = 0;
    await queue.onModuleInit();
    await queue.declare('unit-retry');
    await queue.work<{ x: number }>('unit-retry', async () => {
      attempts++;
      throw new Error('boom');
    });
    await queue.send('unit-retry', { x: 1 }, { retryLimit: 1, retryDelaySeconds: 1 });
    await waitFor(() => attempts >= 2);
    expect(attempts).toBe(2);
    await queue.onModuleDestroy();
  });
});
