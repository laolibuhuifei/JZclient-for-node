// 家长端 node 版账号 —— 平台（jz-hub）API 客户端
//
// 只做一件事：用**服务端**的身份去调平台接口，把结果交回 webui.js。
//
// 为什么不在浏览器里直接请求平台：
//   1. 平台会话是 Cookie（jzc_sid），浏览器跨域既拿不到也带不过去；
//   2. 令牌一旦下发到页面，等于把账号交给任何能打开这个面板的人
//      （面板默认监听 0.0.0.0，同一局域网内谁都能访问）。
// 所以所有平台请求都在这里发，令牌只活在服务端的 device 配置里。
//
// 零第三方依赖：只用 node:http / node:https / node:url。

const http = require('http');
const https = require('https');
const { URL } = require('url');

const DEFAULT_TIMEOUT = 15000;
// 下载插件包单独给长超时：几十 KB 的包在国内线路也可能拖到十几秒
const BLOB_TIMEOUT = 90000;
// 平台返回的 JSON 撑死几百 KB，超过这个数只可能是出问题了
const MAX_JSON = 4 * 1024 * 1024;
// 插件包上限。和 webui.js 里上传插件的 16MB 对齐，留点余量
const MAX_BLOB = 32 * 1024 * 1024;

// ---------- 底层请求 ----------

// 发一次请求。永远 resolve，不 reject —— 调用方只需要判断 ok。
// 网络错误、超时、非 2xx 全部折成 { ok:false, reason, message }，
// 这样 webui.js 那边不用到处 try/catch。
function request(hub, pathname, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs || DEFAULT_TIMEOUT;
  const limit = o.limit || (o.binary ? MAX_BLOB : MAX_JSON);

  return new Promise((resolve) => {
    let target;
    try {
      // 拼而不是用 new URL(path, base)：自建平台可能部署在子路径下
      // （https://example.com/jz/），用 URL 会把子路径吃掉。
      target = new URL(String(hub.baseUrl || '').replace(/\/+$/, '') + pathname);
    } catch (e) {
      return resolve({ ok: false, reason: 'bad-base-url', message: '平台地址不合法，请检查账号设置' });
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return resolve({ ok: false, reason: 'bad-base-url', message: '平台地址必须是 http 或 https' });
    }

    const headers = Object.assign({
      // 明确要未压缩的：平台是手写的响应，gzip 与否不由我们控制，
      // 但手动解压会多一个 zlib 分支，这里直接要明文最省事
      'Accept-Encoding': 'identity',
      'User-Agent': 'JZClientForNode-hub/1.0',
    }, o.headers || {});
    // 平台会话。只有登录后才有 token，登录接口自己不带。
    if (hub.token) headers.Cookie = `jzc_sid=${hub.token}`;

    let body = o.body;
    if (body != null && !Buffer.isBuffer(body) && typeof body !== 'string') {
      body = JSON.stringify(body);
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    }
    if (body != null) headers['Content-Length'] = Buffer.byteLength(body);

    const lib = target.protocol === 'https:' ? https : http;
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };

    const req = lib.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: target.pathname + target.search,
      method: o.method || 'GET',
      headers,
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        // 超限立刻掐断。不收的话对面一直发，内存就爆了
        if (size > limit) {
          req.destroy();
          return finish({ ok: false, reason: 'too-large', message: '平台返回内容过大' });
        }
        chunks.push(c);
      });
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const status = res.statusCode || 0;
        let json = null;
        if (!o.binary) {
          try { json = JSON.parse(buf.toString('utf8')); } catch (e) { /* 不是 JSON 就留 null */ }
        }
        if (status >= 200 && status < 300) {
          return finish({ ok: true, status, headers: res.headers, body: buf, json });
        }
        // 平台的错误体固定是 { ok:false, reason, message }
        const reason = (json && json.reason) || ('http-' + status);
        const message = (json && json.message) || `平台返回 ${status}`;
        finish({ ok: false, status, reason, message, json, headers: res.headers, body: buf });
      });
      res.on('error', (e) => finish({ ok: false, reason: 'network', message: netMsg(e) }));
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish({ ok: false, reason: 'timeout', message: '连接平台超时，请检查网络或平台地址' });
    });
    req.on('error', (e) => finish({ ok: false, reason: 'network', message: netMsg(e) }));
    if (body != null) req.write(body);
    req.end();
  });
}

function netMsg(e) {
  const code = e && e.code ? String(e.code) : '';
  if (code === 'ENOTFOUND') return '找不到平台域名，请检查网络或地址是否写对';
  if (code === 'ECONNREFUSED') return '平台拒绝连接，可能服务没开或地址/端口不对';
  if (code === 'CERT_HAS_EXPIRED') return '平台证书已过期';
  if (code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT') {
    return '平台证书不受信任';
  }
  return '连不上平台：' + (e && e.message ? e.message : '未知错误');
}

// 从 Set-Cookie 里抠出会话令牌。
// 平台只种一个 Cookie，但代理/网关可能追加别的，所以按名字精确找。
function sidFrom(headers) {
  const raw = headers && headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  for (const line of list) {
    const m = /(?:^|;\s*)jzc_sid=([^;,\s]+)/.exec(String(line));
    if (m && m[1]) return m[1];
  }
  return '';
}

// ---------- 对外接口 ----------

// 登录。成功时把 token 一起返回，由调用方写进配置。
async function login(hub, email, password) {
  const r = await request(hub, '/api/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  if (!r.ok) {
    // 401 的 reason 可能是 bad-credentials / totp-required 等，原样往上传
    return { ok: false, reason: r.reason, message: r.message };
  }
  const token = sidFrom(r.headers);
  if (!token) {
    // 登录成功却没拿到 Cookie，说明对面不是我们认识的平台（或者被代理吃了头）
    return { ok: false, reason: 'no-session', message: '平台没有返回登录凭据' };
  }
  return {
    ok: true,
    token,
    user: (r.json && r.json.user) || null,
    needTotpSetup: !!(r.json && r.json.needTotpSetup),
  };
}

// 退登。失败也无所谓 —— 本地该清的照清，不能因为对面连不上就把用户卡在登录态。
async function logout(hub) {
  const r = await request(hub, '/api/auth/logout', { method: 'POST', body: {} });
  return { ok: r.ok, reason: r.reason, message: r.message };
}

// 当前账号信息 + 今日签到状态。
async function me(hub) {
  const r = await request(hub, '/api/me');
  if (!r.ok) return { ok: false, status: r.status, reason: r.reason, message: r.message };
  return { ok: true, data: r.json || {} };
}

async function quiz(hub) {
  const r = await request(hub, '/api/me/quiz');
  if (!r.ok) return { ok: false, status: r.status, reason: r.reason, message: r.message };
  return { ok: true, quiz: (r.json && r.json.quiz) || null };
}

async function quizAnswer(hub, answer) {
  const r = await request(hub, '/api/me/quiz/answer', { method: 'POST', body: { answer } });
  // 答错/机会用完是 400 + reason，属于正常业务状态，把 body 一起给前端
  if (!r.ok) {
    return { ok: false, status: r.status, reason: r.reason, message: r.message, data: r.json || {} };
  }
  return { ok: true, data: r.json || {} };
}

async function quizSkip(hub) {
  const r = await request(hub, '/api/me/quiz/skip', { method: 'POST', body: {} });
  if (!r.ok) return { ok: false, status: r.status, reason: r.reason, message: r.message };
  return { ok: true, data: r.json || {} };
}

// 插件市场列表（含免责声明状态）
async function market(hub) {
  const r = await request(hub, '/api/me/plugins');
  if (!r.ok) return { ok: false, status: r.status, reason: r.reason, message: r.message };
  return { ok: true, data: r.json || {} };
}

async function agreeTerms(hub, version) {
  const r = await request(hub, '/api/me/plugins/agree', { method: 'POST', body: { version } });
  if (!r.ok) return { ok: false, status: r.status, reason: r.reason, message: r.message, data: r.json || {} };
  return { ok: true, data: r.json || {} };
}

// 下载某个版本的插件包。返回 Buffer，由调用方交给 pluginMgr.install。
async function downloadPlugin(hub, id, version) {
  const p = `/api/market/plugins/${encodeURIComponent(id)}/${encodeURIComponent(version)}.zip`;
  const r = await request(hub, p, { binary: true, timeoutMs: BLOB_TIMEOUT, limit: MAX_BLOB });
  if (!r.ok) return { ok: false, status: r.status, reason: r.reason, message: r.message };
  if (!r.body || !r.body.length) {
    return { ok: false, reason: 'empty', message: '平台返回的插件包是空的' };
  }
  // 头两字节必须是 PK：平台那边如果因为权限/路由问题回了 HTML 错误页，
  // 这里能立刻拦住，而不是等 pluginMgr 解压时报「不是 zip」让用户一头雾水
  if (r.body[0] !== 0x50 || r.body[1] !== 0x4b) {
    return { ok: false, reason: 'not-zip', message: '平台返回的不是插件包' };
  }
  return { ok: true, buffer: r.body };
}

// 领官方 AI 凭据。返回 { baseUrl, token, expiresAt, model, models, balance }
async function claimAi(hub) {
  const r = await request(hub, '/api/ai/token', { method: 'POST', body: {} });
  if (!r.ok) {
    return { ok: false, status: r.status, reason: r.reason, message: r.message, data: r.json || {} };
  }
  const d = r.json || {};
  if (!d.baseUrl || !d.token) {
    return { ok: false, reason: 'bad-response', message: '平台没有返回可用的 AI 凭据' };
  }
  return { ok: true, baseUrl: d.baseUrl, token: d.token, expiresAt: d.expiresAt || 0, model: d.model || '', models: d.models || [], balance: d.balance };
}

// 投稿插件（审核通过后才会进市场）
//
// 平台只认 `filename`：插件名、版本、作者、简介全部从包里的 plugin.json 读，
// 不接受外面传进来的元信息 —— 否则谁都能把「别人的插件名 + 自己的代码」传上去。
// 所以这里不要传一堆 title/description，传了平台也不会看。
async function submitPlugin(hub, filename, buffer) {
  const qs = new URLSearchParams();
  qs.set('filename', String(filename || 'plugin.zip'));
  const r = await request(hub, '/api/me/plugins/submit?' + qs.toString(), {
    method: 'POST',
    body: buffer,
    headers: { 'Content-Type': 'application/octet-stream' },
    timeoutMs: BLOB_TIMEOUT,
    limit: MAX_JSON,
  });
  if (!r.ok) return { ok: false, status: r.status, reason: r.reason, message: r.message, data: r.json || {} };
  return { ok: true, data: r.json || {} };
}

// 我的投稿记录
async function submissions(hub) {
  const r = await request(hub, '/api/me/plugins/submissions');
  if (!r.ok) return { ok: false, status: r.status, reason: r.reason, message: r.message };
  return { ok: true, data: r.json || {} };
}

module.exports = {
  login, logout, me, quiz, quizAnswer, quizSkip,
  market, agreeTerms, downloadPlugin, claimAi, submitPlugin, submissions,
  // 测试用
  request, sidFrom,
};
