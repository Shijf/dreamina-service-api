import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { z } from 'zod';
import { creditStatus, listTtsVoices } from './cli.js';
import {
  MODEL_CATALOG,
  defaultModel,
  planType,
  runGeneration,
  uploadAsset,
  type GenerationRequest,
  type JobRecord,
  type StoredAsset,
} from './generate.js';
import { GenerationQueue } from './queue.js';
import { AccountStore, type AccountRecord } from './accounts.js';
import { UserStore, adminTokenMatches, createApiKey, type UserRecord } from './users.js';
import { dbDriver, loadAssets, loadJobs, openDatabase, saveAsset, saveJob } from './db.js';
import { renderDocsPage } from './docs.js';
import { loginPage } from './login-page.js';
import { adminPage } from './admin-page.js';
import { envValue } from './env.js';
import { loadPaths, withBase } from './paths.js';
import { decryptToken, encryptToken, fingerprintToken, loadTokenKey } from './secret.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const paths = loadPaths();
const route = (value: string) => withBase(paths.base, value);
const dataDir = path.resolve(envValue('VIDU_DATA_DIR') || path.resolve(__dirname, '../.data'));
const jobs = new Map<string, JobRecord>();
const assets = new Map<string, StoredAsset>();
const users = new UserStore();
const accounts = new AccountStore();
const queue = new GenerationQueue(Math.max(1, Number(envValue('VIDU_MAX_CONCURRENCY') || 2) || 2));
const bindStarts = new Map<string, number[]>();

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
  type: z.string().optional(),
  prompt: z.string().min(1),
  model: z.string().regex(/^[A-Za-z0-9._-]+$/).optional(),
  ratio: z.string().optional(),
  resolution: z.string().optional(),
  durationSec: z.number().positive().optional(),
  count: z.number().int().min(1).max(4).optional(),
  voiceId: z.string().optional(),
  transition: z.string().optional(),
  withAudio: z.boolean().optional(),
  references: z.array(referenceSchema).optional(),
  creditCeiling: z.number().int().positive().optional(),
  wait: z.boolean().optional(),
  accountId: z.string().optional(),
});

function defaultCeiling(): number | null {
  const value = Number(envValue('VIDU_CREDIT_CEILING') || '');
  return Number.isInteger(value) && value > 0 ? value : null;
}

function bearerToken(header: string | undefined): string {
  const value = header?.trim() || '';
  if (value.toLowerCase().startsWith('bearer ')) return value.slice(7).trim();
  return '';
}

function accountToken(account: AccountRecord): string {
  if (!account.tokenCipher) throw new Error('该 Vidu 账号还没有绑定 Token');
  return decryptToken(account.tokenCipher);
}

function publicJob(job: JobRecord) {
  return {
    id: job.id,
    accountId: job.accountId,
    kind: job.kind,
    status: job.status,
    model: job.model,
    submitId: job.submitId,
    error: job.error,
    minimumCreditCeiling: job.minimumCreditCeiling,
    files: job.files.map((file) => ({
      index: file.index,
      contentType: file.contentType,
      url: route(`/v1/generations/${job.id}/files/${file.index}`),
    })),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

async function persistJob(job: JobRecord): Promise<void> {
  job.updatedAt = new Date().toISOString();
  jobs.set(job.id, job);
  await saveJob(job);
}

const accountViewCache = new Map<string, { at: number; value: Awaited<ReturnType<typeof readAccountView>> }>();
const ACCOUNT_VIEW_TTL_MS = 20_000;

function forgetAccountView(accountId: string): void {
  accountViewCache.delete(accountId);
}

async function accountView(account: AccountRecord, fresh = false) {
  const cached = accountViewCache.get(account.id);
  const value = !fresh && cached && Date.now() - cached.at < ACCOUNT_VIEW_TTL_MS
    ? cached.value
    : await readAccountView(account);
  if (value !== cached?.value) accountViewCache.set(account.id, { at: Date.now(), value });
  return { ...value, name: account.name, isDefault: account.isDefault };
}

async function readAccountView(account: AccountRecord) {
  let credits = account.credits || null;
  let bound = Boolean(account.tokenCipher);
  let error: string | undefined;
  if (bound) {
    try {
      const status = await creditStatus(accountToken(account));
      credits = status.credits;
      if (account.credits !== credits) {
        account.credits = credits;
        await accounts.save(account);
      }
    } catch (err) {
      error = err instanceof Error ? err.message : '暂时读不到积分';
    }
  }
  return {
    id: account.id,
    name: account.name,
    isDefault: account.isDefault,
    bound,
    credits,
    displayName: account.displayName || null,
    error,
  };
}

async function bindAccount(account: AccountRecord, token: string): Promise<void> {
  const value = token.trim();
  if (value.length < 8) throw new Error('请填写有效的 Vidu Token');
  const status = await creditStatus(value);
  const fingerprint = fingerprintToken(value);
  const existing = accounts.findByFingerprint(fingerprint);
  if (existing && existing.id !== account.id) {
    throw new Error('这个 Vidu Token 已经绑定到其他账号');
  }
  account.tokenCipher = encryptToken(value);
  account.tokenFingerprint = fingerprint;
  account.credits = status.credits;
  await accounts.save(account);
  forgetAccountView(account.id);
}

async function unbindAccount(account: AccountRecord): Promise<void> {
  account.tokenCipher = undefined;
  account.tokenFingerprint = undefined;
  account.credits = undefined;
  await accounts.save(account);
  forgetAccountView(account.id);
}

function requireAccount(user: UserRecord, accountId?: string): AccountRecord {
  const account = accountId ? accounts.get(accountId) : accounts.defaultFor(user.id);
  if (!account || account.userId !== user.id) throw new Error('Vidu 账号不存在');
  return account;
}

async function requireOwnedAccount(user: UserRecord, accountId?: string): Promise<AccountRecord> {
  await accounts.ensureDefault(user);
  return requireAccount(user, accountId);
}

function allowBind(ip: string): boolean {
  const now = Date.now();
  const recent = (bindStarts.get(ip) || []).filter((item) => now - item < 10 * 60 * 1000);
  if (recent.length >= 20) {
    bindStarts.set(ip, recent);
    return false;
  }
  recent.push(now);
  bindStarts.set(ip, recent);
  return true;
}

async function ensureAdminToken(): Promise<string> {
  const configured = envValue('VIDU_ADMIN_TOKEN');
  if (configured) return configured;
  const file = path.join(dataDir, 'admin.token');
  try {
    const saved = (await fs.readFile(file, 'utf8')).trim();
    if (saved) return saved;
  } catch {
    // 还没有管理令牌
  }
  const created = `vadm_${randomUUID().replaceAll('-', '')}`;
  await fs.writeFile(file, created, { mode: 0o600 });
  return created;
}

async function scheduleJob(job: JobRecord): Promise<void> {
  await queue.enqueue(job.userId, async () => {
    const user = users.get(job.userId);
    const account = job.accountId ? accounts.get(job.accountId) : undefined;
    if (!user || !account || !job.request || !job.ceiling) {
      job.status = 'failed';
      job.error = '任务缺少调用方或账号';
      await persistJob(job);
      return;
    }
    job.status = 'running';
    job.error = undefined;
    await persistJob(job);
    try {
      const files = await runGeneration({
        token: accountToken(account),
        job,
        request: job.request,
        ceiling: job.ceiling,
        assets,
        outputDir: path.join(dataDir, 'jobs', job.id),
        onSubmit: async (taskId, model) => {
          job.submitId = taskId;
          job.model = model;
          await persistJob(job);
        },
      });
      job.files = files;
      job.status = 'succeeded';
      await persistJob(job);
    } catch (err) {
      const failure = err as Error & { needsCredit?: boolean; minimum?: number };
      job.status = failure.needsCredit ? 'needs_credit' : 'failed';
      job.error = failure.message || '生成失败';
      job.minimumCreditCeiling = failure.minimum;
      await persistJob(job);
    }
  });
}

async function resumeJobs(): Promise<void> {
  for (const job of jobs.values()) {
    if (job.status === 'queued' || job.status === 'running') {
      if (!job.submitId) {
        job.status = 'failed';
        job.error = '服务重启前任务还没有提交，请重新提交';
        await persistJob(job);
        continue;
      }
      void scheduleJob(job);
    }
  }
}

const app = Fastify({ logger: true });
app.setErrorHandler((error, _request, reply) => {
  if (error instanceof z.ZodError) {
    return reply.status(400).send({ error: error.issues[0]?.message || '请求参数无效' });
  }
  const message = error instanceof Error ? error.message : '服务内部错误';
  if (message === 'Vidu 账号不存在') return reply.status(404).send({ error: message });
  if (message.includes('还没有绑定') || message.includes('已经绑定')) return reply.status(409).send({ error: message });
  if (message.includes('Token') || message.includes('积分')) return reply.status(400).send({ error: message });
  return reply.status(500).send({ error: message });
});
await app.register(cors, { origin: true });
await app.register(multipart, { limits: { fileSize: 80 * 1024 * 1024 } });

await fs.mkdir(dataDir, { recursive: true });
await loadTokenKey(dataDir);
await openDatabase(dataDir);
await users.load();
await accounts.load();
for (const job of await loadJobs()) jobs.set(job.id, job);
for (const asset of await loadAssets()) assets.set(asset.assetId, asset);

const adminToken = await ensureAdminToken();
const bootstrapKey = envValue('VIDU_SERVICE_TOKEN');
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
    url.startsWith(`${paths.connect}/`) ||
    url === route('/v1/models')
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

app.get('/health', async () => ({ ok: true, service: 'vidu', db: dbDriver() }));
if (paths.base) app.get(route('/health'), async () => ({ ok: true, service: 'vidu', db: dbDriver() }));
app.get(paths.login, async (_request, reply) => reply.type('text/html; charset=utf-8').send(loginPage({ docsPath: paths.docs, connectPath: paths.connect, apiBase: paths.base })));
app.get(paths.admin, async (_request, reply) => reply.type('text/html; charset=utf-8').send(adminPage(paths.adminApi)));
app.get(paths.base || '/', async (_request, reply) => reply.redirect(paths.docs));
if (paths.base) app.get(`${paths.base}/`, async (_request, reply) => reply.redirect(paths.docs));
app.get(paths.docs, async (_request, reply) => reply.type('text/html; charset=utf-8').send(await renderDocsPage(paths)));
app.get(`${paths.docs}/`, async (_request, reply) => reply.redirect(paths.docs));
app.get('/favicon.ico', async (_request, reply) => reply.status(204).send());

app.post(`${paths.connect}/bind`, async (request, reply) => {
  if (!allowBind(request.ip)) return reply.status(429).send({ error: '绑定请求太频繁，请稍后再试' });
  const body = z.object({ token: z.string().min(1, '请填写 Vidu Token'), name: z.string().optional() }).parse(request.body);
  if (body.token.trim().length < 8) return reply.status(400).send({ error: '请填写有效的 Vidu Token' });
  const fingerprint = fingerprintToken(body.token.trim());
  const existing = accounts.findByFingerprint(fingerprint);
  if (existing) {
    const user = users.get(existing.userId);
    if (!user || user.disabled) return reply.status(409).send({ error: '这个调用方已停用' });
    await bindAccount(existing, body.token);
    const issued = await users.addKey(user.id);
    if (!issued) return reply.status(409).send({ error: '这个调用方已停用' });
    return {
      needsKey: false,
      userId: user.id,
      accountId: existing.id,
      apiKey: issued.apiKey,
      credits: existing.credits || null,
    };
  }
  await creditStatus(body.token.trim());
  const created = await users.create(body.name?.trim() || 'Vidu 用户', createApiKey());
  const account = await accounts.ensureDefault(created.user);
  await bindAccount(account, body.token);
  return reply.status(201).send({
    needsKey: false,
    userId: created.user.id,
    accountId: account.id,
    apiKey: created.apiKey,
    credits: account.credits || null,
  });
});

app.get(`${paths.adminApi}/overview`, async (request) => {
  const fresh = String((request.query as { refresh?: string }).refresh || '') === '1';
  const items = await Promise.all(users.list().map(async (user) => {
    const record = users.get(user.id);
    let accountItems: unknown[] = [];
    if (record) {
      await accounts.ensureDefault(record);
      accountItems = await Promise.all(accounts.listByUser(user.id).map((account) => accountView(account, fresh)));
    }
    return { ...user, accounts: accountItems };
  }));
  return { items };
});

app.post(`${paths.adminApi}/users`, async (request, reply) => {
  const body = z.object({ name: z.string().min(1) }).parse(request.body);
  const created = await users.create(body.name);
  const account = await accounts.ensureDefault(created.user);
  return reply.status(201).send({ id: created.user.id, name: created.user.name, apiKey: created.apiKey, apiKeyPrefix: created.user.apiKeyPrefix, accountId: account.id });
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

app.post(`${paths.adminApi}/users/:id/accounts/:accountId/bind`, async (request, reply) => {
  const params = request.params as { id: string; accountId: string };
  const user = users.get(params.id);
  const account = accounts.get(params.accountId);
  if (!user || !account || account.userId !== user.id) return reply.status(404).send({ error: 'Vidu 账号不存在' });
  const body = z.object({ token: z.string().min(1, '请填写 Vidu Token') }).parse(request.body);
  await bindAccount(account, body.token);
  return accountView(account);
});

app.post(`${paths.adminApi}/users/:id/accounts/:accountId/unbind`, async (request, reply) => {
  const params = request.params as { id: string; accountId: string };
  const user = users.get(params.id);
  const account = accounts.get(params.accountId);
  if (!user || !account || account.userId !== user.id) return reply.status(404).send({ error: 'Vidu 账号不存在' });
  await unbindAccount(account);
  return { ok: true, bound: false };
});

app.get(route('/v1/accounts'), async (request) => {
  const user = currentUser(request);
  await accounts.ensureDefault(user);
  const fresh = String((request.query as { refresh?: string }).refresh || '') === '1';
  const items = await Promise.all(accounts.listByUser(user.id).map((account) => accountView(account, fresh)));
  return { items };
});

app.post(route('/v1/accounts'), async (request, reply) => {
  const user = currentUser(request);
  const body = z.object({ name: z.string().min(1) }).parse(request.body);
  await accounts.ensureDefault(user);
  const account = await accounts.create(user, body.name);
  return reply.status(201).send(await accountView(account));
});

app.post(route('/v1/accounts/:id/default'), async (request, reply) => {
  const user = currentUser(request);
  const account = await accounts.setDefault(user.id, (request.params as { id: string }).id);
  if (!account) return reply.status(404).send({ error: 'Vidu 账号不存在' });
  return accountView(account);
});

app.post(route('/v1/accounts/:id/bind'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, (request.params as { id: string }).id);
  const body = z.object({ token: z.string().min(1, '请填写 Vidu Token') }).parse(request.body);
  await bindAccount(account, body.token);
  return accountView(account);
});

app.post(route('/v1/accounts/:id/unbind'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, (request.params as { id: string }).id);
  await unbindAccount(account);
  return { ok: true, bound: false };
});

app.get(route('/v1/status'), async (request) => {
  const user = currentUser(request);
  const query = request.query as { accountId?: string };
  const account = await requireOwnedAccount(user, query.accountId);
  return { userId: user.id, userName: user.name, accountId: account.id, ...(await accountView(account)), creditCeiling: defaultCeiling() };
});

app.post(route('/v1/auth/bind'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user);
  const body = z.object({ token: z.string().min(1, '请填写 Vidu Token') }).parse(request.body);
  await bindAccount(account, body.token);
  return accountView(account);
});

app.post(route('/v1/auth/unbind'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user);
  await unbindAccount(account);
  return { ok: true, bound: false };
});

app.get(route('/v1/models'), async (request, reply) => {
  const type = (request.query as { type?: string }).type;
  if (type !== 'image' && type !== 'video' && type !== 'audio') {
    return reply.status(400).send({ error: 'type 必须是 image、video 或 audio' });
  }
  return { type, items: MODEL_CATALOG[type] };
});

app.get(route('/v1/voices'), async (request) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, (request.query as { accountId?: string }).accountId);
  return listTtsVoices(accountToken(account));
});

app.post(route('/v1/assets'), async (request, reply) => {
  const user = currentUser(request);
  const account = await requireOwnedAccount(user, (request.query as { accountId?: string }).accountId);
  if (!request.isMultipart()) return reply.status(400).send({ error: '请上传文件' });
  const file = await request.file();
  if (!file) return reply.status(400).send({ error: '请上传文件' });
  const assetId = randomUUID();
  const uploadDir = path.join(dataDir, 'users', user.id, 'uploads');
  await fs.mkdir(uploadDir, { recursive: true });
  const ext = path.extname(file.filename || '') || '';
  const filePath = path.join(uploadDir, `${assetId}${ext}`);
  await fs.writeFile(filePath, await file.toBuffer());
  const mediaType = file.mimetype.startsWith('video/') ? 'video' : file.mimetype.startsWith('audio/') ? 'audio' : 'image';
  const resourceId = await uploadAsset(accountToken(account), filePath);
  const asset: StoredAsset = { assetId, userId: user.id, accountId: account.id, resourceId, mediaType, filePath };
  assets.set(assetId, asset);
  await saveAsset(asset);
  return reply.status(201).send({ assetId, accountId: account.id, resourceId, mediaType });
});

app.post(route('/v1/generations'), async (request, reply) => {
  const user = currentUser(request);
  const body = generationSchema.parse(request.body);
  const ceiling = body.creditCeiling || defaultCeiling();
  if (!ceiling) return reply.status(400).send({ error: '请提供 creditCeiling，或在服务环境中设置 VIDU_CREDIT_CEILING' });
  const account = await requireOwnedAccount(user, body.accountId);
  if (!account.tokenCipher) return reply.status(409).send({ error: '该 Vidu 账号还没有绑定 Token' });
  for (const reference of body.references || []) {
    if (!reference.assetId) continue;
    const asset = assets.get(reference.assetId);
    if (!asset || asset.userId !== user.id) return reply.status(400).send({ error: `素材 ${reference.assetId} 不存在` });
    if (asset.accountId && asset.accountId !== account.id) return reply.status(400).send({ error: '素材属于另一个 Vidu 账号，请在同一个账号下生成' });
  }
  const type = planType(body);
  const model = defaultModel(body, type);
  const now = new Date().toISOString();
  const job: JobRecord = {
    id: randomUUID(),
    userId: user.id,
    accountId: account.id,
    kind: body.kind,
    status: 'queued',
    model,
    files: [],
    request: body as GenerationRequest,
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
const port = Number(envValue('VIDU_SERVICE_PORT') || 3011);
const host = envValue('VIDU_SERVICE_HOST') || '0.0.0.0';
app.log.info(`业务数据使用 ${dbDriver() === 'mysql' ? 'MySQL' : 'SQLite'}`);
app.log.info(`管理令牌保存在 ${path.join(dataDir, 'admin.token')}，或使用环境变量 VIDU_ADMIN_TOKEN`);
await app.listen({ port, host });
