import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { TokenCryptoService } from '../crypto/token-crypto.service';
import { EmailCheckService } from '../emails/email-check.service';
import { EmailParserService } from '../emails/email-parser.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import {
  DEFAULT_RECENT_MAX_RESULTS,
  DEFAULT_RECENT_QUERY,
  GmailApiClient,
  GmailApiError,
  GmailHistoryExpiredError,
  GmailMessageNotFoundError,
  GmailMessageTooLargeError,
  GmailTokenRevokedError,
} from './gmail-api.client';
import { JobEmailPrefilterService, type PrefilterReason } from './job-email-prefilter.service';

export const EMAIL_SYNC_QUEUE = 'email-sync';
export const EMAIL_SYNC_SWEEP_QUEUE = 'email-sync-sweep';
export const EMAIL_SYNC_SWEEP_CRON = '*/15 * * * *';

export interface EmailSyncJob {
  userId: string;
}

export type SyncMode = 'initial' | 'incremental' | 'fallback';

export type SyncOutcome =
  | { status: 'skipped'; reason: 'user-not-found' | 'gmail-not-connected' | 'consent-missing' }
  | { status: 'token-revoked' }
  | {
      status: 'completed';
      mode: SyncMode;
      listed: number;
      alreadyKnown: number;
      filteredOut: number;
      scored: number;
      duplicates: number;
      failed: number;
      /** True when the historyId checkpoint was moved forward. */
      checkpointed: boolean;
    };

const TOKEN_REVOKED_AUDIT_SUPPRESSION_MS = 24 * 3600 * 1000;
const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;

@Injectable()
export class EmailSyncService implements OnModuleInit {
  private readonly logger = new Logger(EmailSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly crypto: TokenCryptoService,
    private readonly gmail: GmailApiClient,
    private readonly parser: EmailParserService,
    private readonly prefilter: JobEmailPrefilterService,
    private readonly checks: EmailCheckService,
  ) {}

  /** Workers and the 15-minute sweep exist only when QUEUE_WORKERS_ENABLED=true. */
  async onModuleInit(): Promise<void> {
    if (!this.queue.workersEnabled) return;
    await this.queue.declare(EMAIL_SYNC_QUEUE, { policy: 'short' });
    await this.queue.declare(EMAIL_SYNC_SWEEP_QUEUE);
    await this.queue.work<EmailSyncJob>(EMAIL_SYNC_QUEUE, async (job) => {
      await this.syncUserInbox(job.data.userId);
    });
    await this.queue.work<Record<string, never>>(EMAIL_SYNC_SWEEP_QUEUE, async () => {
      await this.sweep();
    });
    await this.queue.schedule(EMAIL_SYNC_SWEEP_QUEUE, EMAIL_SYNC_SWEEP_CRON, {});
  }

  /** Enqueues one email-sync job per eligible user (encrypted token AND consent). Returns the user count. */
  async sweep(): Promise<number> {
    const users = await this.prisma.user.findMany({
      where: { tokenCiphertext: { not: null }, consentAcceptedAt: { not: null } },
      select: { id: true },
    });
    for (const user of users) await this.enqueue(user.id);
    this.logger.log(`Gmail sweep queued ${users.length} user(s)`);
    return users.length;
  }

  /** At most one waiting job per user. Returns the job id, or null when one is already waiting. */
  async enqueue(userId: string): Promise<string | null> {
    await this.queue.declare(EMAIL_SYNC_QUEUE, { policy: 'short' });
    return this.queue.send<EmailSyncJob>(
      EMAIL_SYNC_QUEUE,
      { userId },
      { singletonKey: `email-sync:${userId}`, retryLimit: 2, retryDelaySeconds: 60 },
    );
  }

  /** Validates the caller's eligibility, then enqueues. Used by POST /emails/sync. */
  async trigger(userId: string): Promise<{ status: 'queued' | 'already_queued'; jobId: string | null }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { tokenCiphertext: true, consentAcceptedAt: true },
    });
    if (!user?.tokenCiphertext) throw new GmailNotConnectedError();
    if (!user.consentAcceptedAt) throw new ConsentRequiredError();
    const jobId = await this.enqueue(userId);
    return jobId ? { status: 'queued', jobId } : { status: 'already_queued', jobId: null };
  }

  /**
   * One sync pass for a user. Decrypts the refresh token (never logged), refreshes the access token,
   * collects candidates via history delta or a 7-day scan, drops what is already stored, pre-filters
   * before any LLM call or DB write, scores the rest and moves the historyId checkpoint.
   */
  async syncUserInbox(userId: string): Promise<SyncOutcome> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) return { status: 'skipped', reason: 'user-not-found' };
    if (!user.tokenCiphertext || !user.tokenIv || !user.tokenTag) return { status: 'skipped', reason: 'gmail-not-connected' };
    if (!user.consentAcceptedAt) return { status: 'skipped', reason: 'consent-missing' };

    let accessToken: string;
    try {
      const refreshToken = await this.crypto.decrypt({
        ciphertext: user.tokenCiphertext,
        iv: user.tokenIv,
        tag: user.tokenTag,
        keyVersion: user.tokenKeyVersion,
      });
      accessToken = await this.gmail.refreshAccessToken(refreshToken);
    } catch (err) {
      if (err instanceof GmailTokenRevokedError) {
        await this.recordTokenRevoked(userId);
        return { status: 'token-revoked' };
      }
      throw err;
    }

    const { ids, mode, nextHistoryId } = await this.collectCandidates(accessToken, user.gmailHistoryId);

    const known = await this.checks.existingGmailIds(userId, ids);
    const fresh = ids.filter((id) => !known.has(id));
    const targetDomains = await this.targetDomains(userId);

    const counts = { filteredOut: 0, scored: 0, duplicates: 0, failed: 0 };
    const dropReasons: Partial<Record<PrefilterReason, number>> = {};
    let transientFailure = false;

    for (const messageId of fresh) {
      try {
        const raw = await this.gmail.getRawMessage(accessToken, messageId);
        const parsed = await this.parser.parseEml(raw, { source: 'GMAIL', gmailMessageId: messageId });
        const verdict = this.prefilter.evaluate(parsed, { targetDomains });
        if (!verdict.pass) {
          counts.filteredOut++;
          dropReasons[verdict.reason] = (dropReasons[verdict.reason] ?? 0) + 1;
          continue;
        }
        const outcome = await this.checks.checkParsed(userId, parsed, { force: false });
        if (outcome.created) counts.scored++;
        else counts.duplicates++;
      } catch (err) {
        if (err instanceof GmailMessageNotFoundError || err instanceof GmailMessageTooLargeError) {
          counts.failed++;
        } else if (isUniqueViolation(err)) {
          counts.duplicates++; // a concurrent run stored it first
        } else if (err instanceof GmailTokenRevokedError) {
          await this.recordTokenRevoked(userId);
          return { status: 'token-revoked' };
        } else {
          counts.failed++;
          // Network/5xx/429 may succeed next time, so do not advance past this message.
          if (err instanceof GmailApiError) transientFailure = true;
          this.logger.warn(`Gmail message sync failed for user ${userId}: ${err instanceof Error ? err.name : 'error'}`);
        }
      }
    }

    const checkpointed = !transientFailure && nextHistoryId !== null && nextHistoryId !== user.gmailHistoryId;
    if (checkpointed) {
      await this.prisma.user.update({ where: { id: userId }, data: { gmailHistoryId: nextHistoryId } });
    }

    const result = {
      status: 'completed' as const,
      mode,
      listed: ids.length,
      alreadyKnown: known.size,
      ...counts,
      checkpointed,
    };
    await this.prisma.auditLog.create({
      data: {
        userId,
        action: 'GMAIL_SYNC_COMPLETED',
        target: 'gmail',
        // Counts only: never subjects, senders or bodies.
        metadata: json({ ...result, status: undefined, dropReasons }),
      },
    });
    return result;
  }

  private async collectCandidates(
    accessToken: string,
    startHistoryId: string | null,
  ): Promise<{ ids: string[]; mode: SyncMode; nextHistoryId: string | null }> {
    if (startHistoryId) {
      try {
        const delta = await this.gmail.listHistory(accessToken, startHistoryId);
        return { ids: delta.messageIds, mode: 'incremental', nextHistoryId: delta.historyId };
      } catch (err) {
        if (!(err instanceof GmailHistoryExpiredError)) throw err;
        this.logger.warn('Gmail historyId expired; rescanning the last 7 days');
      }
    }
    // Read the profile first so anything arriving during the scan is picked up by the next delta.
    const profile = await this.gmail.getProfile(accessToken);
    const ids = await this.gmail.listRecentMessages(accessToken, DEFAULT_RECENT_QUERY, DEFAULT_RECENT_MAX_RESULTS);
    return { ids, mode: startHistoryId ? 'fallback' : 'initial', nextHistoryId: profile.historyId };
  }

  private async targetDomains(userId: string): Promise<string[]> {
    const rows = await this.prisma.userTargetCompany.findMany({
      where: { userId },
      select: { company: { select: { officialDomain: true } } },
    });
    return rows.map((r) => r.company.officialDomain);
  }

  /** Logged once a day per user so a permanently revoked grant does not flood audit_logs every sweep. */
  private async recordTokenRevoked(userId: string): Promise<void> {
    const since = new Date(Date.now() - TOKEN_REVOKED_AUDIT_SUPPRESSION_MS);
    const recent = await this.prisma.auditLog.count({ where: { userId, action: 'GMAIL_TOKEN_REVOKED', createdAt: { gte: since } } });
    this.logger.warn(`GMAIL_TOKEN_REVOKED for user ${userId}: Gmail must be reconnected`);
    if (recent > 0) return;
    await this.prisma.auditLog.create({ data: { userId, action: 'GMAIL_TOKEN_REVOKED', target: 'gmail', metadata: json({}) } });
  }
}

/** Maps to HTTP 400. */
export class GmailNotConnectedError extends Error {
  constructor() {
    super('Gmail is not connected. Connect Gmail before syncing.');
    this.name = 'GmailNotConnectedError';
  }
}

/** Maps to HTTP 403. */
export class ConsentRequiredError extends Error {
  constructor() {
    super('Consent is required before Gmail can be synced.');
    this.name = 'ConsentRequiredError';
  }
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}
