import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  FakeGmailClient,
  FakeLlmClient,
  JOB_EMAIL,
  asUser,
  cleanupSince,
  connectGmail,
  createTestApp,
  createUser,
  oldRdapResponse,
  type TestUser,
} from './helpers';

const startedAt = new Date(Date.now() - 2000);

async function waitFor(check: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for the email-sync worker');
}

/** Whole path on real Postgres: HTTP trigger -> pg-boss -> email-sync worker -> scored rows. Only Google and the LLM are fakes. */
describe('email-sync worker (pg-boss, workers enabled)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let pool: Pool;
  let user: TestUser;
  const gmail = new FakeGmailClient();

  beforeAll(async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => oldRdapResponse());
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    app = await createTestApp(new FakeLlmClient(), undefined, { gmail, queueSettings: { workersEnabled: true } });
    prisma = app.get(PrismaService);
    user = await createUser(app, 'worker');
    await connectGmail(app, user);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await cleanupSince(prisma, startedAt);
    await app.close();
    await pool.query(`DELETE FROM ${process.env.QUEUE_SCHEMA}.job WHERE data->>'userId' = $1`, [user.id]).catch(() => undefined);
    await pool.end();
  });

  it('processes a triggered sync through the real queue and writes the audit row', async () => {
    gmail.profile = { emailAddress: 'me@gmail.test', historyId: '4242' };
    gmail.recent = [gmail.add('w1', JOB_EMAIL('worker-1'))];

    await asUser(app, user).post('/emails/sync').expect(202);

    await waitFor(async () => (await prisma.auditLog.count({ where: { userId: user.id, action: 'GMAIL_SYNC_COMPLETED' } })) > 0);
    const rows = await prisma.email.findMany({ where: { userId: user.id } });
    expect(rows.map((r) => [r.source, r.gmailMessageId])).toEqual([['GMAIL', 'w1']]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).gmailHistoryId).toBe('4242');
  });

  it('registers the 15-minute sweep schedule in the pgboss schema', async () => {
    const { rows } = await pool.query(`SELECT cron FROM ${process.env.QUEUE_SCHEMA}.schedule WHERE name = 'email-sync-sweep'`);
    expect(rows).toEqual([{ cron: '*/15 * * * *' }]);
  });

  it('the sweep fans out to the worker for eligible users only', async () => {
    const eligible = await createUser(app, 'sweep-ok');
    await connectGmail(app, eligible);
    const ineligible = await createUser(app, 'sweep-no');
    await connectGmail(app, ineligible, { consent: false });
    gmail.recent = [gmail.add('s1', JOB_EMAIL('sweep-1'))];

    const { EmailSyncService } = await import('../src/gmail/email-sync.service');
    await app.get(EmailSyncService).sweep();

    await waitFor(async () => (await prisma.auditLog.count({ where: { userId: eligible.id, action: 'GMAIL_SYNC_COMPLETED' } })) > 0);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await prisma.auditLog.count({ where: { userId: ineligible.id } })).toBe(0);
  });
});
