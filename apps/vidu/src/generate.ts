import fs from 'node:fs/promises';
import path from 'node:path';
import { readNumber, readString, runVidu, uploadMedia } from './cli.js';

export interface GenerationReference {
  kind: 'image' | 'video' | 'audio';
  url?: string;
  assetId?: string;
  role?: 'first_frame' | 'last_frame' | 'reference';
}

export interface GenerationRequest {
  kind: 'image' | 'video' | 'audio';
  type?: string;
  prompt: string;
  model?: string;
  ratio?: string;
  resolution?: string;
  durationSec?: number;
  count?: number;
  voiceId?: string;
  transition?: string;
  withAudio?: boolean;
  references?: GenerationReference[];
  creditCeiling?: number;
}

export interface StoredAsset {
  assetId: string;
  userId: string;
  accountId?: string;
  resourceId: string;
  mediaType: string;
  filePath: string;
}

export interface JobFile {
  index: number;
  path: string;
  contentType: string;
}

export interface JobRecord {
  id: string;
  userId: string;
  accountId?: string;
  kind: GenerationRequest['kind'];
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'needs_credit';
  model?: string;
  submitId?: string;
  files: JobFile[];
  error?: string;
  minimumCreditCeiling?: number;
  request?: GenerationRequest;
  ceiling?: number;
  createdAt: string;
  updatedAt: string;
}

export const MODEL_CATALOG = {
  video: [
    { id: '3.2', name: 'Vidu Q3', types: ['text2video', 'img2video', 'headtailimg2video', 'character2video'] },
    { id: '3.4', name: 'Vidu Q4', types: ['img2video', 'character2video'] },
    { id: '3.1', name: 'Vidu 3.1', types: ['text2video', 'img2video', 'headtailimg2video', 'character2video'] },
    { id: '3.1_pro', name: 'Vidu 3.1 Pro', types: ['character2video'] },
    { id: '3.0', name: 'Vidu 3.0', types: ['text2video', 'img2video', 'headtailimg2video', 'character2video'] },
    { id: '3.2_a', name: 'Seedance 2.0', types: ['text2video', 'img2video', 'headtailimg2video', 'character2video'] },
    { id: 'viduq3.1-drama-std', name: 'Seedance 2.5 / Q3.1 Drama', types: ['text2video', 'character2video'] },
    { id: 'viduq2-drama-std', name: 'Wan 3', types: ['text2video', 'img2video', 'headtailimg2video', 'character2video'] },
    { id: 'happywan', name: 'HappyWan', types: ['character2video'] },
  ],
  image: [
    { id: '3.1', name: 'Vidu 图片 3.1', types: ['text2image', 'reference2image'] },
    { id: '3.2_fast_m', name: '图片 3.2 Fast', types: ['text2image', 'reference2image'] },
    { id: '3.2_pro_m', name: '图片 3.2 Pro', types: ['text2image', 'reference2image'] },
    { id: '3.2_image_2', name: 'Image 2', types: ['text2image', 'reference2image'] },
    { id: '3.2_image_2_5_fast', name: 'Image 2.5 Fast', types: ['text2image', 'reference2image'] },
    { id: '3.2_image_2_5_pro', name: 'Image 2.5 Pro', types: ['text2image', 'reference2image'] },
    { id: '3.2_image_2_6_fast', name: 'Image 2.6 Fast', types: ['text2image', 'reference2image'] },
    { id: '3.2_image_2_6_pro', name: 'Image 2.6 Pro', types: ['text2image', 'reference2image'] },
  ],
  audio: [{ id: 'tts', name: '文字转语音', types: ['tts'] }],
};

const DRAMA_MODELS = new Set(['viduq3.1-drama-std', 'viduq2-drama-std', 'happywan']);

export function planType(request: GenerationRequest): string {
  if (request.type) return request.type;
  if (request.kind === 'audio') return 'tts';
  const refs = request.references || [];
  if (request.kind === 'image') return refs.length > 0 ? 'reference2image' : 'text2image';
  const images = refs.filter((item) => item.kind === 'image');
  const hasFirst = images.some((item) => item.role === 'first_frame');
  const hasLast = images.some((item) => item.role === 'last_frame');
  if (hasFirst && hasLast) return 'headtailimg2video';
  if (refs.some((item) => item.kind !== 'image') || refs.length > 1) return 'character2video';
  if (images.length === 1) return 'img2video';
  return 'text2video';
}

export function defaultModel(request: GenerationRequest, type: string): string {
  if (request.model) return request.model;
  if (type === 'tts') return 'tts';
  if (request.kind === 'image') return '3.1';
  if (type === 'character2video' || type === 'img2video') return '3.2';
  return '3.2';
}

function defaultResolution(model: string, kind: GenerationRequest['kind']): string {
  if (kind === 'image') return '1080p';
  return DRAMA_MODELS.has(model) ? '720p' : '1080p';
}

function defaultTransition(type: string, model: string): string | undefined {
  if (type === 'img2video' && model === '3.0') return 'stable';
  if ((type === 'img2video' || type === 'character2video') && (model === '3.1' || model === '3.2')) return 'speed';
  return undefined;
}

function contentTypeFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.json') return 'application/json';
  return 'application/octet-stream';
}

async function listFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(current: string): Promise<void> {
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }> = [];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && !entry.name.startsWith('.')) found.push(full);
    }
  }
  await walk(dir);
  return found.sort();
}

function mediaArg(kind: GenerationReference['kind']): string {
  if (kind === 'video') return '--video';
  if (kind === 'audio') return '--audio';
  return '--image';
}

export async function resolveReference(
  token: string,
  reference: GenerationReference,
  assets: Map<string, StoredAsset>
): Promise<string> {
  if (reference.assetId) {
    const asset = assets.get(reference.assetId);
    if (!asset) throw new Error(`素材 ${reference.assetId} 不存在`);
    return asset.resourceId || asset.filePath;
  }
  if (reference.url) return reference.url;
  throw new Error('参考素材需要 url 或 assetId');
}

function quoteArgs(request: GenerationRequest, type: string, model: string): string[] {
  if (type === 'tts') {
    if (!request.voiceId) throw new Error('文字转语音需要 voiceId');
    return ['task', 'tts-cost', '--text', request.prompt, '--voice-id', request.voiceId];
  }
  const args = ['task', 'cost', '--type', type, '--model-version', model];
  if (request.kind === 'video') args.push('--duration', String(request.durationSec || 5));
  args.push('--resolution', request.resolution || defaultResolution(model, request.kind));
  if (request.ratio) args.push('--aspect-ratio', request.ratio);
  const transition = request.transition || defaultTransition(type, model);
  if (transition) args.push('--transition', transition);
  if (request.count) args.push('--sample-count', String(request.count));
  if (request.withAudio === true) args.push('--with-audio');
  if (request.withAudio === false) args.push('--with-audio=false');
  return args;
}

function submitArgs(request: GenerationRequest, type: string, model: string, refs: Array<{ kind: GenerationReference['kind']; value: string }>): string[] {
  if (type === 'tts') {
    if (!request.voiceId) throw new Error('文字转语音需要 voiceId');
    return ['task', 'tts', '--prompt', request.prompt, '--voice-id', request.voiceId, '--subtitle-enable=false'];
  }
  const args = ['task', 'submit', '--type', type, '--model-version', model, '--prompt', request.prompt];
  if (request.kind === 'video') args.push('--duration', String(request.durationSec || 5));
  args.push('--resolution', request.resolution || defaultResolution(model, request.kind));
  if (request.ratio) args.push('--aspect-ratio', request.ratio);
  const transition = request.transition || defaultTransition(type, model);
  if (transition) args.push('--transition', transition);
  if (request.count) args.push('--sample-count', String(request.count));
  if (request.withAudio === true) args.push('--with-audio');
  if (request.withAudio === false) args.push('--with-audio=false');
  const ordered = type === 'headtailimg2video'
    ? [
        ...refs.filter((item) => item.kind === 'image'),
      ]
    : refs;
  for (const ref of ordered) args.push(mediaArg(ref.kind), ref.value);
  return args;
}

export async function quoteGeneration(token: string, request: GenerationRequest): Promise<{ cost: number; current: number; canSubmit: boolean }> {
  const type = planType(request);
  const model = defaultModel(request, type);
  const result = await runVidu(token, quoteArgs(request, type, model), 60000);
  const cost = readNumber(result.cost_credits);
  const current = readNumber(result.current_credits) ?? 0;
  if (cost == null) throw new Error('Vidu 没有返回本次积分报价');
  return { cost, current, canSubmit: result.can_submit === true };
}

export async function runGeneration(options: {
  token: string;
  job: JobRecord;
  request: GenerationRequest;
  ceiling: number;
  assets: Map<string, StoredAsset>;
  outputDir: string;
  onSubmit: (taskId: string, model: string) => Promise<void>;
}): Promise<JobFile[]> {
  const { token, job, request, ceiling, assets, outputDir, onSubmit } = options;
  const type = planType(request);
  const model = defaultModel(request, type);
  if (!job.submitId) {
    const quote = await quoteGeneration(token, request);
    if (quote.cost > ceiling) {
      const error = new Error(`本次预计消耗 ${quote.cost} 积分，超过上限 ${ceiling}。这次还没有提交生成。`) as Error & { needsCredit?: boolean; minimum?: number };
      error.needsCredit = true;
      error.minimum = quote.cost;
      throw error;
    }
    if (!quote.canSubmit) {
      const error = new Error(`当前积分 ${quote.current}，不足以支付本次 ${quote.cost} 积分。这次还没有提交生成。`) as Error & { needsCredit?: boolean; minimum?: number };
      error.needsCredit = true;
      error.minimum = quote.cost;
      throw error;
    }
    const refs = [];
    for (const reference of request.references || []) {
      refs.push({ kind: reference.kind, value: await resolveReference(token, reference, assets) });
    }
    if (type === 'img2video' && refs.filter((item) => item.kind === 'image').length !== 1) {
      throw new Error('图生视频需要一张图片');
    }
    if (type === 'headtailimg2video' && refs.filter((item) => item.kind === 'image').length !== 2) {
      throw new Error('首尾帧视频需要两张图片');
    }
    const submitted = await runVidu(token, submitArgs(request, type, model, refs), 180000);
    const taskId = readString(submitted.task_id);
    if (!taskId) throw new Error('Vidu 没有返回任务 ID');
    await onSubmit(taskId, model);
    job.submitId = taskId;
    job.model = model;
  }
  await fs.mkdir(outputDir, { recursive: true });
  const waited = await runVidu(token, ['task', 'wait', job.submitId!, '--timeout', '1800', '--output', outputDir], 32 * 60 * 1000);
  const state = readString(waited.state);
  if (state && state !== 'success') {
    throw new Error(readString(waited.err_msg) || `Vidu 任务状态为 ${state}`);
  }
  const files = await listFiles(outputDir);
  if (files.length === 0) throw new Error('Vidu 任务完成了，但没有下载到结果文件');
  return files.map((filePath, index) => ({ index, path: filePath, contentType: contentTypeFor(filePath) }));
}

export async function uploadAsset(token: string, filePath: string): Promise<string> {
  return uploadMedia(token, filePath);
}
