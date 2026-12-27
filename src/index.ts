import { randomBytes, randomUUID } from 'node:crypto';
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
import { UserStore, adminTokenMatches, type UserRecord } from './users.js';
import { renderDocsPage } from './docs.js';
import { envValue } from './env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const dataDir = path.resolve(envValue('DREAMINA_DATA_DIR') || path.resolve(__dirname, '../.data'));
const jobs = new Map<string, JobRecord>();
const assets = new Map<string, StoredAsset>();
const users = new UserStore(dataDir);
const queue = new GenerationQueue(Math.max(1, Number(envValue('DREAMINA_MAX_CONCURRENCY') || 2) || 2));

interface LoginSession {
  userId: string;
  status: 'pending' | 'logged_in' | 'failed' | 'expired';
  userCode?: string;
  verificationUri?: string;
  verificationUriComplete?: string;
  expiresAt?: string;
  error?: string;
  deviceCode?: string;
}

const loginSessions = new Map<string, LoginSession>();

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

function userHome(user: UserRecord): { stateDir: string; dataDir: string } {
  const root = path.join(dataDir, 'users', user.id);
  return {
    stateDir: path.join(root, 'state'),
    dataDir: root,
  };
}

function sessionFor(user: UserRecord): CliSession {
  const dirs = userHome(user);
  return {
    profile: user.profile,
    homeDir: process.env.HOME || dirs.dataDir,
    stateDir: dirs.stateDir,
  };
}

async function withUser<T>(user: UserRecord, task: () => Promise<T>): Promise<T> {
  const dirs = userHome(user);
  await fs.mkdir(dirs.stateDir, { recursive: true });
  return cliSession.run(sessionFor(user), task);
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
    queuePosition: job.status === 'queued' ? queue.position(job.userId) : 0,
    files: job.files.map((file) => ({
      index: file.index,
      contentType: file.contentType,
      resourceId: file.resourceId,
      url: `/v1/generations/${job.id}/files/${file.index}`,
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
  await fs.mkdir(path.join(dataDir, 'jobs'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'jobs', `${job.id}.json`), JSON.stringify(job, null, 2));
}

async function loadPersisted(): Promise<void> {
  await fs.mkdir(dataDir, { recursive: true });
  await users.load();
  const jobDir = path.join(dataDir, 'jobs');
  await fs.mkdir(jobDir, { recursive: true });
  for (const name of await fs.readdir(jobDir)) {
    if (!name.endsWith('.json')) continue;
    const job = JSON.parse(await fs.readFile(path.join(jobDir, name), 'utf8')) as JobRecord;
    if (!job.userId) job.userId = 'default';
    jobs.set(job.id, job);
  }
  const assetFile = path.join(dataDir, 'assets.json');
  try {
    const saved = JSON.parse(await fs.readFile(assetFile, 'utf8')) as StoredAsset[];
    for (const asset of saved) {
      if (!asset.userId) asset.userId = 'default';
      assets.set(asset.assetId, asset);
    }
  } catch {
    // 首次启动还没有素材记录
  }
}

async function persistAssets(): Promise<void> {
  await fs.writeFile(path.join(dataDir, 'assets.json'), JSON.stringify(Array.from(assets.values()), null, 2));
}

function userAssets(userId: string): Map<string, StoredAsset> {
  return new Map(Array.from(assets.entries()).filter(([, asset]) => asset.userId === userId));
}

async function executeJob(job: JobRecord): Promise<void> {
  const user = users.get(job.userId);
  if (!user || user.disabled) {
    job.status = 'failed';
    job.error = '用户不存在或已停用';
    await persistJob(job);
    return;
  }
  if (!job.request || !job.ceiling) {
    job.status = 'failed';
    job.error = '任务缺少生成参数';
    await persistJob(job);
    return;
  }

  job.status = 'running';
  await persistJob(job);
  try {
    await withUser(user, async () => {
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
          dataDir: userHome(user).dataDir,
          jobDir: path.join(dataDir, 'outputs', job.id, String(index)),
          assets: userAssets(user.id),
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
  return queue.enqueue(job.userId, () => executeJob(job));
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

async function finishLogin(user: UserRecord, session: LoginSession): Promise<void> {
  if (!session.deviceCode) return;
  try {
    await withUser(user, async () => {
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
  }
}

const loginPage = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>即梦登录</title>
  <style>
    body { font-family: sans-serif; max-width: 560px; margin: 48px auto; padding: 0 16px; color: #1c1917; }
    input, button { font: inherit; padding: 8px 10px; }
    input { width: 100%; box-sizing: border-box; margin: 8px 0 16px; }
    button { cursor: pointer; }
    a { color: #0f766e; }
    .card { border: 1px solid #e7e5e4; border-radius: 12px; padding: 16px; margin-top: 16px; }
  </style>
</head>
<body>
  <h1>即梦 CLI 登录</h1>
  <p>填入你的 API Key。服务会发起官方授权，并自行等待登录完成。</p>
  <p><a href="/docs">查看接入文档</a></p>
  <label>API Key</label>
  <input id="key" type="password" autocomplete="off" />
  <button id="start">开始登录</button>
  <div class="card" id="status">还没有开始。</div>
  <script>
    const statusEl = document.getElementById('status');
    const keyEl = document.getElementById('key');
    let timer = null;
    async function call(path, method) {
      const res = await fetch(path, { method, headers: { Authorization: 'Bearer ' + keyEl.value.trim() } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '请求失败');
      return data;
    }
    function render(data) {
      if (data.status === 'logged_in') {
        statusEl.textContent = '登录已完成，可以开始调用服务。';
        return;
      }
      if (data.status === 'pending') {
        const link = data.verificationUriComplete || data.verificationUri || '';
        statusEl.innerHTML = '请打开授权页完成登录' + (data.userCode ? '，验证码 ' + data.userCode : '') +
          (link ? '<br /><a href="' + link + '" target="_blank" rel="noreferrer">' + link + '</a>' : '') +
          '<br />服务正在等待授权。';
        return;
      }
      statusEl.textContent = data.error || data.status || '等待登录';
    }
    async function poll() {
      try { render(await call('/v1/auth/login', 'GET')); }
      catch (err) { statusEl.textContent = err.message; }
    }
    document.getElementById('start').onclick = async () => {
      try {
        render(await call('/v1/auth/login', 'POST'));
        if (timer) clearInterval(timer);
        timer = setInterval(poll, 3000);
      } catch (err) {
        statusEl.textContent = err.message;
      }
    };
  </script>
</body>
</html>`;

const app = Fastify({ logger: true });
app.setErrorHandler((error, _request, reply) => {
  if (error instanceof z.ZodError) {
    return reply.status(400).send({ error: error.issues[0]?.message || '请求参数无效' });
  }
  const message = error instanceof Error ? error.message : '服务内部错误';
  return reply.status(500).send({ error: message });
});
await app.register(cors, { origin: true });
await app.register(multipart, { limits: { fileSize: 80 * 1024 * 1024 } });

await loadPersisted();
const adminToken = await ensureAdminToken();
const bootstrapKey = envValue('DREAMINA_SERVICE_TOKEN');
if (bootstrapKey) {
  await users.ensureBootstrap('default', bootstrapKey, 'default');
}

app.addHook('onRequest', async (request, reply) => {
  const url = request.url.split('?')[0] || '';
  if (url === '/health' || url === '/login' || url === '/' || url === '/docs' || url === '/docs/' || url === '/favicon.ico') return;
  const token = bearerToken(request.headers.authorization) || String(request.headers['x-api-key'] || '').trim();
  if (url.startsWith('/v1/admin/')) {
    if (!adminTokenMatches(token, adminToken)) {
      return reply.status(401).send({ error: '缺少或错误的管理令牌' });
    }
    return;
  }
  const user = users.findByApiKey(token);
  if (!user) return reply.status(401).send({ error: '缺少或错误的 API Key' });
  (request as { user?: UserRecord }).user = user;
});

function currentUser(request: unknown): UserRecord {
  return (request as { user: UserRecord }).user;
}

app.get('/health', async () => ({ ok: true, service: 'dreamina' }));
app.get('/login', async (_request, reply) => reply.type('text/html; charset=utf-8').send(loginPage));
app.get('/', async (_request, reply) => reply.redirect('/docs'));
app.get('/docs', async (_request, reply) => reply.type('text/html; charset=utf-8').send(await renderDocsPage()));
app.get('/docs/', async (_request, reply) => reply.redirect('/docs'));
app.get('/favicon.ico', async (_request, reply) => reply.status(204).send());

app.get('/v1/admin/users', async () => ({ items: users.list() }));

app.post('/v1/admin/users', async (request, reply) => {
  const body = z.object({ name: z.string().min(1) }).parse(request.body);
  const created = await users.create(body.name);
  return reply.status(201).send({
    id: created.user.id,
    name: created.user.name,
    profile: created.user.profile,
    apiKey: created.apiKey,
    apiKeyPrefix: created.user.apiKeyPrefix,
  });
});

app.post('/v1/admin/users/:id/rotate', async (request, reply) => {
  const rotated = await users.rotate((request.params as { id: string }).id);
  if (!rotated) return reply.status(404).send({ error: '用户不存在' });
  return { id: rotated.user.id, apiKey: rotated.apiKey, apiKeyPrefix: rotated.user.apiKeyPrefix };
});

app.post('/v1/admin/users/:id/disable', async (request, reply) => {
  const user = await users.disable((request.params as { id: string }).id);
  if (!user) return reply.status(404).send({ error: '用户不存在' });
  return { id: user.id, disabled: true };
});

app.get('/v1/status', async (request) => {
  const user = currentUser(request);
  return withUser(user, async () => {
    const auth = await authStatus();
    const account = auth.loggedIn ? await accountSummary() : null;
    return {
      userId: user.id,
      name: user.name,
      loggedIn: auth.loggedIn,
      expiresAt: auth.expiresAt,
      isVip: account?.isVip ?? null,
      availableCredits: account?.availableCredits ?? null,
      displayName: account?.displayName ?? null,
      creditCeiling: defaultCeiling(),
    };
  });
});

app.post('/v1/auth/login', async (request) => {
  const user = currentUser(request);
  return withUser(user, async () => {
    const auth = await authStatus();
    if (auth.loggedIn) {
      loginSessions.set(user.id, { userId: user.id, status: 'logged_in' });
      return publicLogin(loginSessions.get(user.id), true);
    }
    const existing = loginSessions.get(user.id);
    if (existing?.status === 'pending') return publicLogin(existing, false);

    const started = await startLogin();
    if (started.status === 'logged_in' || started.status === 'reused') {
      const session = { userId: user.id, status: 'logged_in' as const };
      loginSessions.set(user.id, session);
      return publicLogin(session, true);
    }
    if (!started.deviceCode || !(started.verificationUriComplete || started.verificationUri)) {
      throw new Error('即梦没有返回可用的登录链接');
    }
    const session: LoginSession = {
      userId: user.id,
      status: 'pending',
      userCode: started.userCode,
      verificationUri: started.verificationUri,
      verificationUriComplete: started.verificationUriComplete,
      expiresAt: started.expiresAt,
      deviceCode: started.deviceCode,
    };
    loginSessions.set(user.id, session);
    void finishLogin(user, session);
    return publicLogin(session, false);
  });
});

app.get('/v1/auth/login', async (request) => {
  const user = currentUser(request);
  const auth = await withUser(user, () => authStatus());
  if (auth.loggedIn) return publicLogin(loginSessions.get(user.id), true);
  return publicLogin(loginSessions.get(user.id), false);
});

app.post('/v1/auth/logout', async (request) => {
  const user = currentUser(request);
  await withUser(user, () => logoutCli());
  loginSessions.delete(user.id);
  return { ok: true };
});

app.get('/v1/models', async (request, reply) => {
  const user = currentUser(request);
  const type = (request.query as { type?: string }).type;
  if (type !== 'image' && type !== 'video' && type !== 'audio') {
    return reply.status(400).send({ error: 'type 必须是 image、video 或 audio' });
  }
  return withUser(user, async () => ({ items: await listModels(type) }));
});

app.get('/v1/voices', async (request) => {
  const user = currentUser(request);
  const model = (request.query as { model?: string }).model;
  return withUser(user, async () => ({ items: await listVoices(model) }));
});

app.post('/v1/assets', async (request, reply) => {
  const user = currentUser(request);
  return withUser(user, async () => {
    const projectId = await ensureProject(userHome(user).dataDir);
    const uploadDir = path.join(userHome(user).dataDir, 'uploads');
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
      const body = z.object({ url: z.string().url(), name: z.string().optional() }).parse(request.body);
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
    const asset: StoredAsset = { assetId, userId: user.id, resourceId, projectId, mediaType, filePath };
    assets.set(assetId, asset);
    await persistAssets();
    return reply.status(201).send({ assetId, resourceId, projectId, mediaType });
  });
});

app.post('/v1/generations', async (request, reply) => {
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
  const loggedIn = await withUser(user, async () => (await authStatus()).loggedIn);
  if (!loggedIn) return reply.status(409).send({ error: '该用户还没有完成即梦 CLI 登录' });

  const now = new Date().toISOString();
  const requestBody: GenerationRequest = body;
  const job: JobRecord = {
    id: randomUUID(),
    userId: user.id,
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

app.get('/v1/generations/:id', async (request, reply) => {
  const user = currentUser(request);
  const job = jobs.get((request.params as { id: string }).id);
  if (!job || job.userId !== user.id) return reply.status(404).send({ error: '任务不存在' });
  return publicJob(job);
});

app.get('/v1/generations/:id/files/:index', async (request, reply) => {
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
app.log.info(`管理令牌保存在 ${path.join(dataDir, 'admin.token')}，或使用环境变量 DREAMINA_ADMIN_TOKEN`);
await app.listen({ port, host });
