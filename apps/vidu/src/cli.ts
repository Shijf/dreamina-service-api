import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { envValue } from './env.js';

const execFileAsync = promisify(execFile);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export class ViduCliError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export interface CliEnvelope {
  ok?: boolean;
  error?: { message?: string; type?: string; http_status?: number };
  [key: string]: unknown;
}

function cliBin(): string {
  const configured = envValue('VIDU_CLI_BIN');
  if (configured) return configured;
  const candidates = [
    path.join(rootDir, 'node_modules', '.bin', 'vidu-cli'),
    path.join(rootDir, '..', '..', 'node_modules', '.bin', 'vidu-cli'),
    path.join(rootDir, '..', '..', 'node_modules', '.pnpm', 'node_modules', '.bin', 'vidu-cli'),
  ];
  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) return candidate;
  }
  return 'vidu-cli';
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
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function readString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

export function readNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function redact(message: string, token: string): string {
  return token ? message.split(token).join('[token]') : message;
}

function cliMessage(parsed: CliEnvelope | null, fallback: string, token: string): string {
  const raw = parsed?.error?.message?.trim() || '';
  if (raw) return redact(raw, token);
  if (parsed?.error?.type === 'http_error' || parsed?.error?.http_status === 401 || parsed?.error?.http_status === 403) {
    return 'Vidu Token 无效或已失效';
  }
  if (fallback.includes('VIDU_TOKEN not set')) return '还没有绑定 Vidu Token';
  if (fallback.startsWith('Command failed:')) return 'Vidu CLI 调用失败';
  return redact(fallback || 'Vidu CLI 调用失败', token);
}

export async function runVidu(token: string, args: string[], timeoutMs = 120000): Promise<Record<string, unknown>> {
  const env = {
    ...process.env,
    VIDU_TOKEN: token,
    VIDU_BASE_URL: envValue('VIDU_BASE_URL') || 'https://service.vidu.cn',
  };
  try {
    const { stdout, stderr } = await execFileAsync(cliBin(), [...args, '--format', 'json'], {
      timeout: timeoutMs,
      env,
      maxBuffer: 16 * 1024 * 1024,
    });
    const parsed = parseEnvelope(stdout) || parseEnvelope(stderr);
    if (!parsed) throw new ViduCliError(`Vidu CLI 没有返回 JSON：${redact((stdout || stderr).slice(0, 300), token)}`);
    if (parsed.ok === false) {
      throw new ViduCliError(cliMessage(parsed, 'Vidu CLI 调用失败', token));
    }
    const data = asRecord(parsed.data);
    return data ? { ...parsed, ...data } : parsed;
  } catch (err) {
    if (err instanceof ViduCliError) throw err;
    const failure = err as { stdout?: string; stderr?: string; message?: string; code?: string };
    if (failure.code === 'ENOENT') throw new ViduCliError('找不到 vidu-cli。请先安装官方 Vidu CLI。');
    const parsed = parseEnvelope(failure.stdout || '') || parseEnvelope(failure.stderr || '');
    throw new ViduCliError(cliMessage(parsed, failure.message || 'Vidu CLI 调用失败', token));
  }
}

export async function creditStatus(token: string): Promise<{ credits: string }> {
  const result = await runVidu(token, ['quota', 'credit'], 30000);
  const credits = readNumber(result.credits) ?? readNumber(result.current_credits);
  if (credits == null) throw new ViduCliError('Vidu 没有返回积分余额，Token 可能无效');
  return { credits: String(credits) };
}

export async function uploadMedia(token: string, filePath: string): Promise<string> {
  const result = await runVidu(token, ['upload', filePath], 180000);
  const uri = readString(result.ssupload_uri);
  if (!uri) throw new ViduCliError('Vidu 上传没有返回素材地址');
  return uri;
}

export async function listTtsVoices(token: string): Promise<unknown> {
  return runVidu(token, ['task', 'tts-voices'], 30000);
}
