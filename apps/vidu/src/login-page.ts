export function loginPage(options: { docsPath: string; connectPath: string; apiBase: string }): string {
  const config = JSON.stringify(options);
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>绑定 Vidu</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "PingFang SC", "Noto Sans SC", sans-serif; color: #1c1917; background: #f5f5f4; }
    main { max-width: 720px; margin: 0 auto; padding: 48px 20px 64px; }
    h1 { margin: 0 0 8px; font-size: 32px; }
    p { line-height: 1.7; }
    a { color: #0f766e; }
    .card { background: #fff; border: 1px solid #e7e5e4; border-radius: 16px; padding: 20px; margin-top: 16px; }
    .muted { color: #78716c; font-size: 14px; }
    .ok { color: #0f766e; }
    .bad { color: #b91c1c; }
    button, input { font: inherit; }
    button { cursor: pointer; border: 0; border-radius: 10px; padding: 10px 14px; background: #1c1917; color: #fff; }
    button.secondary { background: #fff; color: #1c1917; border: 1px solid #d6d3d1; }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
    input { width: 100%; padding: 10px 12px; border: 1px solid #d6d3d1; border-radius: 10px; margin: 8px 0 12px; }
    .row { display: flex; gap: 8px; align-items: center; }
    .row input { margin: 0; flex: 1; }
    .key { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; background: #fafaf9; padding: 12px; border-radius: 10px; }
    .account { border-top: 1px solid #f5f5f4; padding-top: 14px; margin-top: 14px; }
    .account:first-child { border-top: 0; padding-top: 0; margin-top: 0; }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <main>
    <h1>绑定 Vidu</h1>
    <p class="muted">Vidu 官方 CLI 使用 Token，没有设备登录。先到 vidu.cn 登录，在头像菜单打开 Vidu Token，再粘贴到这里。Token 只保存在这台服务器上。</p>
    <p><a id="docsLink" href="#">查看接入文档</a></p>

    <section class="card" id="startCard">
      <strong>还没有绑定</strong>
      <p class="muted">首次绑定会自动开通调用身份。同一个 Vidu Token 再次绑定会给当前浏览器一个新的 API Key，原来的 Key 继续有效。</p>
      <label>Vidu Token</label>
      <input id="startToken" type="password" autocomplete="off" />
      <div class="actions">
        <button id="startBind">绑定 Token</button>
        <button class="secondary" id="showKey">我已有 API Key</button>
      </div>
    </section>

    <section class="card" id="keyCard" hidden>
      <strong>请保存 API Key</strong>
      <p class="muted">这个 Key 只显示这一次。服务端只保存摘要，之后无法再查看原文。</p>
      <div class="key" id="apiKeyText"></div>
      <div class="actions">
        <button id="copyKey">复制 API Key</button>
        <button class="secondary" id="enterAfterKey">进入账号</button>
      </div>
    </section>

    <section class="card" id="existingCard" hidden>
      <label>API Key</label>
      <input id="keyInput" type="password" autocomplete="off" />
      <div class="actions">
        <button id="enterKey">进入</button>
        <button class="secondary" id="backStart">返回</button>
      </div>
    </section>

    <section class="card" id="consoleCard" hidden>
      <div id="summary"></div>
      <div class="row" style="margin-top:16px">
        <input id="accountName" placeholder="新 Vidu 账号名称，例如 主号 / 备用号" />
        <button id="addAccount">添加账号</button>
      </div>
      <p class="muted">一个 API Key 可以绑定多个 Vidu 账号。生成时可以指定用哪一个。</p>
      <div id="accounts"></div>
      <div class="actions">
        <button class="secondary" id="leave">离开这个页面</button>
      </div>
    </section>

    <p class="muted" id="status"></p>
  </main>
  <script>
    const CFG = ${config};
    const statusEl = document.getElementById('status');
    let apiKey = sessionStorage.getItem('viduApiKey') || '';
    document.getElementById('docsLink').href = CFG.docsPath;

    function show(id, on) { document.getElementById(id).hidden = !on; }
    function setStatus(text, bad) {
      statusEl.textContent = text || '';
      statusEl.className = bad ? 'bad' : 'muted';
    }
    function escapeHtml(value) {
      return String(value || '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }
    async function request(path, method, body, headers) {
      const res = await fetch(path, {
        method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(headers || {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '请求失败');
      return data;
    }
    function userHeaders() { return { Authorization: 'Bearer ' + apiKey }; }
    function resetHome() {
      ['startCard','keyCard','existingCard','consoleCard'].forEach((id) => show(id, false));
      show('startCard', true);
      setStatus('');
    }
    async function enterConsole() {
      const data = await request(CFG.apiBase + '/v1/accounts', 'GET', null, userHeaders());
      const items = data.items || [];
      show('startCard', false);
      show('keyCard', false);
      show('existingCard', false);
      show('consoleCard', true);
      renderAccounts(items);
      const current = items.find((item) => item.isDefault) || items[0];
      document.getElementById('summary').innerHTML = current
        ? '<strong>' + escapeHtml(current.displayName || current.name) + '</strong>' +
          '<p class="muted">积分 ' + escapeHtml(current.credits || '-') + '</p>'
        : '';
      setStatus(items.some((item) => !item.bound) ? '有账号还没有绑定 Token。' : '已绑定。');
    }
    function renderAccounts(items) {
      document.getElementById('accounts').innerHTML = items.map((item) => (
        '<div class="account" data-id="' + escapeHtml(item.id) + '">' +
          '<strong>' + escapeHtml(item.name) + '</strong>' + (item.isDefault ? ' · 默认账号' : '') +
          '<div class="muted">账号 ID：' + escapeHtml(item.id) + (item.credits ? ' · 积分 ' + escapeHtml(item.credits) : '') + '</div>' +
          '<p>' + (item.bound ? '<span class="ok">已绑定 Token</span>' : '<span class="bad">未绑定</span>') + '</p>' +
          '<input data-token type="password" autocomplete="off" placeholder="粘贴这个账号的 Vidu Token" />' +
          '<div class="actions">' +
            '<button data-act="bind">' + (item.bound ? '重新绑定' : '绑定 Token') + '</button>' +
            '<button class="secondary" data-act="default">设为默认</button>' +
            '<button class="secondary" data-act="unbind">解除绑定</button>' +
          '</div>' +
        '</div>'
      )).join('');
    }

    document.getElementById('startBind').onclick = async () => {
      const token = document.getElementById('startToken').value.trim();
      if (!token) {
        setStatus('请填写 Vidu Token。', true);
        return;
      }
      try {
        const data = await request(CFG.connectPath + '/bind', 'POST', { token });
        document.getElementById('startToken').value = '';
        if (data.needsKey) {
          show('startCard', false);
          show('existingCard', true);
          setStatus('这个 Vidu Token 已经绑定过。请填入原来的 API Key。', true);
          return;
        }
        apiKey = data.apiKey;
        sessionStorage.setItem('viduApiKey', apiKey);
        document.getElementById('apiKeyText').textContent = apiKey;
        show('startCard', false);
        show('keyCard', true);
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    document.getElementById('showKey').onclick = () => {
      show('startCard', false);
      show('existingCard', true);
    };
    document.getElementById('backStart').onclick = resetHome;
    document.getElementById('copyKey').onclick = async () => {
      await navigator.clipboard.writeText(apiKey);
      setStatus('API Key 已复制。');
    };
    document.getElementById('enterAfterKey').onclick = () => enterConsole().catch((err) => setStatus(err.message, true));
    document.getElementById('enterKey').onclick = async () => {
      apiKey = document.getElementById('keyInput').value.trim();
      try {
        sessionStorage.setItem('viduApiKey', apiKey);
        await enterConsole();
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    document.getElementById('addAccount').onclick = async () => {
      try {
        const name = document.getElementById('accountName').value.trim() || 'Vidu 账号';
        await request(CFG.apiBase + '/v1/accounts', 'POST', { name }, userHeaders());
        document.getElementById('accountName').value = '';
        await enterConsole();
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    document.getElementById('accounts').onclick = async (event) => {
      const button = event.target.closest('button');
      const card = event.target.closest('[data-id]');
      if (!button || !card) return;
      const accountId = card.getAttribute('data-id');
      try {
        if (button.dataset.act === 'bind') {
          const token = card.querySelector('[data-token]').value.trim();
          await request(CFG.apiBase + '/v1/accounts/' + accountId + '/bind', 'POST', { token }, userHeaders());
          await enterConsole();
          setStatus('Token 已绑定。');
        }
        if (button.dataset.act === 'default') {
          await request(CFG.apiBase + '/v1/accounts/' + accountId + '/default', 'POST', {}, userHeaders());
          await enterConsole();
        }
        if (button.dataset.act === 'unbind') {
          await request(CFG.apiBase + '/v1/accounts/' + accountId + '/unbind', 'POST', {}, userHeaders());
          await enterConsole();
          setStatus('已解除这个账号的 Token。现在可以重新绑定。');
        }
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    document.getElementById('leave').onclick = () => {
      sessionStorage.removeItem('viduApiKey');
      apiKey = '';
      resetHome();
    };
    if (apiKey) {
      enterConsole().catch(() => {
        sessionStorage.removeItem('viduApiKey');
        apiKey = '';
        resetHome();
      });
    }
  </script>
</body>
</html>`;
}
