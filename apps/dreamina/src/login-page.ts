export function loginPage(options: { docsPath: string; connectPath: string; returnUrl: string; apiBase: string }): string {
  const config = JSON.stringify(options);
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>登录即梦</title>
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
    .warn { background: #fff7ed; border-color: #fdba74; }
    .hint { background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 12px; padding: 12px 14px; margin-top: 16px; }
    button, input { font: inherit; }
    button { cursor: pointer; border: 0; border-radius: 10px; padding: 10px 14px; background: #1c1917; color: #fff; }
    button.secondary { background: #fff; color: #1c1917; border: 1px solid #d6d3d1; }
    button:disabled { opacity: .55; cursor: default; }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
    input { width: 100%; padding: 10px 12px; border: 1px solid #d6d3d1; border-radius: 10px; margin: 8px 0 12px; }
    .row { display: flex; gap: 8px; align-items: center; }
    .row input { margin: 0; flex: 1; }
    .key { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; background: #fafaf9; padding: 12px; border-radius: 10px; }
    .account { border-top: 1px solid #f5f5f4; padding-top: 14px; margin-top: 14px; }
    .account:first-child { border-top: 0; padding-top: 0; margin-top: 0; }
    #status { position: sticky; bottom: 12px; margin-top: 16px; padding: 10px 12px; border-radius: 12px; background: #fff; border: 1px solid #e7e5e4; min-height: 42px; }
    #status:empty { display: none; }
    body.busy button:not(#cancelWait) { opacity: .55; cursor: progress; }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <main>
    <h1>登录即梦</h1>
    <p class="muted">点一次按钮，在即梦官方页面完成授权。登录态保存在这台服务器上，之后用 API Key 调用生成即可。</p>
    <p><a id="docsLink" href="#">查看接入文档</a></p>
    <div class="hint muted">登录、退出和刷新都会向即梦查询当前状态，第一次通常要等几秒。点击后下面会出现进度提示，请等它结束，不要连续点同一个按钮。</div>

    <section class="card" id="startCard">
      <strong>还没有登录</strong>
      <p class="muted">首次登录会自动开通调用身份。同一个即梦账号可以在多个浏览器登录，每次都会给当前浏览器一个新的 API Key，原来的 Key 继续有效。</p>
      <div class="actions">
        <button id="startLogin">登录即梦</button>
        <button class="secondary" id="showKey">我已有 API Key</button>
      </div>
    </section>

    <section class="card" id="waitCard" hidden>
      <strong>请在即梦官方页面完成授权</strong>
      <p id="waitText" class="muted">正在准备授权链接…</p>
      <p id="userCode" class="muted"></p>
      <div class="actions">
        <a id="authLink" href="#" target="_blank" rel="noreferrer"><button type="button">打开即梦授权页</button></a>
        <button class="secondary" id="cancelWait">返回</button>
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

    <section class="card" id="reissueCard" hidden>
      <strong>这个即梦账号已经开通过</strong>
      <p class="muted">API Key 无法找回。如果你还保存着原来的 Key，可以直接填入。重新发放会让旧 Key 立即失效。</p>
      <div class="actions">
        <button id="reissueKey">重新发放 API Key</button>
        <button class="secondary" id="useOldKey">填入原来的 API Key</button>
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

    <section class="card warn" id="expiredCard" hidden>
      <strong>即梦登录已过期</strong>
      <p class="muted">重新登录不会更换你的 API Key。</p>
      <div class="actions">
        <button id="relogin">重新登录即梦</button>
      </div>
    </section>

    <section class="card" id="consoleCard" hidden>
      <div id="summary"></div>
      <div class="row" style="margin-top:16px">
        <input id="accountName" placeholder="新即梦账号名称，例如 主号 / 备用号" />
        <button id="addAccount">添加账号</button>
      </div>
      <p class="muted">一个 API Key 可以绑定多个即梦账号。生成时可以指定用哪一个。账号状态会先显示最近一次查询结果。</p>
      <div id="accounts"></div>
      <div class="actions">
        <button class="secondary" id="refreshAccounts">刷新状态</button>
        <button class="secondary" id="leave">离开这个页面</button>
      </div>
    </section>

    <p class="muted" id="status"></p>
  </main>
  <script>
    const CFG = ${config};
    const statusEl = document.getElementById('status');
    const timers = {};
    let apiKey = sessionStorage.getItem('dreaminaApiKey') || '';
    let connect = null;
    let pollTimer = null;
    let busy = false;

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
    function secretHeaders() { return { 'X-Connect-Secret': connect.secret }; }
    async function withBusy(text, work) {
      if (busy) return;
      busy = true;
      document.body.classList.add('busy');
      setStatus(text);
      try { return await work(); }
      finally { busy = false; document.body.classList.remove('busy'); }
    }

    function resetHome() {
      ['startCard','waitCard','keyCard','reissueCard','existingCard','expiredCard','consoleCard'].forEach((id) => show(id, false));
      show('startCard', true);
      setStatus('');
    }

    async function startConnect() {
      await withBusy('正在向即梦申请授权链接，请稍候…', async () => {
        show('startCard', false);
        show('existingCard', false);
        show('waitCard', true);
        document.getElementById('waitText').textContent = '正在准备授权链接…';
        const data = await request(CFG.connectPath + '/sessions', 'POST', CFG.returnUrl ? { returnUrl: CFG.returnUrl } : {});
        connect = data;
        const link = data.verificationUriComplete || data.verificationUri || '';
        document.getElementById('authLink').href = link || '#';
        document.getElementById('waitText').textContent = link ? '授权页如果没有自动打开，请点击下面的按钮。' : '没有拿到授权链接。';
        document.getElementById('userCode').textContent = data.userCode ? '验证码：' + data.userCode : '';
        if (link) window.open(link, '_blank', 'noopener');
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = setInterval(pollConnect, 2500);
        setStatus('请在即梦官方页面完成授权。');
        await pollConnect();
      });
    }

    async function pollConnect() {
      if (!connect) return;
      try {
        const data = await request(CFG.connectPath + '/sessions/' + connect.id, 'GET', null, secretHeaders());
        if (data.status === 'pending') {
          document.getElementById('waitText').textContent = '正在等待你在即梦页面完成授权…';
          return;
        }
        clearInterval(pollTimer);
        if (data.status !== 'logged_in') {
          show('waitCard', false);
          show('startCard', true);
          setStatus(data.error || '登录没有完成', true);
          return;
        }
        setStatus('授权已完成，正在领取 API Key…');
        const claimed = await request(CFG.connectPath + '/sessions/' + connect.id + '/claim', 'POST', {}, secretHeaders());
        if (claimed.redirectUrl) {
          location.href = claimed.redirectUrl;
          return;
        }
        show('waitCard', false);
        if (claimed.apiKey) {
          apiKey = claimed.apiKey;
          sessionStorage.setItem('dreaminaApiKey', apiKey);
          document.getElementById('apiKeyText').textContent = apiKey;
          show('keyCard', true);
          setStatus('请马上保存这个 API Key。');
          return;
        }
        show('reissueCard', true);
        setStatus('这个即梦账号已经开通过。');
      } catch (err) {
        setStatus(err.message, true);
      }
    }

    async function enterConsole(fresh) {
      const data = await request(CFG.apiBase + '/v1/accounts' + (fresh ? '?refresh=1' : ''), 'GET', null, userHeaders());
      const items = data.items || [];
      const currentAccount = items.find((item) => item.isDefault) || items[0];
      const expired = Boolean(currentAccount && !currentAccount.loggedIn);
      show('startCard', false);
      show('keyCard', false);
      show('reissueCard', false);
      show('existingCard', false);
      show('waitCard', false);
      show('consoleCard', true);
      show('expiredCard', expired);
      renderAccounts(items);
      const current = items.find((item) => item.isDefault) || items[0];
      document.getElementById('summary').innerHTML = current
        ? '<strong>' + escapeHtml(current.displayName || current.name) + '</strong>' +
          '<p class="muted">积分 ' + escapeHtml(current.availableCredits || '-') +
          (current.expiresAt ? ' · 登录有效期至 ' + escapeHtml(current.expiresAt) : '') + '</p>'
        : '';
      setStatus(expired ? '默认即梦账号需要重新登录。' : '已登录。');
    }

    function loginText(item) {
      if (item.loggedIn) return '<span class="ok">已登录' + (item.displayName ? '：' + escapeHtml(item.displayName) : '') + '</span>';
      if (item.login && item.login.status === 'pending') {
        const link = item.login.verificationUriComplete || item.login.verificationUri || '';
        return '等待授权' + (link ? '<br /><a href="' + escapeHtml(link) + '" target="_blank" rel="noreferrer">打开即梦授权页</a>' : '');
      }
      return '<span class="bad">未登录</span>';
    }

    function renderAccounts(items) {
      document.getElementById('accounts').innerHTML = items.map((item) => (
        '<div class="account" data-id="' + escapeHtml(item.id) + '">' +
          '<strong>' + escapeHtml(item.name) + '</strong>' + (item.isDefault ? ' · 默认账号' : '') +
          '<div class="muted">账号 ID：' + escapeHtml(item.id) +
            (item.expiresAt ? ' · 有效期至 ' + escapeHtml(item.expiresAt) : '') +
            (item.availableCredits ? ' · 积分 ' + escapeHtml(item.availableCredits) : '') +
          '</div>' +
          '<p>' + loginText(item) + '</p>' +
          '<div class="actions">' +
            (item.loggedIn
              ? '<button data-act="relogin">重新登录即梦</button>'
              : '<button data-act="login">登录这个账号</button>') +
            '<button class="secondary" data-act="default">设为默认</button>' +
            '<button class="secondary" data-act="logout">退出即梦登录</button>' +
          '</div>' +
        '</div>'
      )).join('');
    }

    async function pollAccount(accountId) {
      try {
        const data = await request(CFG.apiBase + '/v1/accounts/' + accountId + '/login', 'GET', null, userHeaders());
        if (data.status === 'logged_in') {
          clearInterval(timers[accountId]);
          await enterConsole(true);
          setStatus('即梦登录已完成。');
          return;
        }
        if (data.status === 'failed' || data.status === 'expired') {
          clearInterval(timers[accountId]);
          await enterConsole(true);
          setStatus(data.error || '登录没有完成', true);
          return;
        }
        setStatus('正在等待即梦授权。完成后页面会自动更新。');
      } catch (err) {
        setStatus(err.message, true);
      }
    }

    document.getElementById('startLogin').onclick = () => startConnect().catch((err) => {
      show('waitCard', false);
      show('startCard', true);
      setStatus(err.message, true);
    });
    document.getElementById('cancelWait').onclick = () => {
      if (pollTimer) clearInterval(pollTimer);
      resetHome();
    };
    document.getElementById('showKey').onclick = () => {
      show('startCard', false);
      show('existingCard', true);
      setStatus('填入已有的 API Key 后点进入。');
    };
    document.getElementById('backStart').onclick = resetHome;
    document.getElementById('useOldKey').onclick = () => {
      show('reissueCard', false);
      show('existingCard', true);
    };
    document.getElementById('copyKey').onclick = async () => {
      await navigator.clipboard.writeText(apiKey);
      setStatus('API Key 已复制。');
    };
    document.getElementById('enterAfterKey').onclick = () => withBusy('正在读取即梦登录状态和积分，请稍候…', () => enterConsole(false)).catch((err) => setStatus(err.message, true));
    document.getElementById('enterKey').onclick = async () => {
      apiKey = document.getElementById('keyInput').value.trim();
      if (!apiKey) {
        setStatus('请填写 API Key。', true);
        return;
      }
      try {
        sessionStorage.setItem('dreaminaApiKey', apiKey);
        await withBusy('正在读取即梦登录状态和积分，请稍候…', () => enterConsole(false));
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    document.getElementById('reissueKey').onclick = async () => {
      try {
        await withBusy('正在重新发放 API Key…', async () => {
          const data = await request(CFG.connectPath + '/sessions/' + connect.id + '/reissue', 'POST', {}, secretHeaders());
          apiKey = data.apiKey;
          sessionStorage.setItem('dreaminaApiKey', apiKey);
          document.getElementById('apiKeyText').textContent = apiKey;
          show('reissueCard', false);
          show('keyCard', true);
          setStatus('新的 API Key 已发放，旧 Key 已失效。请马上保存。');
        });
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    document.getElementById('relogin').onclick = async () => {
      try {
        await withBusy('正在准备重新登录，请稍候…', async () => {
          const data = await request(CFG.apiBase + '/v1/accounts', 'GET', null, userHeaders());
          const target = (data.items || []).find((item) => !item.loggedIn) || (data.items || [])[0];
          if (!target) throw new Error('没有可登录的即梦账号');
          if (target.loggedIn) {
            setStatus('正在退出当前即梦登录…');
            await request(CFG.apiBase + '/v1/accounts/' + target.id + '/logout', 'POST', {}, userHeaders());
          }
          setStatus('正在申请即梦授权链接…');
          const started = await request(CFG.apiBase + '/v1/accounts/' + target.id + '/login', 'POST', {}, userHeaders());
          const link = started.verificationUriComplete || started.verificationUri;
          if (link) window.open(link, '_blank', 'noopener');
          if (timers[target.id]) clearInterval(timers[target.id]);
          timers[target.id] = setInterval(() => pollAccount(target.id), 2500);
          setStatus('请在即梦官方页面完成授权。');
        });
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    document.getElementById('addAccount').onclick = async () => {
      try {
        await withBusy('正在添加账号…', async () => {
          const name = document.getElementById('accountName').value.trim() || '即梦账号';
          await request(CFG.apiBase + '/v1/accounts', 'POST', { name }, userHeaders());
          document.getElementById('accountName').value = '';
          await enterConsole(false);
          setStatus('账号已添加。新账号还需要单独登录即梦。');
        });
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    document.getElementById('refreshAccounts').onclick = () => withBusy('正在重新查询即梦登录状态和积分…', async () => {
      await enterConsole(true);
      setStatus('状态已刷新。');
    }).catch((err) => setStatus(err.message, true));
    document.getElementById('accounts').onclick = async (event) => {
      const button = event.target.closest('button');
      const card = event.target.closest('[data-id]');
      if (!button || !card || busy) return;
      const accountId = card.getAttribute('data-id');
      try {
        if (button.dataset.act === 'login' || button.dataset.act === 'relogin') {
          await withBusy(button.dataset.act === 'relogin' ? '正在退出并重新申请即梦授权…' : '正在申请即梦授权链接…', async () => {
            if (button.dataset.act === 'relogin') {
              await request(CFG.apiBase + '/v1/accounts/' + accountId + '/logout', 'POST', {}, userHeaders());
            }
            const started = await request(CFG.apiBase + '/v1/accounts/' + accountId + '/login', 'POST', {}, userHeaders());
            const link = started.verificationUriComplete || started.verificationUri;
            if (started.status === 'logged_in' && !link) {
              await enterConsole(true);
              setStatus('这个账号已经登录。');
              return;
            }
            if (link) window.open(link, '_blank', 'noopener');
            if (timers[accountId]) clearInterval(timers[accountId]);
            timers[accountId] = setInterval(() => pollAccount(accountId), 2500);
            await enterConsole(false);
            setStatus(link ? '请打开即梦授权页完成登录。授权页没有自动打开时，点账号下面的链接。' : '正在等待即梦授权。');
          });
        }
        if (button.dataset.act === 'default') {
          await withBusy('正在设置默认账号…', async () => {
            await request(CFG.apiBase + '/v1/accounts/' + accountId + '/default', 'POST', {}, userHeaders());
            await enterConsole(false);
            setStatus('已设为默认账号。');
          });
        }
        if (button.dataset.act === 'logout') {
          await withBusy('正在退出即梦登录，请稍候…', async () => {
            const result = await request(CFG.apiBase + '/v1/accounts/' + accountId + '/logout', 'POST', {}, userHeaders());
            if (timers[accountId]) clearInterval(timers[accountId]);
            await enterConsole(false);
            setStatus(result.loggedIn ? '即梦登录还在，退出没有完成。' : '已退出这个即梦账号。其他浏览器也会看到未登录。', Boolean(result.loggedIn));
          });
        }
      } catch (err) {
        setStatus(err.message, true);
      }
    };
    document.getElementById('leave').onclick = () => {
      sessionStorage.removeItem('dreaminaApiKey');
      apiKey = '';
      resetHome();
    };

    if (apiKey) {
      withBusy('正在读取即梦登录状态和积分，请稍候…', () => enterConsole(false)).catch(() => {
        sessionStorage.removeItem('dreaminaApiKey');
        apiKey = '';
        resetHome();
      });
    }
  </script>
</body>
</html>`;
}
