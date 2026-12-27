export const loginPage = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>即梦账号登录</title>
  <style>
    body { font-family: "PingFang SC", sans-serif; max-width: 760px; margin: 40px auto; padding: 0 16px; color: #1c1917; }
    input, button { font: inherit; padding: 8px 10px; }
    input { width: 100%; box-sizing: border-box; margin: 8px 0 12px; }
    button { cursor: pointer; margin-right: 8px; white-space: nowrap; }
    .row input { width: auto; flex: 1; margin: 0; }
    .row button { margin-right: 0; }
    a { color: #0f766e; }
    .card { border: 1px solid #e7e5e4; border-radius: 12px; padding: 16px; margin-top: 16px; }
    .row { display: flex; gap: 8px; align-items: center; }
    .muted { color: #78716c; font-size: 13px; }
    .ok { color: #0f766e; }
    .bad { color: #b91c1c; }
  </style>
</head>
<body>
  <h1>即梦账号登录</h1>
  <p>填入你的 API Key。一个 Key 可以绑定多个即梦账号。授权在即梦官方页面完成，登录态保存在服务器上，之后可以在任意电脑调用生成接口。</p>
  <p><a href="/docs">查看接入文档</a></p>
  <label>API Key</label>
  <input id="key" type="password" autocomplete="off" />
  <button id="enter">进入账号管理</button>
  <div id="console" hidden>
    <div class="card">
      <div class="row">
        <input id="accountName" placeholder="新即梦账号名称，例如 主号 / 备用号" />
        <button id="add">添加账号</button>
      </div>
      <p class="muted">每个即梦账号单独登录。生成时可以指定用哪一个账号。</p>
    </div>
    <div id="accounts"></div>
  </div>
  <div class="card" id="status">还没有进入。</div>
  <script>
    const statusEl = document.getElementById('status');
    const keyEl = document.getElementById('key');
    const consoleEl = document.getElementById('console');
    const accountsEl = document.getElementById('accounts');
    const timers = {};
    const saved = sessionStorage.getItem('dreaminaApiKey');
    if (saved) keyEl.value = saved;

    function apiKey() { return keyEl.value.trim(); }
    async function call(path, method, body) {
      const res = await fetch(path, {
        method,
        headers: {
          Authorization: 'Bearer ' + apiKey(),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '请求失败');
      return data;
    }
    function escapeHtml(value) {
      return String(value || '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }
    function loginText(item) {
      if (item.loggedIn) return '<span class="ok">已登录' + (item.displayName ? '：' + escapeHtml(item.displayName) : '') + '</span>';
      if (item.login && item.login.status === 'pending') {
        const link = item.login.verificationUriComplete || item.login.verificationUri || '';
        return '等待授权' + (item.login.userCode ? '，验证码 ' + escapeHtml(item.login.userCode) : '') +
          (link ? '<br /><a href="' + escapeHtml(link) + '" target="_blank" rel="noreferrer">' + escapeHtml(link) + '</a>' : '');
      }
      return '<span class="bad">未登录</span>';
    }
    function renderAccounts(items) {
      accountsEl.innerHTML = items.map((item) => (
        '<div class="card" data-id="' + escapeHtml(item.id) + '">' +
          '<strong>' + escapeHtml(item.name) + '</strong>' + (item.isDefault ? ' · 默认账号' : '') +
          '<div class="muted">账号 ID：' + escapeHtml(item.id) + '</div>' +
          '<p>' + loginText(item) + '</p>' +
          '<button data-act="login">登录这个账号</button>' +
          '<button data-act="default">设为默认</button>' +
          '<button data-act="logout">退出登录</button>' +
        '</div>'
      )).join('');
    }
    async function refresh() {
      const data = await call('/v1/accounts', 'GET');
      renderAccounts(data.items || []);
      statusEl.textContent = '已进入。可以给多个即梦账号分别登录。';
    }
    async function poll(accountId) {
      try {
        const data = await call('/v1/accounts/' + accountId + '/login', 'GET');
        if (data.status === 'logged_in') {
          clearInterval(timers[accountId]);
          await refresh();
          return;
        }
        await refresh();
      } catch (err) {
        statusEl.textContent = err.message;
      }
    }
    document.getElementById('enter').onclick = async () => {
      try {
        sessionStorage.setItem('dreaminaApiKey', apiKey());
        consoleEl.hidden = false;
        await refresh();
      } catch (err) {
        statusEl.textContent = err.message;
      }
    };
    document.getElementById('add').onclick = async () => {
      try {
        const name = document.getElementById('accountName').value.trim() || '即梦账号';
        await call('/v1/accounts', 'POST', { name });
        document.getElementById('accountName').value = '';
        await refresh();
      } catch (err) {
        statusEl.textContent = err.message;
      }
    };
    accountsEl.onclick = async (event) => {
      const button = event.target.closest('button');
      const card = event.target.closest('[data-id]');
      if (!button || !card) return;
      const accountId = card.getAttribute('data-id');
      try {
        if (button.dataset.act === 'login') {
          await call('/v1/accounts/' + accountId + '/login', 'POST');
          if (timers[accountId]) clearInterval(timers[accountId]);
          timers[accountId] = setInterval(() => poll(accountId), 3000);
          await refresh();
        }
        if (button.dataset.act === 'default') {
          await call('/v1/accounts/' + accountId + '/default', 'POST');
          await refresh();
        }
        if (button.dataset.act === 'logout') {
          await call('/v1/accounts/' + accountId + '/logout', 'POST');
          await refresh();
        }
      } catch (err) {
        statusEl.textContent = err.message;
      }
    };
    if (saved) document.getElementById('enter').click();
  </script>
</body>
</html>`;
