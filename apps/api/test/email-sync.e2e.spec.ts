import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmailSyncService } from '../src/gmail/email-sync.service';
import { GmailApiError, GmailMessageTooLargeError } from '../src/gmail/gmail-api.client';
import {
  FakeGmailClient,
  FakeLlmClient,
  FakeQueueService,
  GmailHistoryExpiredError,
  GmailTokenRevokedError,
  JOB_EMAIL,
  PROMO_EMAIL,
  cleanupSince,
  connectGmail,
  createTestApp,
  createUser,
  oldRdapResponse,
  rawEmail,
  type TestUser,
} from './helpers';

const startedAt = new Date(Date.now() - 2000);

describe('Gmail delta sync (EmailSyncService)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let sync: EmailSyncService;
  let gmail: FakeGmailClient;
  let llm: FakeLlmClient;
  let queue: FakeQueueService;
  let user: TestUser;
  let refreshToken: string;

  beforeAll(async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => oldRdapResponse());
    gmail = new FakeGmailClient();
    llm = new FakeLlmClient();
    queue = new FakeQueueService();
    app = await createTestApp(llm, undefined, { gmail, queue: queue as never });
    prisma = app.get(PrismaService);
    sync = app.get(EmailSyncService);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await cleanupSince(prisma, startedAt);
    await app.close();
  });

  beforeEach(async () => {
    gmail = Object.assign(gmail, new FakeGmailClient());
    gmail.messages = new Map();
    gmail.failingMessages = new Map();
    llm.calls.length = 0;
    user = await createUser(app, 'sync');
    refreshToken = await connectGmail(app, user);
  });

  afterEach(async () => {
    await prisma.user.deleteMany({ where: { id: user.id } });
  });

  const emailsOf = () => prisma.email.findMany({ where: { userId: user.id }, include: { riskReport: true } });
  const historyOf = async () => (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).gmailHistoryId;
  const auditOf = (action: string) => prisma.auditLog.findMany({ where: { userId: user.id, action } });

  describe('first sync (no historyId)', () => {
    it('lists the last 7 days (max 50), scores job mail as GMAIL, and checkpoints the profile historyId', async () => {
      gmail.profile = { emailAddress: 'me@gmail.test', historyId: '5000' };
      gmail.recent = [gmail.add('g1', JOB_EMAIL('one')), gmail.add('g2', JOB_EMAIL('two'))];

      const out = await sync.syncUserInbox(user.id);

      expect(out).toMatchObject({ status: 'completed', mode: 'initial', listed: 2, scored: 2, filteredOut: 0, failed: 0, checkpointed: true });
      expect(gmail.refreshCalls).toEqual([refreshToken]); // the decrypted token, passed only to the client
      expect(gmail.recentCalls).toEqual([{ query: 'newer_than:7d', maxResults: 50 }]);
      expect(gmail.historyCalls).toEqual([]);

      const rows = await emailsOf();
      expect(rows.map((r) => r.gmailMessageId).sort()).toEqual(['g1', 'g2']);
      expect(rows.every((r) => r.source === 'GMAIL' && r.riskReport !== null)).toBe(true);
      expect(await historyOf()).toBe('5000');
    });

    it('stores GMAIL-sourced reports that trust mx.google.com Authentication-Results', async () => {
      gmail.recent = [gmail.add('ok', JOB_EMAIL('auth'))];
      await sync.syncUserInbox(user.id);
      const [row] = await emailsOf();
      const signals = row?.riskReport?.signals as Array<{ code: string; triggered: boolean }>;
      expect(signals.find((s) => s.code === 'AUTH_UNVERIFIED')?.triggered).toBe(false);
      expect(signals.find((s) => s.code === 'AUTH_FAIL')?.triggered).toBe(false);
    });

    it('does not trust a forged non-Google Authentication-Results header', async () => {
      const forged = rawEmail({
        from: 'Priya <priya@acme-robotics.example>',
        subject: 'Interview invitation for Backend Engineer',
        body: 'We are a recruiter at Acme and want to interview you.',
        authResults: 'evil.example; spf=pass; dkim=pass; dmarc=pass',
      });
      gmail.recent = [gmail.add('forged', forged)];
      await sync.syncUserInbox(user.id);
      const [row] = await emailsOf();
      const signals = row?.riskReport?.signals as Array<{ code: string; triggered: boolean }>;
      expect(signals.find((s) => s.code === 'AUTH_UNVERIFIED')?.triggered).toBe(true);
    });

    it('writes a GMAIL_SYNC_COMPLETED audit row with counts only', async () => {
      gmail.recent = [gmail.add('a1', JOB_EMAIL('audit')), gmail.add('a2', PROMO_EMAIL('audit'))];
      await sync.syncUserInbox(user.id);
      const [audit] = await auditOf('GMAIL_SYNC_COMPLETED');
      expect(audit?.metadata).toMatchObject({ mode: 'initial', listed: 2, scored: 1, filteredOut: 1, failed: 0, dropReasons: { promo: 1 } });
      const text = JSON.stringify(audit);
      expect(text).not.toContain('Interview invitation');
      expect(text).not.toContain('shopmart');
      expect(text).not.toContain(refreshToken);
    });
  });

  describe('pre-filter runs before any LLM call or DB write', () => {
    it('drops promos, newsletters, OTPs, bank alerts, receipts and social mail with 0 LLM calls and 0 rows', async () => {
      gmail.recent = [
        gmail.add('promo', PROMO_EMAIL()),
        gmail.add('news', rawEmail({ from: 'news@medium.example', subject: 'Your weekly digest', body: 'Stories for you', extraHeaders: { 'List-Unsubscribe': '<mailto:u@m.example>' } })),
        gmail.add('otp', rawEmail({ from: 'no-reply@auth.example', subject: 'Your OTP is 482913', body: 'Do not share' })),
        gmail.add('bank', rawEmail({ from: 'alerts@bank.example', subject: 'Transaction alert', body: 'Rs 900 debited from your account XX12 via UPI' })),
        gmail.add('receipt', rawEmail({ from: 'orders@shop.example', subject: 'Order confirmation #8123', body: 'Thanks for your purchase' })),
        gmail.add('social', rawEmail({ from: 'notification@facebookmail.com', subject: 'Someone liked your post', body: 'Open Facebook' })),
      ];

      const out = await sync.syncUserInbox(user.id);

      expect(out).toMatchObject({ status: 'completed', listed: 6, filteredOut: 6, scored: 0, failed: 0 });
      expect(llm.calls).toHaveLength(0);
      expect(await emailsOf()).toHaveLength(0);
      expect(await prisma.auditLog.count({ where: { userId: user.id, action: 'EMAIL_CHECKED' } })).toBe(0);
      expect(await historyOf()).not.toBeNull(); // a clean sync still checkpoints
    });

    it('passes target-company mail using the user\'s target company domains', async () => {
      const company = await prisma.company.create({ data: { name: 'Globex', officialDomain: `globex-${randomUUID().slice(0, 6)}.example` } });
      await prisma.userTargetCompany.create({ data: { userId: user.id, companyId: company.id } });
      gmail.recent = [
        gmail.add('t1', rawEmail({ from: `talent@${company.officialDomain}`, subject: 'Open roles at Globex', body: 'Have a look at our openings.' })),
        gmail.add('t2', rawEmail({ from: 'talent@stranger.example', subject: 'Open roles at Stranger', body: 'Have a look.' })),
      ];
      const out = await sync.syncUserInbox(user.id);
      await prisma.company.delete({ where: { id: company.id } });
      expect(out).toMatchObject({ scored: 1, filteredOut: 1 });
      expect((await emailsOf()).map((r) => r.gmailMessageId)).toEqual(['t1']);
    });
  });

  describe('incremental sync (stored historyId)', () => {
    beforeEach(async () => {
      await prisma.user.update({ where: { id: user.id }, data: { gmailHistoryId: '1000' } });
    });

    it('uses listHistory from the checkpoint and advances it', async () => {
      gmail.history = { messageIds: [gmail.add('h1', JOB_EMAIL('inc'))], historyId: '1200' };
      const out = await sync.syncUserInbox(user.id);
      expect(out).toMatchObject({ status: 'completed', mode: 'incremental', listed: 1, scored: 1, checkpointed: true });
      expect(gmail.historyCalls).toEqual(['1000']);
      expect(gmail.recentCalls).toEqual([]);
      expect(gmail.profileCalls).toBe(0);
      expect(await historyOf()).toBe('1200');
    });

    it('skips already-stored messages BEFORE fetching them (early dedupe)', async () => {
      gmail.history = { messageIds: [gmail.add('d1', JOB_EMAIL('d1')), gmail.add('d2', JOB_EMAIL('d2'))], historyId: '1100' };
      await sync.syncUserInbox(user.id);
      gmail.rawCalls.length = 0;
      llm.calls.length = 0;

      gmail.history = { messageIds: ['d1', 'd2', gmail.add('d3', JOB_EMAIL('d3'))], historyId: '1300' };
      const out = await sync.syncUserInbox(user.id);

      expect(out).toMatchObject({ listed: 3, alreadyKnown: 2, scored: 1 });
      expect(gmail.rawCalls).toEqual(['d3']);
      expect(await emailsOf()).toHaveLength(3);
    });

    it('does not move the checkpoint when nothing changed and writes no new rows', async () => {
      gmail.history = { messageIds: [], historyId: '1000' };
      const out = await sync.syncUserInbox(user.id);
      expect(out).toMatchObject({ status: 'completed', mode: 'incremental', listed: 0, checkpointed: false });
      expect(await historyOf()).toBe('1000');
    });
  });

  describe('expired historyId (404)', () => {
    it('falls back to the 7-day scan and re-bases the checkpoint on the profile', async () => {
      await prisma.user.update({ where: { id: user.id }, data: { gmailHistoryId: '10' } });
      gmail.history = new GmailHistoryExpiredError();
      gmail.profile = { emailAddress: 'me@gmail.test', historyId: '9000' };
      gmail.recent = [gmail.add('f1', JOB_EMAIL('fallback'))];

      const out = await sync.syncUserInbox(user.id);

      expect(out).toMatchObject({ status: 'completed', mode: 'fallback', scored: 1, checkpointed: true });
      expect(gmail.historyCalls).toEqual(['10']);
      expect(gmail.recentCalls).toEqual([{ query: 'newer_than:7d', maxResults: 50 }]);
      expect(await historyOf()).toBe('9000');
    });
  });

  describe('revoked token', () => {
    it('logs GMAIL_TOKEN_REVOKED, exits cleanly, touches nothing else and does not throw', async () => {
      await prisma.user.update({ where: { id: user.id }, data: { gmailHistoryId: '77' } });
      gmail.refreshError = new GmailTokenRevokedError();

      await expect(sync.syncUserInbox(user.id)).resolves.toEqual({ status: 'token-revoked' });

      expect(await auditOf('GMAIL_TOKEN_REVOKED')).toHaveLength(1);
      expect(await auditOf('GMAIL_SYNC_COMPLETED')).toHaveLength(0);
      expect(gmail.historyCalls).toEqual([]);
      expect(gmail.recentCalls).toEqual([]);
      expect(await historyOf()).toBe('77');
      expect(await emailsOf()).toHaveLength(0);
      const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(row.tokenCiphertext).not.toBeNull(); // a possibly transient 401 must not wipe the grant
    });

    it('records the audit row once per day, not on every 15-minute sweep', async () => {
      gmail.refreshError = new GmailTokenRevokedError();
      await sync.syncUserInbox(user.id);
      await sync.syncUserInbox(user.id);
      expect(await auditOf('GMAIL_TOKEN_REVOKED')).toHaveLength(1);
    });

    it('treats a 401 while fetching a message as a revoked token too', async () => {
      gmail.recent = [gmail.add('r1', JOB_EMAIL('r'))];
      gmail.failingMessages.set('r1', new GmailTokenRevokedError());
      await expect(sync.syncUserInbox(user.id)).resolves.toEqual({ status: 'token-revoked' });
      expect(await auditOf('GMAIL_TOKEN_REVOKED')).toHaveLength(1);
    });
  });

  describe('eligibility', () => {
    it('skips a user without consent: no Google call at all', async () => {
      const noConsent = await createUser(app, 'noconsent');
      await connectGmail(app, noConsent, { consent: false });
      await expect(sync.syncUserInbox(noConsent.id)).resolves.toEqual({ status: 'skipped', reason: 'consent-missing' });
      expect(gmail.refreshCalls).toEqual([]);
    });

    it('skips a user with consent but no connected Gmail', async () => {
      const plain = await createUser(app, 'plain');
      await prisma.user.update({ where: { id: plain.id }, data: { consentAcceptedAt: new Date(), consentVersion: 'v1.0' } });
      await expect(sync.syncUserInbox(plain.id)).resolves.toEqual({ status: 'skipped', reason: 'gmail-not-connected' });
      expect(gmail.refreshCalls).toEqual([]);
    });

    it('skips an unknown user', async () => {
      await expect(sync.syncUserInbox('does-not-exist')).resolves.toEqual({ status: 'skipped', reason: 'user-not-found' });
    });
  });

  describe('failures', () => {
    it('holds the checkpoint when a message fails transiently, then recovers on the next run', async () => {
      await prisma.user.update({ where: { id: user.id }, data: { gmailHistoryId: '100' } });
      gmail.history = { messageIds: [gmail.add('ok', JOB_EMAIL('ok')), gmail.add('flaky', JOB_EMAIL('flaky'))], historyId: '200' };
      gmail.failingMessages.set('flaky', new GmailApiError('Gmail messages.get failed (HTTP 503)', 503));

      const first = await sync.syncUserInbox(user.id);
      expect(first).toMatchObject({ scored: 1, failed: 1, checkpointed: false });
      expect(await historyOf()).toBe('100');

      gmail.failingMessages.clear();
      gmail.rawCalls.length = 0;
      const second = await sync.syncUserInbox(user.id);
      expect(second).toMatchObject({ scored: 1, alreadyKnown: 1, failed: 0, checkpointed: true });
      expect(gmail.rawCalls).toEqual(['flaky']);
      expect(await historyOf()).toBe('200');
      expect(await emailsOf()).toHaveLength(2);
    });

    it('does not get stuck on a deleted or oversized message', async () => {
      await prisma.user.update({ where: { id: user.id }, data: { gmailHistoryId: '100' } });
      gmail.history = { messageIds: ['deleted', gmail.add('huge', JOB_EMAIL('huge')), gmail.add('fine', JOB_EMAIL('fine'))], historyId: '300' };
      gmail.failingMessages.set('huge', new GmailMessageTooLargeError());
      const out = await sync.syncUserInbox(user.id);
      expect(out).toMatchObject({ scored: 1, failed: 2, checkpointed: true });
      expect(await historyOf()).toBe('300');
    });

    it('propagates unexpected Gmail errors so the queue retries the job', async () => {
      await prisma.user.update({ where: { id: user.id }, data: { gmailHistoryId: '100' } });
      gmail.history = new GmailApiError('Gmail history failed (HTTP 500)', 500);
      await expect(sync.syncUserInbox(user.id)).rejects.toBeInstanceOf(GmailApiError);
      expect(await historyOf()).toBe('100');
    });
  });

  describe('enqueueing', () => {
    it('sweep() enqueues only users with an encrypted token AND consent, one keyed job each', async () => {
      const noConsent = await createUser(app, 'sweep-noconsent');
      await connectGmail(app, noConsent, { consent: false });
      const noToken = await createUser(app, 'sweep-notoken');
      await prisma.user.update({ where: { id: noToken.id }, data: { consentAcceptedAt: new Date() } });
      queue.sent.length = 0;

      await sync.sweep();

      const sentIds = queue.sent.map((s) => (s.data as { userId: string }).userId);
      expect(sentIds).toContain(user.id);
      expect(sentIds).not.toContain(noConsent.id);
      expect(sentIds).not.toContain(noToken.id);
      const mine = queue.sent.find((s) => (s.data as { userId: string }).userId === user.id);
      expect(mine).toMatchObject({ queue: 'email-sync', options: { singletonKey: `email-sync:${user.id}` } });
    });
  });
});
