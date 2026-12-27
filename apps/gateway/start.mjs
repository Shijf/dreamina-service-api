import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index < 0) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] == null || process.env[key] === '') process.env[key] = value;
  }
}

loadEnv(path.join(root, 'apps/dreamina/.env'));
loadEnv(path.join(root, 'apps/vidu/.env'));

const publicPort = Number(process.env.GATEWAY_PORT || process.env.DREAMINA_SERVICE_PORT || 3010);
const publicHost = process.env.GATEWAY_HOST || '0.0.0.0';
const dreaminaPort = Number(process.env.DREAMINA_INTERNAL_PORT || 13010);
const viduPort = Number(process.env.VIDU_INTERNAL_PORT || 13011);
const viduBase = '/vidu';

function pagePath(name, fallback) {
  const raw = (process.env[name] || fallback).trim() || fallback;
  return raw.endsWith('/') && raw !== '/' ? raw.slice(0, -1) : raw;
}

const dreaminaDocs = pagePath('DREAMINA_DOCS_PATH', '/docs');
const dreaminaLogin = pagePath('DREAMINA_LOGIN_PATH', '/login');
const dreaminaAdmin = pagePath('DREAMINA_ADMIN_PATH', '/admin');
const viduDocs = `${viduBase}${pagePath('VIDU_DOCS_PATH', '/docs')}`;
const viduLogin = `${viduBase}${pagePath('VIDU_LOGIN_PATH', '/login')}`;
const viduAdmin = `${viduBase}${pagePath('VIDU_ADMIN_PATH', '/admin')}`;

const children = [];

function startService(name, cwd, env) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/index.js'], {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'inherit',
  });
  child.on('exit', (code, signal) => {
    console.error(`${name} 已退出`, code ?? signal);
    shutdown(code || 1);
  });
  children.push(child);
  return child;
}

function shutdown(code) {
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

async function waitFor(url) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      // 后端还在启动
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`等待服务超时：${url}`);
}

function proxy(req, res, port) {
  const upstream = http.request(
    {
      hostname: '127.0.0.1',
      port,
      path: req.url,
      method: req.method,
      headers: req.headers,
    },
    (incoming) => {
      res.writeHead(incoming.statusCode || 502, incoming.headers);
      incoming.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '上游服务不可用' }));
  });
  req.pipe(upstream);
}

function landing() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>生成服务</title>
  <style>
    body { margin: 0; font-family: "PingFang SC", "Noto Sans SC", sans-serif; color: #1c1917; background: #f5f5f4; }
    main { max-width: 720px; margin: 0 auto; padding: 48px 20px 64px; }
    h1 { margin: 0 0 8px; font-size: 32px; }
    p { line-height: 1.7; color: #57534e; }
    .card { background: #fff; border: 1px solid #e7e5e4; border-radius: 16px; padding: 20px; margin-top: 16px; }
    a { color: #0f766e; margin-right: 14px; }
  </style>
</head>
<body>
  <main>
    <h1>生成服务</h1>
    <p>即梦和 Vidu 共用这一个地址。即梦接口保持原来的路径，Vidu 接口在 <code>/vidu</code> 下面。登录、绑定和管理页在查询官方状态时需要几秒，页面上会显示进度提示。</p>
    <section class="card">
      <strong>即梦</strong>
      <p><a href="${dreaminaDocs}">文档</a><a href="${dreaminaLogin}">登录</a><a href="${dreaminaAdmin}">管理</a></p>
    </section>
    <section class="card">
      <strong>Vidu</strong>
      <p><a href="${viduDocs}">文档</a><a href="${viduLogin}">绑定</a><a href="${viduAdmin}">管理</a></p>
    </section>
  </main>
</body>
</html>`;
}

startService('dreamina', path.join(root, 'apps/dreamina'), {
  DREAMINA_SERVICE_HOST: '127.0.0.1',
  DREAMINA_SERVICE_PORT: String(dreaminaPort),
  DREAMINA_RESERVED_PREFIX: viduBase,
});
startService('vidu', path.join(root, 'apps/vidu'), {
  VIDU_SERVICE_HOST: '127.0.0.1',
  VIDU_SERVICE_PORT: String(viduPort),
  VIDU_BASE_PATH: viduBase,
});

await waitFor(`http://127.0.0.1:${dreaminaPort}/health`);
await waitFor(`http://127.0.0.1:${viduPort}/health`);

const server = http.createServer(async (req, res) => {
  const url = (req.url || '/').split('?')[0] || '/';
  if (url === '/health') {
    try {
      const [dreamina, vidu] = await Promise.all([
        fetch(`http://127.0.0.1:${dreaminaPort}/health`).then((item) => item.json()),
        fetch(`http://127.0.0.1:${viduPort}/health`).then((item) => item.json()),
      ]);
      const ok = Boolean(dreamina?.ok && vidu?.ok);
      res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok, service: 'cli', dreamina, vidu }));
    } catch {
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, service: 'cli' }));
    }
    return;
  }
  if (url === '/' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(landing());
    return;
  }
  if (url === viduBase || url.startsWith(`${viduBase}/`)) {
    proxy(req, res, viduPort);
    return;
  }
  proxy(req, res, dreaminaPort);
});

server.listen(publicPort, publicHost, () => {
  console.log(`生成服务已启动 http://${publicHost === '0.0.0.0' ? '127.0.0.1' : publicHost}:${publicPort}`);
});
