import type { Readable } from 'node:stream';
import { DefaultAzureCredential } from '@azure/identity';
import {
  BlobSASPermissions,
  BlobServiceClient,
  StorageSharedKeyCredential,
  generateBlobSASQueryParameters,
  type ContainerClient,
  type UserDelegationKey,
} from '@azure/storage-blob';
import { ResumeNotFoundError, type ReadUrl, type ResumeStorage } from './resume-storage';

/** Same rule as the local adapter: `<userId>/<id>.pdf`, safe characters only. */
const SAFE_KEY = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*(?:\.[A-Za-z0-9]{1,8})?$/;
const CLOCK_SKEW_MS = 60_000;
const DELEGATION_KEY_LIFETIME_MS = 60 * 60 * 1000;
const DELEGATION_KEY_MIN_REMAINING_MS = 5 * 60 * 1000;

/** Produces the SAS query string for one blob. Injected so unit tests do not need real Azure credentials. */
export type SasSigner = (blobName: string, startsOn: Date, expiresOn: Date, filename: string) => Promise<string>;

export class AzureBlobResumeStorage implements ResumeStorage {
  constructor(
    private readonly container: Pick<ContainerClient, 'getBlockBlobClient' | 'createIfNotExists'>,
    private readonly signSas: SasSigner,
    private readonly now: () => number = Date.now,
  ) {}

  /** Connection string (e.g. Azurite or a key-based account): SAS signed with the shared key. */
  static fromConnectionString(connectionString: string, containerName: string): AzureBlobResumeStorage {
    const service = BlobServiceClient.fromConnectionString(connectionString);
    const container = service.getContainerClient(containerName);
    const account = /AccountName=([^;]+)/i.exec(connectionString)?.[1];
    const accountKey = /AccountKey=([^;]+)/i.exec(connectionString)?.[1];
    if (!account || !accountKey) throw new Error('AZURE_STORAGE_CONNECTION_STRING must contain AccountName and AccountKey');
    const credential = new StorageSharedKeyCredential(account, accountKey);
    return new AzureBlobResumeStorage(container, async (blobName, startsOn, expiresOn, filename) =>
      sasQuery(containerName, blobName, startsOn, expiresOn, filename, credential),
    );
  }

  /** Account URL + managed identity: SAS signed with a short-lived user delegation key (no account key anywhere). */
  static fromAccountUrl(accountUrl: string, containerName: string): AzureBlobResumeStorage {
    const service = new BlobServiceClient(accountUrl, new DefaultAzureCredential());
    const container = service.getContainerClient(containerName);
    const accountName = new URL(accountUrl).hostname.split('.')[0] ?? '';
    let cached: UserDelegationKey | null = null;
    return new AzureBlobResumeStorage(container, async (blobName, startsOn, expiresOn, filename) => {
      if (!cached || cached.signedExpiresOn.getTime() - Date.now() < DELEGATION_KEY_MIN_REMAINING_MS) {
        cached = await service.getUserDelegationKey(new Date(Date.now() - CLOCK_SKEW_MS), new Date(Date.now() + DELEGATION_KEY_LIFETIME_MS));
      }
      return sasQuery(containerName, blobName, startsOn, expiresOn, filename, cached, accountName);
    });
  }

  private blob(key: string) {
    if (!SAFE_KEY.test(key) || key.includes('..')) throw new Error('Invalid storage key');
    return this.container.getBlockBlobClient(key);
  }

  async put(key: string, buffer: Buffer, contentType: string): Promise<void> {
    const blob = this.blob(key);
    await this.container.createIfNotExists().catch(() => undefined);
    await blob.uploadData(buffer, { blobHTTPHeaders: { blobContentType: contentType } });
  }

  async getBuffer(key: string): Promise<Buffer> {
    try {
      return await this.blob(key).downloadToBuffer();
    } catch (err) {
      throw notFoundOrRethrow(err, key);
    }
  }

  async getStream(key: string): Promise<Readable> {
    try {
      const res = await this.blob(key).download();
      if (!res.readableStreamBody) throw new ResumeNotFoundError(key);
      return res.readableStreamBody as Readable;
    } catch (err) {
      throw notFoundOrRethrow(err, key);
    }
  }

  async delete(key: string): Promise<void> {
    await this.blob(key).deleteIfExists();
  }

  /** Native read-only Blob SAS URL, valid for `ttlSeconds` (60 for the extension). */
  async createReadUrl(key: string, ttlSeconds: number, filename: string): Promise<ReadUrl> {
    const blob = this.blob(key);
    const now = this.now();
    const expiresOn = new Date(now + ttlSeconds * 1000);
    const query = await this.signSas(key, new Date(now - CLOCK_SKEW_MS), expiresOn, filename);
    return { url: `${blob.url}?${query}`, expiresAt: expiresOn };
  }
}

function sasQuery(
  containerName: string,
  blobName: string,
  startsOn: Date,
  expiresOn: Date,
  filename: string,
  credential: StorageSharedKeyCredential | UserDelegationKey,
  accountName?: string,
): string {
  const ascii = filename.replace(/[^A-Za-z0-9._ -]/g, '_') || 'resume.pdf';
  const options = {
    containerName,
    blobName,
    permissions: BlobSASPermissions.parse('r'),
    startsOn,
    expiresOn,
    contentType: 'application/pdf',
    contentDisposition: `attachment; filename="${ascii}"`,
  };
  return (credential instanceof StorageSharedKeyCredential
    ? generateBlobSASQueryParameters(options, credential)
    : generateBlobSASQueryParameters(options, credential, accountName ?? '')
  ).toString();
}

function notFoundOrRethrow(err: unknown, key: string): unknown {
  const e = err as { statusCode?: number; code?: string };
  return err instanceof ResumeNotFoundError || e.statusCode === 404 || e.code === 'BlobNotFound' ? new ResumeNotFoundError(key) : err;
}
