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
  role?: 'first_frame' | 'last_frame' | 'reference';
}

export interface ResolvedReference {
  kind: GenerationReference['kind'];
  token: string;
  role?: GenerationReference['role'];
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
  accountId?: string;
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
  accountId?: string;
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

function refsFit(mode: ModelMode, refs: GenerationReference[]): boolean {
  const spec = mode.references;
  if (!spec) return true;
  if (spec.min != null && refs.length < spec.min) return false;
  if (spec.max != null && refs.length > spec.max) return false;
  const counts = {
    image: refs.filter((item) => item.kind === 'image').length,
    video: refs.filter((item) => item.kind === 'video').length,
    audio: refs.filter((item) => item.kind === 'audio').length,
  };
  for (const type of spec.types || []) {
    const count = counts[type.mediaType as keyof typeof counts];
    if (typeof count !== 'number') continue;
    if (type.min != null && count < type.min) return false;
    if (type.max != null && count > type.max) return false;
  }
  if (spec.requireAnyOfTypes && spec.requireAnyOfTypes.length > 0) {
    const matched = spec.requireAnyOfTypes.some((mediaType) => {
      const count = counts[mediaType as keyof typeof counts];
      return typeof count === 'number' && count > 0;
    });
    if (!matched) return false;
  }
  return true;
}

function pickMode(model: ModelItem, preferred: string | undefined, names: string[], refs: GenerationReference[] = []): ModelMode {
  const available = model.modes.filter((mode) => names.includes(mode.name) && refsFit(mode, refs));
  if (preferred) {
    const matched = available.find((mode) => mode.name === preferred);
    if (!matched) throw new Error(`模型 ${model.model} 不支持当前素材组合下的 ${preferred === 'm2v' ? '全能参考' : preferred}`);
    return matched;
  }
  const mode = available[0];
  if (!mode) throw new Error(`模型 ${model.model} 不支持本次生成模式`);
  return mode;
}

function modelSupports(model: ModelItem, kind: GenerationRequest['kind'], mode: string, refs: GenerationReference[] = []): boolean {
  return model.modes.some(
    (itemMode) =>
      (itemMode.name === mode || (kind === 'audio' && itemMode.name === 'tts')) && (kind === 'audio' || refsFit(itemMode, refs))
  );
}

function defaultModelId(
  kind: GenerationRequest['kind'],
  isVip: boolean,
  models: ModelItem[],
  mode: string,
  refs: GenerationReference[]
): string {
  const preferred =
    kind === 'image'
      ? isVip
        ? 'seedream_5.5'
        : 'seedream_5.0_lite'
      : kind === 'video'
        ? mode === 'm2v' || (mode === 'first_last_frame' && refs.filter((item) => item.kind === 'image').length === 2)
          ? isVip
            ? 'seedance_2.5'
            : 'seedance_2.0_mini'
          : isVip
            ? 'seedance_2.5'
            : 'seedance_pro_fast'
        : 'seedtts3';
  const preferredModel = models.find((item) => item.model === preferred && modelSupports(item, kind, mode, refs));
  if (preferredModel) return preferredModel.model;
  const fallback = models.find((item) => modelSupports(item, kind, mode, refs));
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
}): Promise<ResolvedReference[]> {
  const refs: ResolvedReference[] = [];
  for (const [index, reference] of params.references.entries()) {
    if (reference.assetId) {
      const asset = params.assets.get(reference.assetId);
      if (!asset) throw new Error(`素材 ${reference.assetId} 不存在`);
      refs.push({ kind: reference.kind, token: `res:${asset.resourceId}`, role: reference.role });
      continue;
    }
    if (!reference.url) throw new Error('参考素材需要 url 或 assetId');
    const dest = path.join(params.tmpDir, `ref_${index}${extensionFor(reference.kind, reference.url)}`);
    await downloadToFile(reference.url, dest);
    const resourceId = await uploadFile(params.projectId, dest, path.basename(dest));
    refs.push({ kind: reference.kind, token: `res:${resourceId}`, role: reference.role });
  }
  return refs;
}

const MODE_ALIASES: Record<string, string> = {
  t2i: 't2i',
  文生图: 't2i',
  i2i: 'i2i',
  图生图: 'i2i',
  图片参考: 'i2i',
  t2v: 't2v',
  文生视频: 't2v',
  first_last_frame: 'first_last_frame',
  首尾帧: 'first_last_frame',
  图生视频: 'first_last_frame',
  i2v: 'first_last_frame',
  'first-last-frame': 'first_last_frame',
  'first-last': 'first_last_frame',
  m2v: 'm2v',
  multi_modal: 'm2v',
  multimodal: 'm2v',
  omni: 'm2v',
  全能参考: 'm2v',
  多模态: 'm2v',
};

export function normalizeMode(mode: string | undefined): string | undefined {
  const value = mode?.trim();
  if (!value) return undefined;
  return MODE_ALIASES[value] || MODE_ALIASES[value.toLowerCase()] || value;
}

export function planVideoMode(request: GenerationRequest, refs: GenerationReference[]): string {
  const explicit = normalizeMode(request.mode);
  if (explicit) return explicit;
  const images = refs.filter((item) => item.kind === 'image');
  const others = refs.filter((item) => item.kind !== 'image');
  if (refs.length === 0) return 't2v';
  if (others.length === 0 && images.length <= 2 && !refs.some((item) => item.role === 'reference')) {
    return 'first_last_frame';
  }
  return 'm2v';
}

export function planImageMode(request: GenerationRequest, refs: GenerationReference[]): string {
  const explicit = normalizeMode(request.mode);
  if (explicit) return explicit;
  return refs.some((item) => item.kind === 'image') ? 'i2i' : 't2i';
}

export function orderVideoReferences(mode: string, refs: GenerationReference[]): GenerationReference[] {
  if (mode !== 'first_last_frame') return refs;
  const first = refs.filter((item) => item.role === 'first_frame');
  const last = refs.filter((item) => item.role === 'last_frame');
  const rest = refs.filter((item) => item.role !== 'first_frame' && item.role !== 'last_frame');
  return [...first, ...rest, ...last];
}

export function assertKnownMode(kind: GenerationRequest['kind'], mode: string): void {
  if (kind === 'image' && mode !== 't2i' && mode !== 'i2i') {
    throw new Error(`图片模式只能是文生图或图生图，当前是 ${mode}`);
  }
  if (kind === 'video' && mode !== 't2v' && mode !== 'first_last_frame' && mode !== 'm2v') {
    throw new Error(`视频模式只能是文生视频、首尾帧或全能参考，当前是 ${mode}`);
  }
}

export function assertModeReferences(kind: GenerationRequest['kind'], mode: string, refs: GenerationReference[]): void {
  assertKnownMode(kind, mode);
  const images = refs.filter((item) => item.kind === 'image');
  const videos = refs.filter((item) => item.kind === 'video');
  const audios = refs.filter((item) => item.kind === 'audio');
  if (kind === 'image') {
    if (videos.length > 0 || audios.length > 0) throw new Error('图片生成只接受图片参考');
    if (mode === 't2i' && images.length > 0) throw new Error('文生图不能携带图片参考，请改用图生图');
    if (mode === 'i2i' && images.length === 0) throw new Error('图生图至少需要一张参考图');
    return;
  }
  if (kind !== 'video') return;
  if (mode === 't2v' && refs.length > 0) throw new Error('文生视频不能携带参考素材');
  if (mode === 'first_last_frame') {
    if (videos.length > 0 || audios.length > 0) throw new Error('首尾帧只接受一张首帧图，或按顺序传入首帧和尾帧');
    if (images.length < 1 || images.length > 2) throw new Error('首尾帧需要 1 到 2 张图片');
  }
  if (mode === 'm2v' && refs.length === 0) throw new Error('全能参考至少需要一份图片、视频或音频');
}

export function rewritePromptMentions(prompt: string, refs: ResolvedReference[]): string {
  if (refs.length === 0) return prompt;
  const tokens = { image: [] as string[], video: [] as string[], audio: [] as string[] };
  for (const ref of refs) tokens[ref.kind].push(ref.token);
  const rewrite = (kind: GenerationReference['kind'], index: number, fallback: string) => {
    const token = tokens[kind][index - 1];
    return token ? `{{${token}}}` : fallback;
  };
  let next = prompt.replace(/@?(图片|视频|声音|音频)(\d+)(?:（第\d+[^）]*）)?/g, (match, label: string, raw: string) => {
    const kind = label === '图片' ? 'image' : label === '视频' ? 'video' : 'audio';
    return rewrite(kind, Number(raw), match);
  });
  const missing = refs.filter((ref) => !next.includes(`{{${ref.token}}}`));
  if (missing.length > 0) {
    const legend = refs
      .map((ref, index) => {
        const sameKindIndex = refs.slice(0, index + 1).filter((item) => item.kind === ref.kind).length;
        const label = ref.kind === 'image' ? '图片' : ref.kind === 'video' ? '视频' : '音频';
        return `${label}${sameKindIndex}={{${ref.token}}}`;
      })
      .join('，');
    next = `${next}\n参考素材：${legend}。`;
  }
  return next;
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
  const requestedReferences = params.request.references || [];
  const plannedMode =
    kind === 'image'
      ? planImageMode(params.request, requestedReferences)
      : kind === 'video'
        ? planVideoMode(params.request, requestedReferences)
        : 'tts';
  if (kind === 'image' || kind === 'video') assertModeReferences(kind, plannedMode, requestedReferences);
  const references = kind === 'video' ? orderVideoReferences(plannedMode, requestedReferences) : requestedReferences;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dreamina-service-'));
  try {
    const resolvedRefs = await resolveReferences({
      projectId,
      references,
      assets: params.assets,
      tmpDir,
    });
    const prompt = rewritePromptMentions(params.request.prompt, resolvedRefs);

    const models = await listModels(kind === 'audio' ? 'audio' : kind);
    const mode = plannedMode;
    const requestedModel = params.request.model?.trim();
    const modelId = requestedModel || defaultModelId(kind, account.isVip, models, mode, references);
    const model = models.find((item) => item.model === modelId);
    if (!model) throw new Error(`当前账号没有模型 ${modelId}`);
    if (!modelSupports(model, kind, mode, references)) {
      throw new Error(`模型 ${modelId} 不支持${mode === 'm2v' ? '全能参考' : mode}，或当前参考素材数量超出该模型限制`);
    }
    const modelMode = pickMode(model, mode, kind === 'audio' ? ['tts'] : [mode], references);

    const args = ['node', 'create', kind === 'audio' ? 'audio' : kind, '--mode', mode, '--prompt', prompt];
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

    for (const ref of resolvedRefs) args.push('--ref', ref.token);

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
