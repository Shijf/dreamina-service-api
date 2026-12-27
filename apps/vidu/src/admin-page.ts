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
    .hint { background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 12px; padding: 12px 14px; margin-top: 16px; }
    button, input { font: inherit; }
    button { cursor: pointer; border: 0; border-radius: 10px; padding: 8px 12px; background: #1c1917; color: #fff; white-space: nowrap; }
    button.secondary { background: #fff; color: #1c1917; border: 1px solid #d6d3d1; }
    button:disabled { opacity: .55; cursor: default; }
    input { padding: 10px 12px; border: 1px solid #d6d3d1; border-radius: 10px; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .row input { flex: 1; min-width: 220px; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .key { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; background: #fafaf9; padding: 12px; border-radius: 10px; margin-top: 10px; }
    .account { border-top: 1px solid #f5f5f4; margin-top: 12px; padding-top: 12px; }
    #status { position: sticky; bottom: 12px; margin-top: 16px; padding: 10px 12px; border-radius: 12px; background: #fff; border: 1px solid #e7e5e4; min-height: 42px; }
    #status:empty { display: none; }
    body.busy button { opacity: .55; cursor: progress; }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <main>
    <h1>管理调用方</h1>
    <p class="muted">查看 Vidu Token 绑定状态和积分。解除绑定只清掉服务器上保存的 Token；停用调用方会让对方的 API Key 立即失效。页面不会显示 Token 原文。</p>
    <div class="hint muted">打开页面和点刷新时，会向 Vidu 查询已绑定账号的积分。点击后下面会出现进度提示，请等它结束，不要连续点同一个按钮。</div>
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
        <p class="muted">刷新会重新查询积分。普通操作完成后会先显示最近一次结果。</p>
        <div class="key" id="issued" hidden></div>
      </div>
      <div id="users"></div>
    </section>
    <p class="muted" id="status"></p>
  </main>
  <script>
    const CFG = ${config};
    let token = sessionStorage.getItem('viduAdminToken') || '';
    let busy = false;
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
    async function withBusy(text, work) {
      if (busy) return;
      busy = true;
      document.body.classList.add('busy');
      setStatus(text);
      try { return await work(); }
      finally { busy = false; document.body.classList.remove('busy'); }
    }
    function showKey(label, apiKey) {
      const el = document.getElementById('issued');
      el.hidden = false;
      el.textContent = label + '：' + apiKey + '（只显示这一次）';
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
              (account.bound
                ? '<span class="ok">已绑定</span><div class="muted">积分 ' + escapeHtml(account.credits || '-') + '</div>'
                : '<span class="bad">未绑定 Token</span>') +
              (account.error ? '<div class="bad">' + escapeHtml(account.error) + '</div>' : '') +
              '<div class="row" style="margin-top:8px"><input data-token type="password" autocomplete="off" placeholder="粘贴 Vidu Token" /></div>' +
              '<div class="actions">' +
                '<button data-act="bind">' + (account.bound ? '重新绑定' : '绑定 Token') + '</button>' +
                '<button class="secondary" data-act="unbind">解除绑定</button>' +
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
    async function refresh(fresh) {
      const data = await call('/overview' + (fresh ? '?refresh=1' : ''), 'GET');
      render(data.items || []);
    }
    document.getElementById('enter').onclick = async () => {
      token = document.getElementById('token').value.trim();
      if (!token) {
        setStatus('请填写管理令牌。', true);
        return;
      }
      try {
        await withBusy('正在查询 Vidu 绑定状态和积分，请稍候…', async () => {
          sessionStorage.setItem('viduAdminToken', token);
          document.getElementById('gate').hidden = true;
          document.getElementById('panel').hidden = false;
          await refresh(false);
          setStatus('已进入管理页。');
        });
      } catch (err) {
        document.getElementById('gate').hidden = false;
        document.getElementById('panel').hidden = true;
        setStatus(err.message, true);
      }
    };
    document.getElementById('refresh').onclick = () => withBusy('正在重新查询 Vidu 积分…', async () => {
      await refresh(true);
      setStatus('已刷新。');
    }).catch((err) => setStatus(err.message, true));
    document.getElementById('create').onclick = async () => {
      try {
        await withBusy('正在创建调用方…', async () => {
          const name = document.getElementById('name').value.trim() || '调用方';
          const created = await call('/users', 'POST', { name });
          document.getElementById('name').value = '';
          showKey('新 API Key', created.apiKey);
          await refresh(false);
          setStatus('调用方已创建。请马上保存新的 API Key。');
        });
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    document.getElementById('users').onclick = async (event) => {
      const button = event.target.closest('button');
      const userCard = event.target.closest('[data-user]');
      if (!button || !userCard || busy) return;
      const userId = userCard.getAttribute('data-user');
      const accountCard = event.target.closest('[data-account]');
      try {
        if (button.dataset.act === 'rotate') {
          await withBusy('正在轮换 API Key…', async () => {
            const rotated = await call('/users/' + userId + '/rotate', 'POST', {});
            showKey('新 API Key', rotated.apiKey);
            await refresh(false);
            setStatus('API Key 已轮换，旧 Key 已失效。请马上保存。');
          });
          return;
        }
        if (button.dataset.act === 'disable') {
          await withBusy('正在停用调用方…', async () => {
            await call('/users/' + userId + '/disable', 'POST', {});
            await refresh(false);
            setStatus('调用方已停用。');
          });
          return;
        }
        if (button.dataset.act === 'enable') {
          await withBusy('正在重新启用调用方…', async () => {
            const enabled = await call('/users/' + userId + '/enable', 'POST', {});
            showKey('启用后的新 API Key', enabled.apiKey);
            await refresh(false);
            setStatus('调用方已重新启用。请马上保存新的 API Key。');
          });
          return;
        }
        if (button.dataset.act === 'bind' && accountCard) {
          const accountId = accountCard.getAttribute('data-account');
          const value = accountCard.querySelector('[data-token]').value.trim();
          if (!value) {
            setStatus('请先粘贴 Vidu Token。', true);
            return;
          }
          await withBusy('正在校验并绑定 Token，请稍候…', async () => {
            await call('/users/' + userId + '/accounts/' + accountId + '/bind', 'POST', { token: value });
            await refresh(false);
            setStatus('Token 已绑定。');
          });
          return;
        }
        if (button.dataset.act === 'unbind' && accountCard) {
          await withBusy('正在解除绑定…', async () => {
            await call('/users/' + userId + '/accounts/' + accountCard.getAttribute('data-account') + '/unbind', 'POST', {});
            await refresh(false);
            setStatus('已解除绑定。现在可以重新绑定 Token。');
          });
        }
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    if (token) document.getElementById('enter').click();
  </script>
</body>
</html>`;
}
