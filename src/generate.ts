import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DreaminaCliError,
  accountSummary,
  asRecord,
  downloadResource,
  ensureProject,
  listModels,
  listVoices,
  readString,
  runDreamina,
  uploadFile,
  waitForResources,
  type ModelItem,
  type ModelMode,
} from './cli.js';

export interface GenerationReference {
  kind: 'image' | 'video' | 'audio';
  url?: string;
  assetId?: string;
}

export interface GenerationRequest {
  kind: 'image' | 'video' | 'audio';
  prompt: string;
  model?: string;
  ratio?: string;
  resolution?: string;
  durationSec?: number;
  count?: number;
  voiceId?: string;
  mode?: string;
  scenario?: string;
  references?: GenerationReference[];
  creditCeiling?: number;
}

export interface StoredAsset {
  assetId: string;
  userId: string;
  resourceId: string;
  projectId: string;
  mediaType: string;
  filePath: string;
}

export interface JobFile {
  index: number;
  path: string;
  contentType: string;
  resourceId: string;
}

export interface JobRecord {
  id: string;
  userId: string;
  kind: GenerationRequest['kind'];
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'needs_credit';
  model?: string;
  submitId?: string;
  projectId?: string;
  files: JobFile[];
  error?: string;
  minimumCreditCeiling?: number;
  request?: GenerationRequest;
  ceiling?: number;
  createdAt: string;
  updatedAt: string;
}

function flagOf(mode: ModelMode | undefined, name: string) {
  return mode?.flags.find((item) => item.flag === name);
}

function matchValue(requested: string | undefined, allowed: string[] | undefined, fallback?: string): string | undefined {
  if (!allowed || allowed.length === 0) return requested || fallback;
  if (requested) {
    const exact = allowed.find((item) => item === requested);
    if (exact) return exact;
    const insensitive = allowed.find((item) => item.toLowerCase() === requested.toLowerCase());
    if (insensitive) return insensitive;
  }
  return fallback && allowed.includes(fallback) ? fallback : allowed[0];
}

function pickMode(model: ModelItem, preferred: string | undefined, names: string[]): ModelMode {
  const available = model.modes.filter((mode) => names.includes(mode.name));
  if (preferred) {
    const matched = available.find((mode) => mode.name === preferred);
    if (!matched) throw new Error(`模型 ${model.model} 不支持模式 ${preferred}`);
    return matched;
  }
  const mode = available[0];
  if (!mode) throw new Error(`模型 ${model.model} 不支持本次生成模式`);
  return mode;
}

function defaultModelId(kind: GenerationRequest['kind'], isVip: boolean, models: ModelItem[], mode: string): string {
  const preferred =
    kind === 'image'
      ? isVip
        ? 'seedream_5.5'
        : 'seedream_5.0_lite'
      : kind === 'video'
        ? isVip
          ? 'seedance_2.5'
          : 'seedance_pro_fast'
        : 'seedtts3';
  const preferredModel = models.find((item) => item.model === preferred && item.modes.some((itemMode) => itemMode.name === mode || kind === 'audio'));
  if (preferredModel) return preferredModel.model;
  const fallback = models.find((item) => item.modes.some((itemMode) => itemMode.name === mode || (kind === 'audio' && itemMode.name === 'tts')));
  if (!fallback) throw new Error('当前账号没有可用于本次生成的模型');
  return fallback.model;
}

async function downloadToFile(url: string, dest: string): Promise<void> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`无法下载参考素材：${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength < 32) throw new Error(`参考素材无效：${url}`);
  await fs.writeFile(dest, buf);
}

function extensionFor(kind: GenerationReference['kind'], url?: string): string {
  if (url) {
    try {
      const ext = path.extname(new URL(url).pathname);
      if (ext) return ext;
    } catch {
      // 使用类型默认后缀
    }
  }
  if (kind === 'video') return '.mp4';
  if (kind === 'audio') return '.mp3';
  return '.png';
}

export async function resolveReferences(params: {
  projectId: string;
  references: GenerationReference[];
  assets: Map<string, StoredAsset>;
  tmpDir: string;
}): Promise<string[]> {
  const refs: string[] = [];
  for (const [index, reference] of params.references.entries()) {
    if (reference.assetId) {
      const asset = params.assets.get(reference.assetId);
      if (!asset) throw new Error(`素材 ${reference.assetId} 不存在`);
      refs.push(`res:${asset.resourceId}`);
      continue;
    }
    if (!reference.url) throw new Error('参考素材需要 url 或 assetId');
    const dest = path.join(params.tmpDir, `ref_${index}${extensionFor(reference.kind, reference.url)}`);
    await downloadToFile(reference.url, dest);
    const resourceId = await uploadFile(params.projectId, dest, path.basename(dest));
    refs.push(`res:${resourceId}`);
  }
  return refs;
}

function videoMode(request: GenerationRequest, refs: GenerationReference[]): string {
  if (request.mode) return request.mode;
  const images = refs.filter((item) => item.kind === 'image');
  const others = refs.filter((item) => item.kind !== 'image');
  if (refs.length === 0) return 't2v';
  if (others.length === 0 && images.length <= 2) return 'first_last_frame';
  return 'm2v';
}

function imageMode(refs: GenerationReference[]): string {
  return refs.some((item) => item.kind === 'image') ? 'i2i' : 't2i';
}

export async function runGeneration(params: {
  request: GenerationRequest;
  dataDir: string;
  jobDir: string;
  assets: Map<string, StoredAsset>;
  ceiling: number;
  resume?: { submitId: string; projectId: string; model?: string };
  onSubmitted?: (info: { submitId: string; projectId: string; model: string }) => Promise<void>;
}): Promise<{ model: string; submitId: string; projectId: string; files: JobFile[] }> {
  const kind = params.request.kind;
  const maxWaitMs = 25 * 60 * 1000;
  if (params.resume) {
    const resourceIds = await waitForResources(params.resume.projectId, params.resume.submitId, maxWaitMs);
    return {
      model: params.resume.model || params.request.model || '',
      submitId: params.resume.submitId,
      projectId: params.resume.projectId,
      files: await downloadOutputs(kind, params.resume.projectId, resourceIds, params.jobDir),
    };
  }

  const account = await accountSummary();
  const projectId = await ensureProject(params.dataDir);
  const references = params.request.references || [];
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dreamina-service-'));
  try {
    const refTokens = await resolveReferences({
      projectId,
      references,
      assets: params.assets,
      tmpDir,
    });

    const models = await listModels(kind === 'audio' ? 'audio' : kind);
    const mode =
      kind === 'image'
        ? params.request.mode || imageMode(references)
        : kind === 'video'
          ? videoMode(params.request, references)
          : 'tts';
    const modelId = params.request.model?.trim() || defaultModelId(kind, account.isVip, models, mode);
    const model = models.find((item) => item.model === modelId);
    if (!model) throw new Error(`当前账号没有模型 ${modelId}`);
    const modelMode = pickMode(model, mode, kind === 'audio' ? ['tts'] : [mode]);

    const args = ['node', 'create', kind === 'audio' ? 'audio' : kind, '--mode', mode, '--prompt', params.request.prompt];
    if (kind !== 'audio' || modelId) args.push('--model', modelId);

    if (kind === 'image' || kind === 'video') {
      const ratio = matchValue(params.request.ratio, flagOf(modelMode, '--ratio')?.values, params.request.ratio || '9:16');
      const resolutionFlag = flagOf(modelMode, '--resolution');
      const resolution = matchValue(
        params.request.resolution,
        resolutionFlag?.values,
        resolutionFlag?.defaultValue || (kind === 'image' ? '2K' : '720p')
      );
      if (ratio) args.push('--ratio', ratio);
      if (resolution) args.push('--resolution', resolution);
      args.push('--count', '1');
    }

    if (kind === 'video') {
      const durationFlag = flagOf(modelMode, '--duration');
      const requested = params.request.durationSec || 5;
      const min = durationFlag?.min ?? requested;
      const max = durationFlag?.max ?? requested;
      args.push('--duration', String(Math.max(min, Math.min(requested, max))));
    }

    if (kind === 'audio') {
      const scenarios = model.modes.map((item) => item.scenario).filter((item): item is string => Boolean(item));
      const scenario = params.request.scenario || (references.length > 0 ? 'omni-dubbing' : scenarios.includes('text-reading') ? 'text-reading' : '');
      if (scenario) {
        if (scenarios.length > 0 && !scenarios.includes(scenario)) {
          throw new Error(`模型 ${modelId} 不支持场景 ${scenario}`);
        }
        args.push('--scenario', scenario);
      }
      let voiceId = params.request.voiceId?.trim() || '';
      if (!/^[1-9]\d*$/.test(voiceId)) {
        const voices = await listVoices(modelId);
        voiceId = voices[0]?.voiceId || '';
      }
      if (!voiceId) throw new Error('即梦没有返回可用音色');
      args.push('--voice-id', voiceId);
    }

    for (const ref of refTokens) args.push('--ref', ref);

    const submitted = await runDreamina(
      [...args, '--project-id', projectId, '--run', '--credit-ceiling', String(params.ceiling)],
      180000
    );
    const submitId = readString(asRecord(submitted.data?.submission)?.submitId);
    if (!submitId) throw new Error('即梦任务已提交，但没有返回 submitId');
    await params.onSubmitted?.({ submitId, projectId, model: modelId });
    const resourceIds = await waitForResources(projectId, submitId, maxWaitMs);
    return {
      model: modelId,
      submitId,
      projectId,
      files: await downloadOutputs(kind, projectId, resourceIds, params.jobDir),
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function downloadOutputs(
  kind: GenerationRequest['kind'],
  projectId: string,
  resourceIds: string[],
  jobDir: string
): Promise<JobFile[]> {
  await fs.mkdir(jobDir, { recursive: true });
  const files: JobFile[] = [];
  for (const [index, resourceId] of resourceIds.entries()) {
    const ext = kind === 'video' ? '.mp4' : kind === 'audio' ? '.mp3' : '.png';
    const filePath = path.join(jobDir, `output_${index}${ext}`);
    await downloadResource(projectId, resourceId, filePath);
    files.push({
      index,
      path: filePath,
      contentType: kind === 'video' ? 'video/mp4' : kind === 'audio' ? 'audio/mpeg' : 'image/png',
      resourceId,
    });
  }
  return files;
}

export function creditFailure(err: unknown): { message: string; minimum?: number } | null {
  if (!(err instanceof DreaminaCliError) || err.exitCode !== 10) return null;
  const minimum = err.envelope?.creditConfirmation?.minimumCreditCeiling;
  return {
    message: err.message,
    minimum: typeof minimum === 'number' ? minimum : undefined,
  };
}
