import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { AuthMeResponseSchema } from '@job-assistant/shared';
import request from 'supertest';
import { TokenCryptoService } from '../src/crypto/token-crypto.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { FakeGoogleClient, FakeLlmClient, cleanupSince, createTestApp, createUser, type TestUser } from './helpers';

const startedAt = new Date(Date.now() - 2000);
const setCookies = (res: request.Response): string[] => [res.headers['set-cookie'] ?? []].flat() as string[];
const cookieNamed = (res: request.Response, name: string): string | undefined => setCookies(res).find((c) => c.startsWith(`${name}=`));
const cookieValue = (c: string | undefined): string => (c ?? '').split(';')[0]!.split('=')[1] ?? '';

describe('Google OAuth flow (mocked GoogleOAuthClient)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let google: FakeGoogleClient;
  const email = `oauth-${randomUUID().slice(0, 8)}@gmail.test`;
  const RT1 = `1//refresh-token-one-${randomUUID()}`;
  const RT2 = `1//refresh-token-two-${randomUUID()}`;

  beforeAll(async () => {
    google = new FakeGoogleClient();
    app = await createTestApp(new FakeLlmClient(), undefined, { google });
    prisma = app.get(PrismaService);
  });
  afterAll(async () => {
    await cleanupSince(prisma, startedAt);
    await app.close();
  });

  const server = () => app.getHttpServer();

  /** Runs GET /auth/google, returns the state cookie header value and the state sent to Google. */
  async function begin() {
    const res = await request(server()).get('/auth/google').expect(302);
    const stateCookie = cookieNamed(res, 'ja_oauth_state');
    const state = new URL(res.headers.location as string).searchParams.get('state');
    return { res, stateCookie, state: state as string };
  }

  it('GET /auth/google returns 503 when Google OAuth is not configured', async () => {
    const unconfigured = await createTestApp(new FakeLlmClient(), undefined, { google: new FakeGoogleClient(false) });
    await request(unconfigured.getHttpServer()).get('/auth/google').expect(503);
    await unconfigured.close();
  });

  it('GET /auth/google redirects with offline/consent/readonly scopes and sets an HttpOnly state cookie', async () => {
    const { res, stateCookie, state } = await begin();
    const url = new URL(res.headers.location as string);
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/gmail.readonly');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(state.length).toBeGreaterThanOrEqual(40);
    expect(stateCookie).toContain('HttpOnly');
    expect(stateCookie).toContain('SameSite=Lax');
    expect(stateCookie).toContain('Max-Age=600');
    expect(stateCookie).not.toContain('Secure');
    expect(cookieValue(stateCookie)).toBe(state);
    // Two starts never share a state.
    expect((await begin()).state).not.toBe(state);
  });

  it('rejects a callback whose state does not match the cookie (400) or has no cookie', async () => {
    const { stateCookie } = await begin();
    google.codes.length = 0;
    await request(server()).get('/auth/google/callback?code=abc&state=forged').set('Cookie', stateCookie as string).expect(400);
    await request(server()).get('/auth/google/callback?code=abc&state=anything').expect(400);
    await request(server()).get('/auth/google/callback?code=abc').set('Cookie', stateCookie as string).expect(400);
    expect(google.codes).toEqual([]); // the code is never exchanged on a CSRF failure
  });

  async function callback(identity: { email: string; refreshToken: string | null }) {
    google.identity = identity;
    const { stateCookie, state } = await begin();
    return request(server()).get(`/auth/google/callback?code=auth-code&state=${state}`).set('Cookie', stateCookie as string);
  }

  it('creates the user, stores only ciphertext/IV/tag, sets the session cookie and audits OAUTH_CONNECTED', async () => {
    const res = await callback({ email, refreshToken: RT1 }).then((r) => r);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('http://localhost:5173');

    const session = cookieNamed(res, 'ja_session');
    expect(session).toContain('HttpOnly');
    expect(session).toContain('SameSite=Lax');
    expect(session).not.toContain('Secure');
    expect(cookieNamed(res, 'ja_oauth_state')).toMatch(/Max-Age=0/);

    const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { profile: true } });
    expect(user.profile).not.toBeNull();
    expect(user.tokenCiphertext).toBeTruthy();
    expect(Buffer.from(user.tokenIv as string, 'base64')).toHaveLength(12);
    expect(Buffer.from(user.tokenTag as string, 'base64')).toHaveLength(16);
    expect(user.tokenKeyVersion).toBeGreaterThanOrEqual(1);
    // The plaintext refresh token must not exist anywhere in the user row...
    expect(JSON.stringify(user)).not.toContain(RT1);
    // ...but it decrypts back with the key.
    const plaintext = await app.get(TokenCryptoService).decrypt({
      ciphertext: user.tokenCiphertext as string,
      iv: user.tokenIv as string,
      tag: user.tokenTag as string,
      keyVersion: user.tokenKeyVersion,
    });
    expect(plaintext).toBe(RT1);

    const audit = await prisma.auditLog.findMany({ where: { userId: user.id, action: 'OAUTH_CONNECTED' } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(RT1);
    expect(JSON.stringify(audit)).not.toContain('auth-code');

    // The cookie authenticates the next request.
    const me = await request(server()).get('/auth/me').set('Cookie', `ja_session=${cookieValue(session)}`).expect(200);
    expect(AuthMeResponseSchema.parse(me.body)).toMatchObject({ email, gmailConnected: true, consentAcceptedAt: null });
  });

  it('preserves the stored encrypted token when a re-login omits refresh_token', async () => {
    const before = await prisma.user.findUniqueOrThrow({ where: { email } });
    const res = await callback({ email, refreshToken: null });
    expect(res.status).toBe(302);
    const after = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect([after.tokenCiphertext, after.tokenIv, after.tokenTag, after.tokenKeyVersion]).toEqual([
      before.tokenCiphertext, before.tokenIv, before.tokenTag, before.tokenKeyVersion,
    ]);
    expect(after.tokenCiphertext).not.toBeNull();
    expect(await prisma.user.count({ where: { email } })).toBe(1);
  });

  it('replaces the token (fresh IV) when Google returns a new refresh_token', async () => {
    const before = await prisma.user.findUniqueOrThrow({ where: { email } });
    await callback({ email, refreshToken: RT2 });
    const after = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(after.tokenCiphertext).not.toBe(before.tokenCiphertext);
    expect(after.tokenIv).not.toBe(before.tokenIv);
    expect(JSON.stringify(after)).not.toContain(RT2);
    const plaintext = await app.get(TokenCryptoService).decrypt({
      ciphertext: after.tokenCiphertext as string, iv: after.tokenIv as string, tag: after.tokenTag as string, keyVersion: after.tokenKeyVersion,
    });
    expect(plaintext).toBe(RT2);
    expect(await prisma.auditLog.count({ where: { userId: after.id, action: 'OAUTH_CONNECTED' } })).toBe(3);
  });

  it('a user who never received a refresh token is not "gmailConnected"', async () => {
    const other = `oauth-${randomUUID().slice(0, 8)}@gmail.test`;
    const res = await callback({ email: other, refreshToken: null });
    const me = await request(server()).get('/auth/me').set('Cookie', `ja_session=${cookieValue(cookieNamed(res, 'ja_session'))}`).expect(200);
    expect(me.body.gmailConnected).toBe(false);
  });

  it('returns 502 without creating a user or session when the Google exchange fails', async () => {
    const failing = `oauth-${randomUUID().slice(0, 8)}@gmail.test`;
    google.identity = { email: failing, refreshToken: 'x' };
    google.failWith = new Error('Google token exchange failed (HTTP 400)');
    const { stateCookie, state } = await begin();
    const res = await request(server()).get(`/auth/google/callback?code=bad&state=${state}`).set('Cookie', stateCookie as string);
    google.failWith = null;
    expect(res.status).toBe(502);
    expect(cookieNamed(res, 'ja_session')).toBeUndefined();
    expect(await prisma.user.count({ where: { email: failing } })).toBe(0);
  });

  it('redirects back to the web app when the user denies consent at Google', async () => {
    const { stateCookie, state } = await begin();
    const res = await request(server()).get(`/auth/google/callback?error=access_denied&state=${state}`).set('Cookie', stateCookie as string);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('http://localhost:5173/?auth_error=access_denied');
    expect(cookieNamed(res, 'ja_session')).toBeUndefined();
  });
});

describe('Secure cookies in production', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  beforeAll(async () => {
    app = await createTestApp(new FakeLlmClient(), undefined, { google: new FakeGoogleClient(), auth: { production: true } });
    prisma = app.get(PrismaService);
  });
  afterAll(async () => {
    await cleanupSince(prisma, startedAt);
    await app.close();
  });

  it('marks the state and session cookies Secure', async () => {
    const start = await request(app.getHttpServer()).get('/auth/google').expect(302);
    const stateCookie = cookieNamed(start, 'ja_oauth_state') as string;
    expect(stateCookie).toContain('Secure');
    const state = cookieValue(stateCookie);
    const res = await request(app.getHttpServer()).get(`/auth/google/callback?code=c&state=${state}`).set('Cookie', stateCookie);
    expect(cookieNamed(res, 'ja_session')).toContain('Secure');
    expect(cookieNamed(res, 'ja_session')).toContain('HttpOnly');
  });
});

describe('sessions, guard and consent', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let user: TestUser;
  const server = () => app.getHttpServer();

  beforeAll(async () => {
    app = await createTestApp(new FakeLlmClient());
    prisma = app.get(PrismaService);
    user = await createUser(app, 'session');
  });
  afterAll(async () => {
    await cleanupSince(prisma, startedAt);
    await app.close();
  });

  it('returns 401 without credentials on every protected route', async () => {
    await request(server()).get('/auth/me').expect(401);
    await request(server()).post('/auth/consent').send({ consentVersion: 'v1' }).expect(401);
    await request(server()).post('/emails/check').send({ content: 'hello' }).expect(401);
    await request(server()).get('/emails/abc/report').expect(401);
    await request(server()).delete('/emails/abc').expect(401);
  });

  it('authenticates with a Bearer token', async () => {
    const res = await request(server()).get('/auth/me').set('Authorization', `Bearer ${user.token}`).expect(200);
    expect(AuthMeResponseSchema.parse(res.body)).toEqual({
      id: user.id, email: user.email, gmailConnected: false, consentAcceptedAt: null, consentVersion: null,
    });
  });

  it('authenticates with the HttpOnly session cookie', async () => {
    await request(server()).get('/auth/me').set('Cookie', `ja_session=${user.token}`).expect(200);
  });

  it('rejects garbage, tampered, expired, wrong-secret, alg=none and orphaned tokens', async () => {
    const get = (token: string) => request(server()).get('/auth/me').set('Authorization', `Bearer ${token}`);
    await get('garbage').expect(401);
    const [h, p, s] = user.token.split('.') as [string, string, string];
    await get(`${h}.${p}.${s.slice(0, -2)}AA`).expect(401);
    const forgedPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), sub: 'someone-else' })).toString('base64url');
    await get(`${h}.${forgedPayload}.${s}`).expect(401);

    const sign = (secret: string, exp: string | number) =>
      new SignJWT({ email: user.email }).setProtectedHeader({ alg: 'HS256' }).setSubject(user.id).setIssuer('job-assistant').setIssuedAt().setExpirationTime(exp).sign(new TextEncoder().encode(secret));
    await get(await sign('x'.repeat(48), '1h')).expect(401); // wrong secret
    await get(await sign(process.env.JWT_SECRET as string, Math.floor(Date.now() / 1000) - 60)).expect(401); // expired
    await get(`${Buffer.from('{"alg":"none"}').toString('base64url')}.${p}.`).expect(401);

    const ghost = await prisma.user.create({ data: { email: `ghost-${randomUUID().slice(0, 6)}@p6test.local` } });
    const ghostToken = await sign(process.env.JWT_SECRET as string, '1h').then(async () =>
      new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(ghost.id).setIssuer('job-assistant').setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(process.env.JWT_SECRET as string)),
    );
    await get(ghostToken).expect(200);
    await prisma.user.delete({ where: { id: ghost.id } });
    await get(ghostToken).expect(401); // valid signature, but the user no longer exists
  });

  it('a malformed Authorization header does not fall back to a valid cookie', async () => {
    await request(server()).get('/auth/me').set('Authorization', 'Basic abc').set('Cookie', `ja_session=${user.token}`).expect(401);
  });

  it('POST /auth/consent persists the timestamp and version and writes the audit log', async () => {
    const before = Date.now();
    const res = await request(server()).post('/auth/consent').set('Authorization', `Bearer ${user.token}`).send({ consentVersion: '2026-12-v1' }).expect(200);
    const me = AuthMeResponseSchema.parse(res.body);
    expect(me.consentVersion).toBe('2026-12-v1');
    expect(Date.parse(me.consentAcceptedAt as string)).toBeGreaterThanOrEqual(before - 1000);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.consentVersion).toBe('2026-12-v1');
    expect(row.consentAcceptedAt).toBeInstanceOf(Date);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { userId: user.id, action: 'CONSENT_ACCEPTED' } });
    expect(audit.metadata).toEqual({ consentVersion: '2026-12-v1' });

    const again = await request(server()).get('/auth/me').set('Authorization', `Bearer ${user.token}`).expect(200);
    expect(again.body).toMatchObject({ consentVersion: '2026-12-v1' });
  });

  it('POST /auth/consent validates the body', async () => {
    const auth = { Authorization: `Bearer ${user.token}` };
    await request(server()).post('/auth/consent').set(auth).send({}).expect(400);
    await request(server()).post('/auth/consent').set(auth).send({ consentVersion: '  ' }).expect(400);
    await request(server()).post('/auth/consent').set(auth).send({ consentVersion: 'x'.repeat(65) }).expect(400);
  });

  it('POST /auth/logout clears the session cookie', async () => {
    const res = await request(server()).post('/auth/logout').expect(200);
    const cleared = cookieNamed(res, 'ja_session');
    expect(cleared).toMatch(/Max-Age=0/);
    expect(cleared).toContain('HttpOnly');
  });
});

describe('POST /auth/dev-login', () => {
  const boot = async (auth: { allowDevLogin: boolean; production: boolean }) => createTestApp(new FakeLlmClient(), undefined, { auth });

  it('is 404 when ALLOW_DEV_LOGIN is false (the default)', async () => {
    const app = await boot({ allowDevLogin: false, production: false });
    await request(app.getHttpServer()).post('/auth/dev-login').expect(404);
    await app.close();
  });

  it('is 404 in production even if the flag is on', async () => {
    const app = await boot({ allowDevLogin: true, production: true });
    await request(app.getHttpServer()).post('/auth/dev-login').expect(404);
    await app.close();
  });

  it('issues a token and cookie for dev@local.test when enabled', async () => {
    const app = await boot({ allowDevLogin: true, production: false });
    const res = await request(app.getHttpServer()).post('/auth/dev-login').expect(200);
    expect(typeof res.body.token).toBe('string');
    expect(cookieNamed(res, 'ja_session')).toContain('HttpOnly');
    const me = await request(app.getHttpServer()).get('/auth/me').set('Authorization', `Bearer ${res.body.token}`).expect(200);
    expect(me.body.email).toBe('dev@local.test');
    await app.close();
  });
});
