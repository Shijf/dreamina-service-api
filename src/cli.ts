import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { envValue } from './env.js';

const execFileAsync = promisify(execFile);

export interface CliSession {
  profile: string;
  homeDir: string;
  stateDir: string;
}

export const cliSession = new AsyncLocalStorage<CliSession>();

export interface CliEnvelope {
  ok?: boolean;
  data?: Record<string, unknown>;
  error?: { code?: number; message?: string; diagnostics?: Array<{ detail?: string }> };
  creditConfirmation?: { minimumCreditCeiling?: number };
  partialData?: unknown;
}

export class DreaminaCliError extends Error {
  exitCode: number;
  envelope: CliEnvelope | null;

  constructor(message: string, exitCode: number, envelope: CliEnvelope | null) {
    super(message);
    this.exitCode = exitCode;
    this.envelope = envelope;
  }
}

function cliBin(): string {
  const configured = envValue('DREAMINA_CANVAS_BIN');
  if (configured) return configured;
  const candidates = [
    '/usr/local/bin/dreamina-canvas',
    path.join(os.homedir(), '.local/bin/dreamina-canvas'),
  ];
  for (const candidate of candidates) {
    try {
      if (fsSync.existsSync(candidate)) return candidate;
    } catch {
      // 继续查找下一个候选路径
    }
  }
  return 'dreamina-canvas';
}

function cliEnv(): NodeJS.ProcessEnv {
  const session = cliSession.getStore();
  const localBin = path.join(os.homedir(), '.local/bin');
  const current = process.env.PATH || '';
  const pathValue = current.split(path.delimiter).includes(localBin)
    ? current
    : `${localBin}${path.delimiter}${current}`;
  return {
    ...process.env,
    PATH: pathValue,
    ...(session?.stateDir ? { DREAMINA_CANVAS_STATE_DIR: session.stateDir } : {}),
  };
}

function parseEnvelope(text: string): CliEnvelope | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as CliEnvelope;
  } catch {
    return null;
  }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function diagnosticText(envelope: CliEnvelope | null): string {
  return (
    envelope?.error?.diagnostics
      ?.map((item) => item.detail?.trim())
      .filter((item): item is string => Boolean(item))
      .join('；') || ''
  );
}

export async function runDreamina(args: string[], timeoutMs = 120000): Promise<CliEnvelope> {
  const session = cliSession.getStore();
  const profileArgs = session?.profile ? ['--profile', session.profile] : [];
  try {
    const { stdout, stderr } = await execFileAsync(
      cliBin(),
      [...args, ...profileArgs, '--non-interactive', '--format', 'json'],
      { timeout: timeoutMs, env: cliEnv(), maxBuffer: 16 * 1024 * 1024 }
    );
    const parsed = parseEnvelope(stdout) || parseEnvelope(stderr);
    if (!parsed) throw new Error(`即梦 CLI 没有返回 JSON：${(stdout || stderr).slice(0, 400)}`);
    if (parsed.ok === false) {
      throw new DreaminaCliError(parsed.error?.message || diagnosticText(parsed) || '即梦 CLI 调用失败', 1, parsed);
    }
    return parsed;
  } catch (err) {
    if (err instanceof DreaminaCliError) throw err;
    const failure = err as { stdout?: string; stderr?: string; code?: number | string; message?: string };
    const exitCode = typeof failure.code === 'number' ? failure.code : 1;
    const parsed = parseEnvelope(failure.stdout || '') || parseEnvelope(failure.stderr || '');
    if (exitCode === 11 || parsed?.error?.message === 'Authentication is required.') {
      throw new DreaminaCliError('即梦还没有登录。请先完成该用户的 CLI 登录。', 11, parsed);
    }
    if (exitCode === 10) {
      const minimum = parsed?.creditConfirmation?.minimumCreditCeiling;
      throw new DreaminaCliError(
        minimum
          ? `即梦生成需要确认积分，本次上限至少为 ${minimum}。这次还没有扣费。`
          : '即梦生成需要确认积分。这次还没有扣费。',
        10,
        parsed
      );
    }
    if (failure.message?.includes('ENOENT')) {
      throw new Error('找不到 dreamina-canvas。请先安装即梦画布 CLI。');
    }
    const detail = diagnosticText(parsed);
    const message = parsed?.error?.message || detail || failure.message || '即梦 CLI 调用失败';
    throw new DreaminaCliError(detail && parsed?.error?.message ? `${message}：${detail}` : message, exitCode, parsed);
  }
}

export async function authStatus(): Promise<{ loggedIn: boolean; expiresAt?: string; profile?: string }> {
  const status = await runDreamina(['auth', 'status'], 30000);
  return {
    loggedIn: status.data?.loggedIn === true,
    expiresAt: readString(status.data?.expiresAt) || undefined,
    profile: readString(status.data?.profile) || undefined,
  };
}

export async function accountSummary(): Promise<{ isVip: boolean; availableCredits: string; displayName?: string; userId?: string }> {
  const account = await runDreamina(['auth', 'account'], 30000);
  const rawUserId = account.data?.userId;
  return {
    isVip: account.data?.isVip === true,
    availableCredits: readString(account.data?.availableCredits),
    displayName: readString(account.data?.displayName) || undefined,
    userId: typeof rawUserId === 'number' && Number.isFinite(rawUserId) ? String(rawUserId) : readString(rawUserId) || undefined,
  };
}

export interface LoginChallenge {
  status: string;
  deviceCode?: string;
  userCode?: string;
  verificationUri?: string;
  verificationUriComplete?: string;
  expiresAt?: string;
}

export async function startLogin(): Promise<LoginChallenge> {
  const login = await runDreamina(['auth', 'login', '--no-browser'], 30000);
  const challenge = asRecord(login.data?.challenge);
  return {
    status: readString(login.data?.status) || (login.data?.loggedIn === true ? 'logged_in' : ''),
    deviceCode: readString(challenge?.deviceCode) || undefined,
    userCode: readString(challenge?.userCode) || undefined,
    verificationUri: readString(challenge?.verificationUri) || undefined,
    verificationUriComplete: readString(challenge?.verificationUriComplete) || undefined,
    expiresAt: readString(challenge?.expiresAt) || undefined,
  };
}

export async function waitLogin(deviceCode: string, timeout = '5m'): Promise<{ status: string }> {
  const waited = await runDreamina(['auth', 'wait', '--device-code', deviceCode, '--timeout', timeout], 6 * 60 * 1000);
  return { status: readString(waited.data?.status) || 'logged_in' };
}

export async function logoutCli(): Promise<void> {
  try {
    await runDreamina(['auth', 'logout'], 30000);
  } catch (err) {
    const exitCode = err && typeof err === 'object' && 'exitCode' in err ? Number((err as { exitCode: number }).exitCode) : 1;
    if (exitCode === 11) return;
    const loggedIn = await authStatus().then((status) => status.loggedIn).catch(() => true);
    if (!loggedIn) return;
    throw err;
  }
}

export async function ensureProject(dataDir: string): Promise<string> {
  const configured = envValue('DREAMINA_CANVAS_PROJECT_ID');
  if (configured && !cliSession.getStore()) return configured;

  const file = path.join(dataDir, 'project.json');
  try {
    const saved = JSON.parse(await fs.readFile(file, 'utf8')) as { projectId?: string };
    if (saved.projectId) return saved.projectId;
  } catch {
    // 没有绑定画布时继续查找或新建
  }

  const current = await runDreamina(['canvas', 'current'], 30000);
  const currentId = readString(asRecord(asRecord(current.data?.currentCanvas)?.canvas)?.projectId);
  if (currentId) {
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(file, JSON.stringify({ projectId: currentId }, null, 2));
    return currentId;
  }

  const created = await runDreamina(['canvas', 'create', 'Dreamina Service', '--use'], 60000);
  const projectId = readString(asRecord(created.data?.project)?.projectId);
  if (!projectId) throw new Error('即梦画布创建成功，但没有返回 projectId');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(file, JSON.stringify({ projectId }, null, 2));
  return projectId;
}

export interface ModelFlag {
  flag: string;
  values?: string[];
  min?: number;
  max?: number;
  defaultValue?: string;
}

export interface ModelRefType {
  mediaType: string;
  min?: number;
  max?: number;
}

export interface ModelReferences {
  min?: number;
  max?: number;
  types?: ModelRefType[];
  requireAnyOfTypes?: string[];
}

export interface ModelMode {
  name: string;
  scenario?: string;
  flags: ModelFlag[];
  references?: ModelReferences;
}

export interface ModelItem {
  model: string;
  displayName: string;
  modes: ModelMode[];
}

export async function listModels(type: 'image' | 'video' | 'audio'): Promise<ModelItem[]> {
  const listed = await runDreamina(['model', 'ls', '--type', type], 60000);
  const items = Array.isArray(listed.data?.items) ? listed.data.items : [];
  const models: ModelItem[] = [];
  for (const item of items) {
    const record = asRecord(item);
    const model = readString(record?.model);
    if (!model) continue;
    const modes: ModelMode[] = [];
    if (Array.isArray(record?.modes)) {
      for (const mode of record.modes) {
        const modeRecord = asRecord(mode);
        const name = readString(modeRecord?.name);
        if (!name) continue;
        const flags: ModelFlag[] = [];
        if (Array.isArray(modeRecord?.flags)) {
          for (const flag of modeRecord.flags) {
            const flagRecord = asRecord(flag);
            const flagName = readString(flagRecord?.flag);
            if (!flagName) continue;
            flags.push({
              flag: flagName,
              values: Array.isArray(flagRecord?.values)
                ? flagRecord.values.filter((value): value is string => typeof value === 'string')
                : undefined,
              min: typeof flagRecord?.min === 'number' ? flagRecord.min : undefined,
              max: typeof flagRecord?.max === 'number' ? flagRecord.max : undefined,
              defaultValue: readString(flagRecord?.defaultValue) || undefined,
            });
          }
        }
        modes.push({
          name,
          scenario: readString(modeRecord?.scenario) || undefined,
          flags,
          references: readModelReferences(modeRecord?.references),
        });
      }
    }
    models.push({
      model,
      displayName: readString(record?.displayName) || model,
      modes,
    });
  }
  return models;
}

function readModelReferences(value: unknown): ModelReferences | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const types: ModelRefType[] = [];
  if (Array.isArray(record.types)) {
    for (const item of record.types) {
      const typeRecord = asRecord(item);
      const mediaType = readString(typeRecord?.mediaType);
      if (!mediaType) continue;
      types.push({
        mediaType,
        min: typeof typeRecord?.min === 'number' ? typeRecord.min : undefined,
        max: typeof typeRecord?.max === 'number' ? typeRecord.max : undefined,
      });
    }
  }
  return {
    min: typeof record.min === 'number' ? record.min : undefined,
    max: typeof record.max === 'number' ? record.max : undefined,
    types: types.length > 0 ? types : undefined,
    requireAnyOfTypes: Array.isArray(record.requireAnyOfTypes)
      ? record.requireAnyOfTypes.filter((item): item is string => typeof item === 'string')
      : undefined,
  };
}

export interface VoiceItem {
  voiceId: string;
  voiceName: string;
}

export async function listVoices(model?: string): Promise<VoiceItem[]> {
  const args = ['voice', 'ls'];
  if (model) args.push('--model', model);
  const listed = await runDreamina(args, 60000);
  const voices: VoiceItem[] = [];
  const models = asRecord(listed.data?.models);
  const groups = models ? Object.values(models) : [listed.data];
  for (const group of groups) {
    const items = asRecord(group)?.items;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const record = asRecord(item);
      const voiceId =
        typeof record?.voiceId === 'number' ? String(record.voiceId) : readString(record?.voiceId);
      if (!/^[1-9]\d*$/.test(voiceId)) continue;
      voices.push({ voiceId, voiceName: readString(record?.voiceName) || voiceId });
    }
  }
  return voices;
}

export async function uploadFile(projectId: string, filePath: string, name: string): Promise<string> {
  const uploaded = await runDreamina(
    ['resource', 'upload', '--project-id', projectId, '--file', filePath, '--name', name],
    120000
  );
  const resourceId = readString(uploaded.data?.resourceId);
  if (!resourceId) throw new Error('即梦素材上传后没有返回 resourceId');
  return resourceId;
}

export function resourceIdsFrom(value: unknown): string[] {
  const record = asRecord(value);
  const ids: string[] = [];
  const direct = readString(record?.resourceId);
  if (direct) ids.push(direct);
  const resources = Array.isArray(record?.resources) ? record.resources : [];
  for (const item of resources) {
    const resource = asRecord(item);
    const state = readString(resource?.state).toLowerCase();
    if (state === 'failed' || state === 'rejected') continue;
    const id = readString(resource?.resourceId);
    if (id) ids.push(id);
  }
  return Array.from(new Set(ids));
}

export async function waitForResources(projectId: string, submitId: string, maxWaitMs: number): Promise<string[]> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const remainingMs = deadline - Date.now();
    const timeout = remainingMs > 9 * 60 * 1000 ? '8m' : '2m';
    try {
      const waited = await runDreamina(
        ['operation', 'wait', submitId, '--project-id', projectId, '--timeout', timeout, '--interval', '5s'],
        timeout === '8m' ? 9 * 60 * 1000 : 3 * 60 * 1000
      );
      if (readString(waited.data?.state).toLowerCase() === 'failed') {
        throw new Error('即梦生成失败');
      }
      const ids = resourceIdsFrom(waited.data);
      if (ids.length === 0) throw new Error('即梦任务完成，但没有返回可下载的 resourceId');
      return ids;
    } catch (err) {
      if (err instanceof DreaminaCliError && err.exitCode === 20) continue;
      throw err;
    }
  }
  throw new DreaminaCliError('即梦生成仍在排队或生成中，服务会继续等待同一任务', 20, null);
}

export async function downloadResource(projectId: string, resourceId: string, outputPath: string): Promise<void> {
  await runDreamina(
    ['resource', 'download', resourceId, '--project-id', projectId, '--output', outputPath],
    120000
  );
  const stat = await fs.stat(outputPath);
  if (stat.size < 32) throw new Error('即梦产物下载结果为空');
}
