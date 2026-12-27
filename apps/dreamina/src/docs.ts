import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServicePaths } from './paths.js';

const docsFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/generation.md');

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderInline(value: string): string {
  const escaped = escapeHtml(value);
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, text: string, href: string) => {
      const safe = href.startsWith('http://') || href.startsWith('https://') || href.startsWith('/') || href.startsWith('#');
      return safe ? `<a href="${href}">${text}</a>` : text;
    });
}

function slugify(value: string): string {
  return value
    .replace(/<[^>]+>/g, '')
    .replace(/`/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-|-$/g, '');
}

function isTableSeparator(line: string): boolean {
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

export function renderMarkdown(markdown: string): { html: string; toc: Array<{ id: string; text: string }> } {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n');
  const html: string[] = [];
  const toc: Array<{ id: string; text: string }> = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] || '';

    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (line.startsWith('```')) {
      const lang = escapeHtml(line.slice(3).trim());
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] || '').startsWith('```')) {
        body.push(lines[index] || '');
        index += 1;
      }
      index += 1;
      html.push(`<pre><code${lang ? ` class="language-${lang}"` : ''}>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }

    if (line.trim().startsWith('|') && isTableSeparator(lines[index + 1] || '')) {
      const headers = splitTableRow(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && (lines[index] || '').trim().startsWith('|')) {
        rows.push(splitTableRow(lines[index] || ''));
        index += 1;
      }
      html.push('<div class="table-wrap"><table><thead><tr>');
      for (const header of headers) html.push(`<th>${renderInline(header)}</th>`);
      html.push('</tr></thead><tbody>');
      for (const row of rows) {
        html.push('<tr>');
        for (const cell of row) html.push(`<td>${renderInline(cell)}</td>`);
        html.push('</tr>');
      }
      html.push('</tbody></table></div>');
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].trim();
      const id = slugify(text) || `section-${toc.length + 1}`;
      if (level === 2) toc.push({ id, text });
      html.push(`<h${level} id="${id}">${renderInline(text)}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      html.push('<ul>');
      while (index < lines.length && /^[-*]\s+/.test(lines[index] || '')) {
        html.push(`<li>${renderInline((lines[index] || '').replace(/^[-*]\s+/, ''))}</li>`);
        index += 1;
      }
      html.push('</ul>');
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      html.push('<ol>');
      while (index < lines.length && /^\d+\.\s+/.test(lines[index] || '')) {
        html.push(`<li>${renderInline((lines[index] || '').replace(/^\d+\.\s+/, ''))}</li>`);
        index += 1;
      }
      html.push('</ol>');
      continue;
    }

    const paragraph: string[] = [line];
    index += 1;
    while (index < lines.length) {
      const next = lines[index] || '';
      if (!next.trim() || next.startsWith('```') || next.startsWith('#') || next.trim().startsWith('|') || /^[-*]\s+/.test(next) || /^\d+\.\s+/.test(next)) {
        break;
      }
      paragraph.push(next);
      index += 1;
    }
    html.push(`<p>${renderInline(paragraph.join(' '))}</p>`);
  }

  return { html: html.join('\n'), toc };
}

export async function renderDocsPage(paths: ServicePaths): Promise<string> {
  const source = await fs.readFile(docsFile, 'utf8');
  const prefixed = paths.base ? source.replaceAll('/v1/', `${paths.base}/v1/`) : source;
  const markdown = prefixed
    .replaceAll(`${paths.base}/v1/admin`, paths.adminApi)
    .replaceAll(`${paths.base}/v1/connect`, paths.connect)
    .replaceAll('/login', paths.login)
    .replaceAll('/docs', paths.docs)
    .replace(/(^|[^A-Za-z0-9_/-])\/admin(?![A-Za-z0-9_/-])/g, `$1${paths.admin}`);
  const rendered = renderMarkdown(markdown);
  const toc = rendered.toc
    .map((item) => `<a href="#${item.id}">${escapeHtml(item.text)}</a>`)
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>即梦服务接入文档</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "PingFang SC", "Noto Sans SC", sans-serif; color: #1c1917; background: #f5f5f4; }
    header { position: sticky; top: 0; z-index: 2; display: flex; justify-content: space-between; gap: 16px; align-items: center; padding: 14px 24px; background: #1c1917; color: #fafaf9; }
    header a { color: #99f6e4; text-decoration: none; }
    header nav { display: flex; gap: 16px; }
    .layout { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 24px; max-width: 1180px; margin: 0 auto; padding: 24px; }
    aside { position: sticky; top: 72px; align-self: start; display: flex; flex-direction: column; gap: 8px; }
    aside a { color: #44403c; text-decoration: none; font-size: 14px; }
    aside a:hover { color: #0f766e; }
    main { background: #fff; border: 1px solid #e7e5e4; border-radius: 16px; padding: 28px 32px 48px; }
    h1, h2, h3 { line-height: 1.3; }
    h1 { margin-top: 0; }
    h2 { margin-top: 36px; padding-top: 8px; border-top: 1px solid #f5f5f4; }
    p, li { line-height: 1.7; }
    a { color: #0f766e; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.92em; background: #f5f5f4; padding: 0.1em 0.35em; border-radius: 4px; }
    pre { overflow: auto; background: #1c1917; color: #fafaf9; padding: 14px 16px; border-radius: 12px; }
    pre code { background: transparent; padding: 0; color: inherit; }
    .table-wrap { overflow: auto; margin: 16px 0; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td { border: 1px solid #e7e5e4; padding: 8px 10px; text-align: left; vertical-align: top; }
    th { background: #fafaf9; }
    @media (max-width: 860px) {
      .layout { grid-template-columns: 1fr; padding: 16px; }
      aside { position: static; flex-direction: row; flex-wrap: wrap; }
      main { padding: 20px 16px 36px; }
    }
  </style>
</head>
<body>
  <header>
    <strong>即梦服务接入文档</strong>
    <nav>
      <a href="${paths.docs}">文档</a>
      <a href="${paths.login}">登录</a>
    </nav>
  </header>
  <div class="layout">
    <aside>${toc}</aside>
    <main>${rendered.html}</main>
  </div>
</body>
</html>`;
}
