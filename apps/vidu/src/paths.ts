import { envValue } from './env.js';

export interface ServicePaths {
  base: string;
  login: string;
  docs: string;
  admin: string;
  adminApi: string;
  connect: string;
}

export function loadBasePath(name: string): string {
  const raw = envValue(name);
  if (!raw || raw === '/') return '';
  const value = raw.endsWith('/') ? raw.slice(0, -1) : raw;
  if (!/^\/[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error(`${name} 必须留空，或写成 / 开头的单段路径`);
  }
  return value;
}

export function withBase(base: string, route: string): string {
  return base ? `${base}${route}` : route;
}

const PATH_PATTERN = /^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/;

function normalizePath(name: string, fallback: string): string {
  const raw = envValue(name) || fallback;
  const value = raw.endsWith('/') && raw !== '/' ? raw.slice(0, -1) : raw;
  if (!PATH_PATTERN.test(value)) {
    throw new Error(`${name} 必须是以 / 开头的路径，只能包含字母、数字、下划线和短横线`);
  }
  if (
    value === '/health' ||
    value === '/favicon.ico' ||
    value.startsWith('/health/') ||
    value.startsWith('/v1/generations') ||
    value.startsWith('/v1/accounts') ||
    value.startsWith('/v1/auth') ||
    value.startsWith('/v1/assets') ||
    value.startsWith('/v1/models') ||
    value.startsWith('/v1/voices') ||
    value.startsWith('/v1/status')
  ) {
    throw new Error(`${name} 不能占用服务已有接口路径`);
  }
  return value;
}

export function loadPaths(): ServicePaths {
  const base = loadBasePath('VIDU_BASE_PATH');
  const local = {
    login: normalizePath('VIDU_LOGIN_PATH', '/login'),
    docs: normalizePath('VIDU_DOCS_PATH', '/docs'),
    admin: normalizePath('VIDU_ADMIN_PATH', '/admin'),
    adminApi: normalizePath('VIDU_ADMIN_API_PATH', '/v1/admin'),
    connect: normalizePath('VIDU_CONNECT_PATH', '/v1/connect'),
  };
  const paths: ServicePaths = {
    base,
    login: withBase(base, local.login),
    docs: withBase(base, local.docs),
    admin: withBase(base, local.admin),
    adminApi: withBase(base, local.adminApi),
    connect: withBase(base, local.connect),
  };
  const entries = Object.entries(paths).filter(([name]) => name !== 'base');
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [leftName, left] = entries[i]!;
      const [rightName, right] = entries[j]!;
      if (left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)) {
        throw new Error(`路径配置冲突：${leftName}=${left}，${rightName}=${right}`);
      }
    }
  }
  if (paths.login.startsWith('/v1/') || paths.docs.startsWith('/v1/') || paths.admin.startsWith('/v1/')) {
    throw new Error('登录页、文档页和管理页路径不能放在 /v1 下面');
  }
  return paths;
}
