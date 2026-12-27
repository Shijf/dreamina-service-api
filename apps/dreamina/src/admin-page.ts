export function adminPage(adminApiPath: string): string {
  const config = JSON.stringify({ adminApiPath });
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>管理调用方</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "PingFang SC", "Noto Sans SC", sans-serif; color: #1c1917; background: #f5f5f4; }
    main { max-width: 980px; margin: 0 auto; padding: 40px 20px 64px; }
    h1 { margin: 0 0 8px; }
    p { line-height: 1.7; }
    .card { background: #fff; border: 1px solid #e7e5e4; border-radius: 16px; padding: 18px; margin-top: 16px; }
    .muted { color: #78716c; font-size: 14px; }
    .ok { color: #0f766e; }
    .bad { color: #b91c1c; }
    button, input { font: inherit; }
    button { cursor: pointer; border: 0; border-radius: 10px; padding: 8px 12px; background: #1c1917; color: #fff; white-space: nowrap; }
    button.secondary { background: #fff; color: #1c1917; border: 1px solid #d6d3d1; }
    input { padding: 10px 12px; border: 1px solid #d6d3d1; border-radius: 10px; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .row input { flex: 1; min-width: 220px; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .key { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; background: #fafaf9; padding: 12px; border-radius: 10px; margin-top: 10px; }
    .account { border-top: 1px solid #f5f5f4; margin-top: 12px; padding-top: 12px; }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <main>
    <h1>管理调用方</h1>
    <p class="muted">查看即梦登录状态、积分和过期时间。退出即梦登录只清掉服务器上的登录态；停用调用方会让对方的 API Key 立即失效。</p>
    <section class="card" id="gate">
      <label>管理令牌</label>
      <div class="row" style="margin-top:8px">
        <input id="token" type="password" autocomplete="off" />
        <button id="enter">进入</button>
      </div>
    </section>
    <section id="panel" hidden>
      <div class="card">
        <div class="row">
          <input id="name" placeholder="新调用方名称" />
          <button id="create">创建调用方</button>
          <button class="secondary" id="refresh">刷新</button>
        </div>
        <div class="key" id="issued" hidden></div>
      </div>
      <div id="users"></div>
    </section>
    <p class="muted" id="status"></p>
  </main>
  <script>
    const CFG = ${config};
    let token = sessionStorage.getItem('dreaminaAdminToken') || '';
    const timers = {};
    document.getElementById('token').value = token;

    function setStatus(text, bad) {
      const el = document.getElementById('status');
      el.textContent = text || '';
      el.className = bad ? 'bad' : 'muted';
    }
    function escapeHtml(value) {
      return String(value || '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }
    async function call(path, method, body) {
      const res = await fetch(CFG.adminApiPath + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '请求失败');
      return data;
    }
    function showKey(label, apiKey) {
      const el = document.getElementById('issued');
      el.hidden = false;
      el.textContent = label + '：' + apiKey + '（只显示这一次）';
    }
    function accountText(account) {
      if (account.error) return '<span class="bad">' + escapeHtml(account.error) + '</span>';
      if (account.loggedIn) {
        return '<span class="ok">已登录' + (account.displayName ? '：' + escapeHtml(account.displayName) : '') + '</span>' +
          '<div class="muted">积分 ' + escapeHtml(account.availableCredits || '-') +
          (account.expiresAt ? ' · 过期时间 ' + escapeHtml(account.expiresAt) : '') + '</div>';
      }
      if (account.login && account.login.status === 'pending') {
        return '<span class="muted">等待即梦授权</span>';
      }
      return '<span class="bad">未登录或已过期</span>' +
        (account.expiresAt ? '<div class="muted">上次过期时间 ' + escapeHtml(account.expiresAt) + '</div>' : '');
    }
    function render(items) {
      document.getElementById('users').innerHTML = items.map((user) => (
        '<section class="card" data-user="' + escapeHtml(user.id) + '">' +
          '<strong>' + escapeHtml(user.name) + '</strong>' +
          (user.disabled ? ' <span class="bad">已停用</span>' : ' <span class="ok">可用</span>') +
          '<div class="muted">用户 ID：' + escapeHtml(user.id) + ' · Key 前缀 ' + escapeHtml(user.apiKeyPrefix) + '</div>' +
          (user.accounts || []).map((account) => (
            '<div class="account" data-account="' + escapeHtml(account.id) + '">' +
              '<div>' + escapeHtml(account.name) + (account.isDefault ? ' · 默认' : '') + '</div>' +
              accountText(account) +
              (account.login && account.login.status === 'pending' && (account.login.verificationUriComplete || account.login.verificationUri)
                ? '<p><a href="' + escapeHtml(account.login.verificationUriComplete || account.login.verificationUri) + '" target="_blank" rel="noreferrer">打开即梦授权页</a></p>'
                : '') +
              '<div class="actions">' +
                (account.loggedIn
                  ? '<button data-act="relogin">重新登录即梦</button>'
                  : '<button data-act="login">登录即梦</button>') +
                '<button class="secondary" data-act="logout">退出即梦登录</button>' +
              '</div>' +
            '</div>'
          )).join('') +
          '<div class="actions">' +
            '<button class="secondary" data-act="rotate">轮换 API Key</button>' +
            (user.disabled
              ? '<button data-act="enable">重新启用</button>'
              : '<button class="secondary" data-act="disable">停用调用方</button>') +
          '</div>' +
        '</section>'
      )).join('') || '<p class="muted">还没有调用方。</p>';
    }
    async function refresh() {
      const data = await call('/overview', 'GET');
      render(data.items || []);
      setStatus('已更新。');
    }
    document.getElementById('enter').onclick = async () => {
      token = document.getElementById('token').value.trim();
      try {
        sessionStorage.setItem('dreaminaAdminToken', token);
        document.getElementById('gate').hidden = true;
        document.getElementById('panel').hidden = false;
        await refresh();
      } catch (err) {
        document.getElementById('gate').hidden = false;
        document.getElementById('panel').hidden = true;
        setStatus(err.message, true);
      }
    };
    document.getElementById('refresh').onclick = () => refresh().catch((err) => setStatus(err.message, true));
    document.getElementById('create').onclick = async () => {
      try {
        const name = document.getElementById('name').value.trim() || '调用方';
        const created = await call('/users', 'POST', { name });
        document.getElementById('name').value = '';
        showKey('新 API Key', created.apiKey);
        await refresh();
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    document.getElementById('users').onclick = async (event) => {
      const button = event.target.closest('button');
      const userCard = event.target.closest('[data-user]');
      if (!button || !userCard) return;
      const userId = userCard.getAttribute('data-user');
      const accountCard = event.target.closest('[data-account]');
      try {
        if (button.dataset.act === 'rotate') {
          const rotated = await call('/users/' + userId + '/rotate', 'POST', {});
          showKey('新 API Key', rotated.apiKey);
        }
        if (button.dataset.act === 'disable') {
          await call('/users/' + userId + '/disable', 'POST', {});
        }
        if (button.dataset.act === 'enable') {
          const enabled = await call('/users/' + userId + '/enable', 'POST', {});
          showKey('启用后的新 API Key', enabled.apiKey);
        }
        if ((button.dataset.act === 'login' || button.dataset.act === 'relogin') && accountCard) {
          const accountId = accountCard.getAttribute('data-account');
          if (button.dataset.act === 'relogin') {
            await call('/users/' + userId + '/accounts/' + accountId + '/logout', 'POST', {});
          }
          const started = await call('/users/' + userId + '/accounts/' + accountId + '/login', 'POST', {});
          const link = started.verificationUriComplete || started.verificationUri;
          if (link) window.open(link, '_blank', 'noopener');
          if (timers[accountId]) clearInterval(timers[accountId]);
          timers[accountId] = setInterval(async () => {
            try {
              const status = await call('/users/' + userId + '/accounts/' + accountId + '/login', 'GET');
              if (status.status === 'logged_in' || status.status === 'failed' || status.status === 'expired') {
                clearInterval(timers[accountId]);
                await refresh();
                setStatus(status.status === 'logged_in' ? '即梦登录已完成。' : (status.error || '登录没有完成'), status.status !== 'logged_in');
              }
            } catch (err) {
              setStatus(err.message, true);
            }
          }, 2500);
          await refresh();
          setStatus(link ? '请在即梦官方页面完成授权。如果页面没有打开，点账号下面的链接。' : '正在等待即梦授权。');
          return;
        }
        if (button.dataset.act === 'logout' && accountCard) {
          const accountId = accountCard.getAttribute('data-account');
          const result = await call('/users/' + userId + '/accounts/' + accountId + '/logout', 'POST', {});
          if (timers[accountId]) clearInterval(timers[accountId]);
          await refresh();
          setStatus(result.loggedIn ? '即梦登录还在，退出没有完成。' : '已退出即梦登录。现在可以重新登录。', Boolean(result.loggedIn));
          return;
        }
        await refresh();
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    if (token) document.getElementById('enter').click();
  </script>
</body>
</html>`;
}
