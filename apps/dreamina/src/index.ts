import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { z } from 'zod';
import {
  accountSummary,
  authStatus,
  cliSession,
  ensureProject,
  listModels,
  listVoices,
  logoutCli,
  startLogin,
  uploadFile,
  waitLogin,
  type CliSession,
} from './cli.js';
import {
  assertModeReferences,
  creditFailure,
  planImageMode,
  planVideoMode,
  runGeneration,
  type GenerationRequest,
  type JobRecord,
  type StoredAsset,
} from './generate.js';
import { GenerationQueue } from './queue.js';
import { AccountStore, type AccountRecord } from './accounts.js';
import { UserStore, adminTokenMatches, createApiKey, type UserRecord } from './users.js';
import { dbDriver, loadAssets, loadJobs, migrateLegacyFiles, openDatabase, saveAsset, saveJob } from './db.js';
import { renderDocsPage } from './docs.js';
import { loginPage } from './login-page.js';
import { adminPage } from './admin-page.js';
import { envValue } from './env.js';
import { allowedReturnUrl, loadPaths, withBase } from './paths.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const paths = loadPaths();
const route = (value: string) => withBase(paths.base, value);
const dataDir = path.resolve(envValue('DREAMINA_DATA_DIR') || path.resolve(__dirname, '../.data'));
const jobs = new Map<string, JobRecord>();
const assets = new Map<string, StoredAsset>();
const users = new UserStore();
const accounts = new AccountStore();
const queue = new GenerationQueue(Math.max(1, Number(envValue('DREAMINA_MAX_CONCURRENCY') || 2) || 2));

interface LoginSession {
  userId: string;
  accountId: string;
  status: 'pending' | 'logged_in' | 'failed' | 'expired';
  userCode?: string;
  verificationUri?: string;
  verificationUriComplete?: string;
  expiresAt?: string;
  error?: string;
  deviceCode?: string;
}

const loginSessions = new Map<string, LoginSession>();

interface ConnectSession {
  id: string;
  secretHash: string;
  profile: string;
  stateDir: string;
  status: 'pending' | 'logged_in' | 'failed' | 'expired';
  returnUrl?: string;
  userId?: string;
  accountId?: string;
  apiKeyOnce?: string;
  displayName?: string;
  availableCredits?: string;
  expiresAt?: string;
  userCode?: string;
  verificationUri?: string;
  verificationUriComplete?: string;
  error?: string;
  deviceCode?: string;
  createdAt: number;
}

const connectSessions = new Map<string, ConnectSession>();
const connectCodes = new Map<string, { sessionId: string; expiresAt: number }>();
const connectStarts = new Map<string, number[]>();

const referenceSchema = z
  .object({
    kind: z.enum(['image', 'video', 'audio']),
    url: z.string().url().optional(),
    assetId: z.string().optional(),
    role: z.enum(['first_frame', 'last_frame', 'reference']).optional(),
  })
  .refine((item) => Boolean(item.url || item.assetId), { message: '参考素材需要 url 或 assetId' });

const generationSchema = z.object({
  kind: z.enum(['image', 'video', 'audio']),
  prompt: z.string().min(1),
  model: z.string().optional(),
  ratio: z.string().optional(),
  resolution: z.string().optional(),
  durationSec: z.number().positive().optional(),
  count: z.number().int().min(1).max(4).optional(),
  voiceId: z.string().optional(),
  mode: z.string().optional(),
  scenario: z.string().optional(),
  references: z.array(referenceSchema).optional(),
  creditCeiling: z.number().int().positive().optional(),
  wait: z.boolean().optional(),
  accountId: z.string().optional(),
});

function defaultCeiling(): number | null {
  const value = Number(envValue('DREAMINA_CREDIT_CEILING') || '');
  return Number.isInteger(value) && value > 0 ? value : null;
}

function bearerToken(header: string | undefined): string {
  const value = header?.trim() || '';
  if (value.toLowerCase().startsWith('bearer ')) return value.slice(7).trim();
  return '';
}

function accountHome(user: UserRecord, account: AccountRecord): { stateDir: string; dataDir: string } {
  const userRoot = path.join(dataDir, 'users', user.id);
  const root = account.profile === user.profile ? userRoot : path.join(userRoot, 'accounts', account.id);
  return {
    stateDir: path.join(root, 'state'),
    dataDir: root,
  };
}

function sessionFor(user: UserRecord, account: AccountRecord): CliSession {
  const dirs = accountHome(user, account);
  return {
    profile: account.profile,
    homeDir: process.env.HOME || dirs.dataDir,
    stateDir: dirs.stateDir,
  };
}

async function withAccount<T>(user: UserRecord, account: AccountRecord, task: () => Promise<T>): Promise<T> {
  const dirs = accountHome(user, account);
  await fs.mkdir(dirs.stateDir, { recursive: true });
  return cliSession.run(sessionFor(user, account), task);
}

function requireAccount(user: UserRecord, accountId?: string): AccountRecord {
  const account = accountId ? accounts.get(accountId) : accounts.defaultFor(user.id);
  if (!account || account.userId !== user.id) throw new Error('即梦账号不存在');
  return account;
}

const accountViewCache = new Map<string, { at: number; value: Awaited<ReturnType<typeof readAccountView>> }>();
const ACCOUNT_VIEW_TTL_MS = 20_000;

function forgetAccountView(accountId: string): void {
  accountViewCache.delete(accountId);
}

async function accountView(user: UserRecord, account: AccountRecord, fresh = false) {
  const cached = accountViewCache.get(account.id);
  const value = !fresh && cached && Date.now() - cached.at < ACCOUNT_VIEW_TTL_MS
    ? cached.value
    : await readAccountView(user, account);
  if (value !== cached?.value) accountViewCache.set(account.id, { at: Date.now(), value });
  return { ...value, name: account.name, isDefault: account.isDefault };
}

async function readAccountView(user: UserRecord, account: AccountRecord) {
  const session = loginSessions.get(account.id);
  return withAccount(user, account, async () => {
    const auth = await authStatus();
    const summary = auth.loggedIn ? await accountSummary() : null;
    if (summary?.userId && (account.jimengUserId !== summary.userId || account.displayName !== (summary.displayName || undefined))) {
      account.jimengUserId = summary.userId;
      account.displayName = summary.displayName;
      await accounts.save(account);
    }
    return {
      id: account.id,
      name: account.name,
      isDefault: account.isDefault,
      loggedIn: auth.loggedIn,
      expiresAt: auth.expiresAt,
      displayName: summary?.displayName || account.displayName || null,
      isVip: summary?.isVip ?? null,
      availableCredits: summary?.availableCredits ?? null,
      login: session && !auth.loggedIn ? publicLogin(session, false) : auth.loggedIn ? { status: 'logged_in' } : { status: 'idle' },
    };
  });
}

function publicJob(job: JobRecord) {
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    model: job.model,
    submitId: job.submitId,
    projectId: job.projectId,
    error: job.error,
    minimumCreditCeiling: job.minimumCreditCeiling,
    accountId: job.accountId,
    queuePosition: job.status === 'queued' ? queue.position(job.accountId || job.userId) : 0,
    files: job.files.map((file) => ({
      index: file.index,
      contentType: file.contentType,
      resourceId: file.resourceId,
      url: route(`/v1/generations/${job.id}/files/${file.index}`),
    })),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

function publicLogin(session: LoginSession | undefined, loggedIn: boolean) {
  if (loggedIn) return { status: 'logged_in' as const };
  if (!session) return { status: 'idle' as const };
  return {
    status: session.status,
    userCode: session.userCode,
    verificationUri: session.verificationUri,
    verificationUriComplete: session.verificationUriComplete,
    expiresAt: session.expiresAt,
    error: session.error,
  };
}

async function persistJob(job: JobRecord): Promise<void> {
  job.updatedAt = new Date().toISOString();
  jobs.set(job.id, job);
  await saveJob(job);
}

async function loadPersisted(): Promise<void> {
  await fs.mkdir(dataDir, { recursive: true });
  const selected = await openDatabase(dataDir);
  await migrateLegacyFiles(dataDir);
  await users.load();
  await accounts.load();
  for (const user of users.list()) {
    const record = users.get(user.id);
    if (record) await accounts.ensureDefault(record);
  }
  for (const job of await loadJobs()) {
    if (!job.userId) job.userId = 'default';
    if (!job.accountId) job.accountId = accounts.defaultFor(job.userId)?.id;
    jobs.set(job.id, job);
  }
  for (const asset of await loadAssets()) {
    if (!asset.userId) asset.userId = 'default';
    if (!asset.accountId) asset.accountId = accounts.defaultFor(asset.userId)?.id;
    assets.set(asset.assetId, asset);
  }
  console.log(`业务数据使用 ${selected === 'mysql' ? 'MySQL' : 'SQLite'}`);
}

async function persistAsset(asset: StoredAsset): Promise<void> {
  assets.set(asset.assetId, asset);
  await saveAsset(asset);
}

function userAssets(userId: string, accountId: string): Map<string, StoredAsset> {
  return new Map(
    Array.from(assets.entries()).filter(([, asset]) => asset.userId === userId && (!asset.accountId || asset.accountId === accountId))
  );
}

async function executeJob(job: JobRecord): Promise<void> {
  const user = users.get(job.userId);
  if (!user || user.disabled) {
    job.status = 'failed';
    job.error = '用户不存在或已停用';
    await persistJob(job);
    return;
  }
  const account = job.accountId ? accounts.get(job.accountId) : accounts.defaultFor(user.id);
  if (!account || account.userId !== user.id) {
    job.status = 'failed';
    job.error = '即梦账号不存在';
    await persistJob(job);
    return;
  }
  job.accountId = account.id;
  if (!job.request || !job.ceiling) {
    job.status = 'failed';
    job.error = '任务缺少生成参数';
    await persistJob(job);
    return;
  }

  job.status = 'running';
  await persistJob(job);
  try {
    await withAccount(user, account, async () => {
      const count = job.request!.kind === 'image' ? Math.max(1, Math.min(job.request!.count || 1, 4)) : 1;
      const files = [];
      const startIndex = job.submitId && job.projectId ? 0 : 0;
      for (let index = startIndex; index < count; index++) {
        const resume =
          index === 0 && job.submitId && job.projectId
            ? { submitId: job.submitId, projectId: job.projectId, model: job.model }
            : undefined;
        const result = await runGeneration({
          request: { ...job.request!, count: 1 },
          dataDir: accountHome(user, account).dataDir,
          jobDir: path.join(dataDir, 'outputs', job.id, String(index)),
          assets: userAssets(user.id, account.id),
          ceiling: job.ceiling!,
          resume,
          onSubmitted: async (info) => {
            job.model = info.model;
            job.submitId = info.submitId;
            job.projectId = info.projectId;
            await persistJob(job);
          },
        });
        job.model = result.model;
        job.submitId = result.submitId;
        job.projectId = result.projectId;
        for (const file of result.files) files.push({ ...file, index: files.length });
        job.submitId = undefined;
      }
      job.files = files;
      job.status = 'succeeded';
      job.error = undefined;
      await persistJob(job);
    });
  } catch (err) {
    const credit = creditFailure(err);
    if (credit) {
      job.status = 'needs_credit';
      job.error = credit.message;
      job.minimumCreditCeiling = credit.minimum;
    } else {
      job.status = 'failed';
      job.error = err instanceof Error ? err.message : String(err);
    }
    await persistJob(job);
  }
}

function scheduleJob(job: JobRecord): Promise<void> {
  return queue.enqueue(job.accountId || job.userId, () => executeJob(job));
}

async function resumeJobs(): Promise<void> {
  for (const job of jobs.values()) {
    if (job.status !== 'queued' && job.status !== 'running') continue;
    if (job.status === 'running' && !job.submitId) {
      job.status = 'failed';
      job.error = '服务重启时任务还没有拿到提交身份，请重新提交。';
      await persistJob(job);
      continue;
    }
    job.status = 'queued';
    await persistJob(job);
    void scheduleJob(job);
  }
}

async function ensureAdminToken(): Promise<string> {
  const configured = envValue('DREAMINA_ADMIN_TOKEN');
  if (configured) return configured;
  const file = path.join(dataDir, 'admin.token');
  try {
    const saved = (await fs.readFile(file, 'utf8')).trim();
    if (saved) return saved;
  } catch {
    // 首次启动生成管理令牌
  }
  const token = `dsa_${randomBytes(24).toString('hex')}`;
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(file, `${token}\n`, { mode: 0o600 });
  return token;
}

function hashSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function secretMatches(provided: string, expectedHash: string): boolean {
  const left = Buffer.from(hashSecret(provided));
  const right = Buffer.from(expectedHash);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function freshProfile(): string {
  for (let attempt = 0; attempt < 8; attempt++) {
    const profile = `c${randomBytes(8).toString('hex')}`;
    if (!users.hasProfile(profile) && !accounts.hasProfile(profile)) return profile;
  }
  throw new Error('无法分配登录身份');
}

function allowConnectStart(ip: string): boolean {
  const now = Date.now();
  const recent = (connectStarts.get(ip) || []).filter((item) => now - item < 10 * 60 * 1000);
  if (recent.length >= 8) return false;
  recent.push(now);
  connectStarts.set(ip, recent);
  return true;
}

async function withConnect<T>(session: ConnectSession, task: () => Promise<T>): Promise<T> {
  await fs.mkdir(session.stateDir, { recursive: true });
  return cliSession.run(
    {
      profile: session.profile,
      homeDir: process.env.HOME || session.stateDir,
      stateDir: session.stateDir,
    },
    task
  );
}

function publicConnect(session: ConnectSession) {
  return {
    id: session.id,
    status: session.status,
    userCode: session.userCode,
    verificationUri: session.verificationUri,
    verificationUriComplete: session.verificationUriComplete,
    expiresAt: session.expiresAt,
    error: session.error,
    displayName: session.displayName || null,
    availableCredits: session.availableCredits || null,
    needsKey: session.status === 'logged_in' && !session.apiKeyOnce,
  };
}

function connectSecret(request: { headers: Record<string, unknown> }): string {
  return String(request.headers['x-connect-secret'] || '').trim();
}

function requireConnect(request: { params: unknown; headers: Record<string, unknown> }): ConnectSession {
  const id = (request.params as { id: string }).id;
  const session = connectSessions.get(id);
  const secret = connectSecret(request);
  if (!session || !secret || !secretMatches(secret, session.secretHash)) {
    throw new Error('登录会话不存在');
  }
  if (Date.now() - session.createdAt > 20 * 60 * 1000 && session.status !== 'logged_in') {
    session.status = 'expired';
    session.error = '登录已超时，请重新开始';
  }
  return session;
}

async function backfillJimengIds(): Promise<void> {
  for (const account of accounts.listAll()) {
    if (account.jimengUserId) continue;
    const user = users.get(account.userId);
    if (!user || user.disabled) continue;
    try {
      await withAccount(user, account, async () => {
        const auth = await authStatus();
        if (!auth.loggedIn) return;
        const summary = await accountSummary();
        if (!summary.userId) return;
        account.jimengUserId = summary.userId;
        account.displayName = summary.displayName;
        await accounts.save(account);
      });
    } catch {
      // 这个账号当前读不到即梦身份时，留给下次登录再绑定
    }
  }
}

async function adoptConnectState(session: ConnectSession, user: UserRecord, account: AccountRecord): Promise<void> {
  const dest = accountHome(user, account).stateDir;
  if (session.stateDir === dest) return;
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.rm(dest, { recursive: true, force: true });
  try {
    await fs.rename(session.stateDir, dest);
  } catch {
    await fs.cp(session.stateDir, dest, { recursive: true });
  }
  session.stateDir = dest;
}

async function bindConnect(session: ConnectSession): Promise<void> {
  const summary = await withConnect(session, async () => {
    const auth = await authStatus();
    if (!auth.loggedIn) throw new Error('即梦登录没有完成');
    session.expiresAt = auth.expiresAt;
    return accountSummary();
  });
  if (!summary.userId) throw new Error('即梦没有返回账号身份');
  session.displayName = summary.displayName;
  session.availableCredits = summary.availableCredits;
  await backfillJimengIds();
  const existing = accounts.findByJimengUserId(summary.userId);
  if (existing) {
    const user = users.get(existing.userId);
    if (!user) throw new Error('调用方不存在');
    if (user.disabled) throw new Error('这个调用方已停用');
    const alreadyLoggedIn = await withAccount(user, existing, async () => (await authStatus()).loggedIn).catch(() => false);
    existing.jimengUserId = summary.userId;
    existing.displayName = summary.displayName;
    if (summary.displayName && (existing.name === '默认即梦账号' || existing.name === existing.id)) {
      existing.name = summary.displayName;
    }
    if (!alreadyLoggedIn) {
      existing.profile = session.profile;
      await accounts.save(existing);
      await adoptConnectState(session, user, existing);
    } else {
      await accounts.save(existing);
      await fs.rm(session.stateDir, { recursive: true, force: true }).catch(() => undefined);
    }
    const issued = await users.addKey(user.id);
    if (!issued) throw new Error('这个调用方已停用');
    session.userId = user.id;
    session.accountId = existing.id;
    session.apiKeyOnce = issued.apiKey;
    return;
  }
  const created = await users.create(summary.displayName || '即梦用户', createApiKey(), session.profile);
  const account = await accounts.ensureDefault(created.user);
  account.jimengUserId = summary.userId;
  account.displayName = summary.displayName;
  if (summary.displayName) account.name = summary.displayName;
  await accounts.save(account);
  await adoptConnectState(session, created.user, account);
  session.userId = created.user.id;
  session.accountId = account.id;
  session.apiKeyOnce = created.apiKey;
}

async function finishConnect(session: ConnectSession): Promise<void> {
  if (!session.deviceCode) return;
  try {
    await withConnect(session, async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const waited = await waitLogin(session.deviceCode!, '5m');
          if (waited.status !== 'logged_in' && waited.status !== 'reused') {
            session.status = 'failed';
            session.error = '登录没有完成';
            return;
          }
          return;
        } catch (err) {
          const exitCode = err && typeof err === 'object' && 'exitCode' in err ? Number((err as { exitCode: number }).exitCode) : 1;
          if (exitCode === 20 && attempt === 0) continue;
          throw err;
        }
      }
    });
    if (session.status === 'failed') return;
    await bindConnect(session);
    session.status = 'logged_in';
    session.error = undefined;
    if (session.accountId) forgetAccountView(session.accountId);
  } catch (err) {
    session.status = 'failed';
    session.error = err instanceof Error ? err.message : String(err);
  } finally {
    session.deviceCode = undefined;
  }
}

function claimConnect(session: ConnectSession, reissue: boolean) {
  if (session.status !== 'logged_in' || !session.userId) throw new Error('登录还没有完成');
  if (session.apiKeyOnce) {
    const apiKey = session.apiKeyOnce;
    session.apiKeyOnce = undefined;
    return {
      userId: session.userId,
      accountId: session.accountId,
      displayName: session.displayName || null,
      apiKey,
      needsKey: false,
    };
  }
  return {
    userId: session.userId,
    accountId: session.accountId,
    displayName: session.displayName || null,
    needsKey: !reissue,
  };
}

function redirectWithCode(returnUrl: string, code: string): string {
  const url = new URL(returnUrl);
  url.searchParams.set('code', code);
  return url.toString();
}

async function finishLogin(user: UserRecord, account: AccountRecord, session: LoginSession): Promise<void> {
  if (!session.deviceCode) return;
  try {
    await withAccount(user, account, async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const waited = await waitLogin(session.deviceCode!, '5m');
          session.status = waited.status === 'logged_in' || waited.status === 'reused' ? 'logged_in' : 'failed';
          session.error = session.status === 'logged_in' ? undefined : '登录没有完成';
          return;
        } catch (err) {
          const exitCode = err && typeof err === 'object' && 'exitCode' in err ? Number((err as { exitCode: number }).exitCode) : 1;
          if (exitCode === 20 && attempt === 0) continue;
          throw err;
        }
      }
    });
  } catch (err) {
    session.status = 'failed';
    session.error = err instanceof Error ? err.message : String(err);
  } finally {
    session.deviceCode = undefined;
    forgetAccountView(account.id);
  }
}

const app = Fastify({ logger: true });
app.setErrorHandler((error, _request, reply) => {
  if (error instanceof z.ZodError) {
    return reply.status(400).send({ error: error.issues[0]?.message || '请求参数无效' });
  }
  const message = error instanceof Error ? error.message : '服务内部错误';
  if (message === '即梦账号不存在' || message === '登录会话不存在') return reply.status(404).send({ error: message });
  if (message === '登录还没有完成' || message === '这个调用方已停用') return reply.status(409).send({ error: message });
  return reply.status(500).send({ error: message });
});
await app.register(cors, { origin: true });
await app.register(multipart, { limits: { fileSize: 80 * 1024 * 1024 } });

await loadPersisted();
const adminToken = await ensureAdminToken();
const bootstrapKey = envValue('DREAMINA_SERVICE_TOKEN');
if (bootstrapKey) {
  const bootstrapUser = await users.ensureBootstrap('default', bootstrapKey, 'default');
  await accounts.ensureDefault(bootstrapUser);
}
for (const item of users.list()) {
  const record = users.get(item.id);
  if (record) await accounts.ensureDefault(record);
}

app.addHook('onRequest', async (request, reply) => {
  const url = request.url.split('?')[0] || '';
  if (
    url === '/health' ||
    url === route('/health') ||
    url === '/' ||
    url === paths.base ||
    url === `${paths.base}/` ||
    url === '/favicon.ico' ||
    url === paths.login ||
    url === paths.docs ||
    url === `${paths.docs}/` ||
    url === paths.admin ||
    url === paths.connect ||
    url.startsWith(`${paths.connect}/`)
  ) {
    return;
  }
  const token = bearerToken(request.headers.authorization) || String(request.headers['x-api-key'] || '').trim();
  if (url === paths.adminApi || url.startsWith(`${paths.adminApi}/`)) {
    if (!adminTokenMatches(token, adminToken)) {
      return reply.status(401).send({ error: '缺少或错误的管理令牌' });
    }
    return;
  }
  const user = users.findByApiKey(token);
  if (!user) {
    if (!url.startsWith(route('/v1/'))) return reply.status(404).send({ error: '页面不存在' });
    return reply.status(401).send({ error: '缺少或错误的 API Key' });
  }
  (request as { user?: UserRecord }).user = user;
});

function currentUser(request: unknown): UserRecord {
  return (request as { user: UserRecord }).user;
}

app.get('/health', async () => ({ ok: true, service: 'dreamina', db: dbDriver() }));
if (paths.base) app.get(route('/health'), async () => ({ ok: true, service: 'dreamina', db: dbDriver() }));
app.get(paths.login, async (request, reply) => {
  const rawReturn = String((request.query as { return_url?: string }).return_url || '').trim();
  const returnUrl = rawReturn ? allowedReturnUrl(rawReturn) : '';
  if (rawReturn && !returnUrl) {
    return reply.status(400).type('text/html; charset=utf-8').send('<p>回跳地址不在允许列表里。</p>');
  }
  return reply.type('text/html; charset=utf-8').send(loginPage({ docsPath: paths.docs, connectPath: paths.connect, returnUrl: returnUrl || '', apiBase: paths.base }));
});
app.get(paths.admin, async (_request, reply) => reply.type('text/html; charset=utf-8').send(adminPage(paths.adminApi)));
app.get(paths.base || '/', async (_request, reply) => reply.redirect(paths.docs));
if (paths.base) app.get(`${paths.base}/`, async (_request, reply) => reply.redirect(paths.docs));
app.get(paths.docs, async (_request, reply) => reply.type('text/html; charset=utf-8').send(await renderDocsPage(paths)));
app.get(`${paths.docs}/`, async (_request, reply) => reply.redirect(paths.docs));
app.get('/favicon.ico', async (_request, reply) => reply.status(204).send());

app.post(`${paths.connect}/sessions`, async (request, reply) => {
  if (!allowConnectStart(request.ip)) return reply.status(429).send({ error: '登录请求太频繁，请稍后再试' });
  const body = z.object({ returnUrl: z.string().url().optional() }).parse(request.body || {});
  const returnUrl = body.returnUrl ? allowedReturnUrl(body.returnUrl) : null;
  if (body.returnUrl && !returnUrl) return reply.status(400).send({ error: '回跳地址不在允许列表里' });
  const id = randomUUID();
  const secret = randomBytes(24).toString('hex');
  const session: ConnectSession = {
    id,
    secretHash: hashSecret(secret),
    profile: freshProfile(),
    stateDir: path.join(dataDir, 'connect', id, 'state'),
    status: 'pending',
    returnUrl: returnUrl || undefined,
    createdAt: Date.now(),
  };
  connectSessions.set(id, session);
  try {
    const started = await withConnect(session, () => startLogin());
    if (started.status === 'logged_in' || started.status === 'reused') {
      await bindConnect(session);
      session.status = 'logged_in';
    } else if (!started.deviceCode || !(started.verificationUriComplete || started.verificationUri)) {
      throw new Error('即梦没有返回可用的登录链接');
    } else {
      session.userCode = started.userCode;
      session.verificationUri = started.verificationUri;
      session.verificationUriComplete = started.verificationUriComplete;
      session.expiresAt = started.expiresAt;
      session.deviceCode = started.deviceCode;
      void finishConnect(session);
    }
  } catch (err) {
    session.status = 'failed';
    session.error = err instanceof Error ? err.message : String(err);
  }
  return reply.status(201).send({ ...publicConnect(session), secret });
});

app.get(`${paths.connect}/sessions/:id`, async (request) => publicConnect(requireConnect(request)));

app.post(`${paths.connect}/sessions/:id/claim`, async (request, reply) => {
  const session = requireConnect(request);
  if (session.status !== 'logged_in') return reply.status(409).send({ error: session.error || '登录还没有完成' });
  if (session.returnUrl) {
    const code = randomBytes(18).toString('hex');
    connectCodes.set(code, { sessionId: session.id, expiresAt: Date.now() + 2 * 60 * 1000 });
    return { redirectUrl: redirectWithCode(session.returnUrl, code) };
  }
  return claimConnect(session, false);
});

app.post(`${paths.connect}/sessions/:id/reissue`, async (request, reply) => {
  const session = requireConnect(request);
  if (session.status !== 'logged_in' || !session.userId) return reply.status(409).send({ error: '登录还没有完成' });
  const rotated = await users.rotate(session.userId);
  if (!rotated) return reply.status(404).send({ error: '用户不存在' });
  session.apiKeyOnce = undefined;
  return { userId: rotated.user.id, apiKey: rotated.apiKey, apiKeyPrefix: rotated.user.apiKeyPrefix };
});

app.post(`${paths.connect}/exchange`, async (request, reply) => {
  const body = z.object({ code: z.string().min(1), reissue: z.boolean().optional() }).parse(request.body);
  const stored = connectCodes.get(body.code);
  connectCodes.delete(body.code);
  if (!stored || stored.expiresAt < Date.now()) return reply.status(400).send({ error: '登录码无效或已过期' });
  const session = connectSessions.get(stored.sessionId);
  if (!session || session.status !== 'logged_in' || !session.userId) return reply.status(409).send({ error: '登录还没有完成' });
  if (body.reissue && !session.apiKeyOnce) {
    const rotated = await users.rotate(session.userId);
    if (!rotated) return reply.status(404).send({ error: '用户不存在' });
    return { userId: rotated.user.id, accountId: session.accountId, displayName: session.displayName || null, apiKey: rotated.apiKey, needsKey: false };
  }
  return claimConnect(session, false);
});

app.get(`${paths.adminApi}/users`, async () => ({ items: users.list() }));

app.get(`${paths.adminApi}/overview`, async (request) => {
  const fresh = String((request.query as { refresh?: string }).refresh || '') === '1';
  const items = await Promise.all(users.list().map(async (user) => {
    const record = users.get(user.id);
    let accountItems: unknown[] = [];
    if (record) {
      await accounts.ensureDefault(record);
      accountItems = await Promise.all(accounts.listByUser(user.id).map(async (account) => {
        try {
          return await accountView(record, account, fresh);
        } catch (err) {
          return {
            id: account.id,
            name: account.name,
            isDefault: account.isDefault,
            loggedIn: false,
            error: err instanceof Error ? err.message : '读取登录状态失败',
          };
        }
      }));
    }
    return { ...user, accounts: accountItems };
  }));
  return { items };
});

app.post(`${paths.adminApi}/users`, async (request, reply) => {
  const body = z.object({ name: z.string().min(1) }).parse(request.body);
  const created = await users.create(body.name);
  const account = await accounts.ensureDefault(created.user);
  return reply.status(201).send({
    id: created.user.id,
    name: created.user.name,
    profile: created.user.profile,
    defaultAccountId: account.id,
    apiKey: created.apiKey,
    apiKeyPrefix: created.user.apiKeyPrefix,
  });
});

app.post(`${paths.adminApi}/users/:id/rotate`, async (request, reply) => {
  const rotated = await users.rotate((request.params as { id: string }).id);
  if (!rotated) return reply.status(404).send({ error: '用户不存在' });
  return { id: rotated.user.id, apiKey: rotated.apiKey, apiKeyPrefix: rotated.user.apiKeyPrefix };
});

app.post(`${paths.adminApi}/users/:id/disable`, async (request, reply) => {
  const user = await users.disable((request.params as { id: string }).id);
  if (!user) return reply.status(404).send({ error: '用户不存在' });
  return { id: user.id, disabled: true };
});

app.post(`${paths.adminApi}/users/:id/enable`, async (request, reply) => {
  const enabled = await users.enable((request.params as { id: string }).id);
  if (!enabled) return reply.status(404).send({ error: '用户不存在' });
  return { id: enabled.user.id, disabled: false, apiKey: enabled.apiKey, apiKeyPrefix: enabled.user.apiKeyPrefix };
});

app.post(`${paths.adminApi}/users/:id/accounts/:accountId/login`, async (request, reply) => {
  const params = request.params as { id: string; accountId: string };
  const user = users.get(params.id);
  const account = accounts.get(params.accountId);
  if (!user || !account || account.userId !== user.id) return reply.status(404).send({ error: '即梦账号不存在' });
  return startAccountLogin(user, account);
});

app.get(`${paths.adminApi}/users/:id/accounts/:accountId/login`, async (request, reply) => {
  const params = request.params as { id: string; accountId: string };
  const user = users.get(params.id);
  const account = accounts.get(params.accountId);
  if (!user || !account || account.userId !== user.id) return reply.status(404).send({ error: '即梦账号不存在' });
  return readAccountLogin(user, account);
});

app.post(`${paths.adminApi}/users/:id/accounts/:accountId/logout`, async (request, reply) => {
  const params = request.params as { id: string; accountId: string };
  const user = users.get(params.id);
  const account = accounts.get(params.accountId);
  if (!user || !account || account.userId !== user.id) return reply.status(404).send({ error: '即梦账号不存在' });
  return logoutAccount(user, account);
});

function requestAccountId(request: unknown): string | undefined {
  const query = (request as { query?: { accountId?: string } }).query?.accountId?.trim();
  if (query) return query;
  const body = (request as { body?: { accountId?: string } }).body;
  const fromBody = body && typeof body === 'object' ? body.accountId?.trim() : '';
  return fromBody || undefined;
}

async function requireOwnedAccount(user: UserRecord, accountId?: string): Promise<AccountRecord> {
  await accounts.ensureDefault(user);
  return requireAccount(user, accountId);
}

async function logoutAccount(user: UserRecord, account: AccountRecord) {
  forgetAccountView(account.id);
  await withAccount(user, account, () => logoutCli());
  loginSessions.delete(account.id);
  let auth = await withAccount(user, account, () => authStatus());
  if (auth.loggedIn) {
    await withAccount(user, account, () => logoutCli());
    auth = await withAccount(user, account, () => authStatus());
  }
  return { ok: !auth.loggedIn, loggedIn: auth.loggedIn };
}

async function startAccountLogin(user: UserRecord, account: AccountRecord) {
  return withAccount(user, account, async () => {
    const auth = await authStatus();
    if (auth.loggedIn) {
      loginSessions.set(account.id, { userId: user.id, accountId: account.id, status: 'logged_in' });
      return publicLogin(loginSessions.get(account.id), true);
    }
    const existing = loginSessions.get(account.id);
    if (existing?.status === 'pending') return publicLogin(existing, false);

    const started = await startLogin();
    if (started.status === 'logged_in' || started.status === 'reused') {
      const session = { userId: user.id, accountId: account.id, status: 'logged_in' as const };
      loginSessions.set(account.id, session);
      return publicLogin(session, true);
    }
    if (!started.deviceCode || !(started.verificationUriComplete || started.verificationUri)) {
      throw new Error('即梦没有返回可用的登录链接');
    }
    const session: LoginSession = {
      userId: user.id,
      accountId: account.id,
      status: 'pending',
      userCode: started.userCode,
      verificationUri: started.verificationUri,
      verificationUriComplete: started.verificationUriComplete,
      expiresAt: started.expiresAt,
      deviceCode: started.deviceCode,
    };
    loginSessions.set(account.id, session);
    forgetAccountView(account.id);
    void finishLogin(user, account, session);
    return publicLogin(session, false);
  });
}

async function readAccountLogin(user: UserRecord, account: AccountRecord) {
  const auth = await withAccount(user, account, () => authStatus());
  if (auth.loggedIn) return publicLogin(loginSessions.get(account.id), true);
  return publicLogin(loginSessions.get(account.id), false);
}

app.get(route('/v1/accounts'), async (request) => {
  const user = currentUser(request);
  await accounts.ensureDefault(user);
  const fresh = String((request.query as { refresh?: string }).refresh || '') === '1';
  const items = await Promise.all(accounts.listByUser(user.id).map((account) => accountView(user, account, fresh)));
  return { items };
});

app.post(route('/v1/accounts'), async (request, reply) => {
  const user = currentUser(request);
  const body = z.object({ name: z.string().min(1) }).parse(request.body);
  await accounts.ensureDefault(user);
  const account = await accounts.create(user, body.name);
  return reply.status(201).send(await accountView(user, account));
});

app.post(route('/v1/accounts/:id/default'), async (request, reply) => {
  const user = currentUser(request);
  const account = await accounts.setDefault(user.id, (request.params as { id: string }).id);
  if (!account) return reply.status(404).send({ error: '即梦账号不存在' });
  return accountView(user, account);
});

app.post(route('/v1/accounts/:id/login'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, (request.params as { id: string }).id);
  return startAccountLogin(user, account);
});

app.get(route('/v1/accounts/:id/login'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, (request.params as { id: string }).id);
  return readAccountLogin(user, account);
});

app.post(route('/v1/accounts/:id/logout'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, (request.params as { id: string }).id);
  return logoutAccount(user, account);
});

app.get(route('/v1/status'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, requestAccountId(request));
  return withAccount(user, account, async () => {
    const auth = await authStatus();
    const summary = auth.loggedIn ? await accountSummary() : null;
    return {
      userId: user.id,
      name: user.name,
      accountId: account.id,
      accountName: account.name,
      loggedIn: auth.loggedIn,
      expiresAt: auth.expiresAt,
      isVip: summary?.isVip ?? null,
      availableCredits: summary?.availableCredits ?? null,
      displayName: summary?.displayName ?? null,
      creditCeiling: defaultCeiling(),
    };
  });
});

app.post(route('/v1/auth/login'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, requestAccountId(request));
  return startAccountLogin(user, account);
});

app.get(route('/v1/auth/login'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, requestAccountId(request));
  return readAccountLogin(user, account);
});

app.post(route('/v1/auth/logout'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, requestAccountId(request));
  return logoutAccount(user, account);
});

app.get(route('/v1/models'), async (request, reply) => {
  const user = currentUser(request);
  const query = request.query as { type?: string; accountId?: string };
  const type = query.type;
  if (type !== 'image' && type !== 'video' && type !== 'audio') {
    return reply.status(400).send({ error: 'type 必须是 image、video 或 audio' });
  }
  const account = await requireOwnedAccount(user, query.accountId);
  return withAccount(user, account, async () => ({ accountId: account.id, items: await listModels(type) }));
});

app.get(route('/v1/voices'), async (request) => {
  const user = currentUser(request);
  const query = request.query as { model?: string; accountId?: string };
  const account = await requireOwnedAccount(user, query.accountId);
  return withAccount(user, account, async () => ({ accountId: account.id, items: await listVoices(query.model) }));
});

app.post(route('/v1/assets'), async (request, reply) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, requestAccountId(request));
  return withAccount(user, account, async () => {
    const loggedIn = (await authStatus()).loggedIn;
    if (!loggedIn) return reply.status(409).send({ error: '该即梦账号还没有完成登录' });
    const projectId = await ensureProject(accountHome(user, account).dataDir);
    const uploadDir = path.join(accountHome(user, account).dataDir, 'uploads');
    await fs.mkdir(uploadDir, { recursive: true });
    const assetId = randomUUID();
    let filePath = '';
    let mediaType = 'image';
    let name: string = assetId;

    if (request.isMultipart()) {
      const file = await request.file();
      if (!file) return reply.status(400).send({ error: '请上传文件' });
      const ext = path.extname(file.filename || '') || '';
      filePath = path.join(uploadDir, `${assetId}${ext}`);
      await fs.writeFile(filePath, await file.toBuffer());
      name = file.filename || name;
      if (file.mimetype.startsWith('video/')) mediaType = 'video';
      else if (file.mimetype.startsWith('audio/')) mediaType = 'audio';
    } else {
      const body = z.object({ url: z.string().url(), name: z.string().optional(), accountId: z.string().optional() }).parse(request.body);
      const res = await fetch(body.url, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) return reply.status(400).send({ error: '无法下载素材地址' });
      const contentType = res.headers.get('content-type') || '';
      const ext = contentType.includes('video') ? '.mp4' : contentType.includes('audio') ? '.mp3' : '.png';
      filePath = path.join(uploadDir, `${assetId}${ext}`);
      await fs.writeFile(filePath, Buffer.from(await res.arrayBuffer()));
      name = body.name || name;
      if (contentType.startsWith('video/')) mediaType = 'video';
      else if (contentType.startsWith('audio/')) mediaType = 'audio';
    }

    const resourceId = await uploadFile(projectId, filePath, name);
    const asset: StoredAsset = { assetId, userId: user.id, accountId: account.id, resourceId, projectId, mediaType, filePath };
    await persistAsset(asset);
    return reply.status(201).send({ assetId, accountId: account.id, resourceId, projectId, mediaType });
  });
});

app.post(route('/v1/generations'), async (request, reply) => {
  const user = currentUser(request);
  const body = generationSchema.parse(request.body);
  const ceiling = body.creditCeiling || defaultCeiling();
  if (!ceiling) {
    return reply.status(400).send({ error: '请提供 creditCeiling，或在服务环境中设置 DREAMINA_CREDIT_CEILING' });
  }
  try {
    const references = body.references || [];
    if (body.kind === 'image') assertModeReferences('image', planImageMode(body, references), references);
    if (body.kind === 'video') assertModeReferences('video', planVideoMode(body, references), references);
  } catch (err) {
    return reply.status(400).send({ error: err instanceof Error ? err.message : '生成参数不正确' });
  }
  const account = await requireOwnedAccount(user, body.accountId);
  for (const reference of body.references || []) {
    if (!reference.assetId) continue;
    const asset = assets.get(reference.assetId);
    if (!asset || asset.userId !== user.id) {
      return reply.status(400).send({ error: `素材 ${reference.assetId} 不存在` });
    }
    if (asset.accountId && asset.accountId !== account.id) {
      return reply.status(400).send({ error: '素材属于另一个即梦账号，请在同一个账号下生成' });
    }
  }
  const loggedIn = await withAccount(user, account, async () => (await authStatus()).loggedIn);
  if (!loggedIn) return reply.status(409).send({ error: '该即梦账号还没有完成登录' });

  const now = new Date().toISOString();
  const requestBody: GenerationRequest = body;
  const job: JobRecord = {
    id: randomUUID(),
    userId: user.id,
    accountId: account.id,
    kind: body.kind,
    status: 'queued',
    files: [],
    request: requestBody,
    ceiling,
    createdAt: now,
    updatedAt: now,
  };
  await persistJob(job);
  const task = scheduleJob(job);
  if (body.wait) {
    await task;
    const finished = jobs.get(job.id)!;
    const statusCode = finished.status === 'succeeded' ? 200 : finished.status === 'needs_credit' ? 409 : 502;
    return reply.status(statusCode).send(publicJob(finished));
  }
  void task;
  return reply.status(202).send(publicJob(job));
});

app.get(route('/v1/generations/:id'), async (request, reply) => {
  const user = currentUser(request);
  const job = jobs.get((request.params as { id: string }).id);
  if (!job || job.userId !== user.id) return reply.status(404).send({ error: '任务不存在' });
  return publicJob(job);
});

app.get(route('/v1/generations/:id/files/:index'), async (request, reply) => {
  const user = currentUser(request);
  const params = request.params as { id: string; index: string };
  const job = jobs.get(params.id);
  const file = job?.files.find((item) => item.index === Number(params.index));
  if (!job || job.userId !== user.id || !file) return reply.status(404).send({ error: '文件不存在' });
  const body = await fs.readFile(file.path);
  return reply.type(file.contentType).send(body);
});

await resumeJobs();
const port = Number(envValue('DREAMINA_SERVICE_PORT') || 3010);
const host = envValue('DREAMINA_SERVICE_HOST') || '0.0.0.0';
app.log.info(`业务数据使用 ${dbDriver() === 'mysql' ? 'MySQL' : 'SQLite'}`);
app.log.info(`管理令牌保存在 ${path.join(dataDir, 'admin.token')}，或使用环境变量 DREAMINA_ADMIN_TOKEN`);
await app.listen({ port, host });
