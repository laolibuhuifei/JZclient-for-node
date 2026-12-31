// 设备标识与本地配置持久化(~/.watch-parent-cli/config.json)
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const CONFIG_DIR = path.join(os.homedir(), '.watch-parent-cli');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

const DEFAULTS = {
  deviceId: null,        // SSO 设备标识(同时用作 SSO 的 mac)
  nDeviceId: null,       // SSO nDeviceId 头/业务参数
  ssoMac: null,          // SSO 公共参数 mac
  machineId: null,       // 业务层 machineId
  mac: null,             // 业务层 mac
  token: null,           // 登录 ticket
  mobileId: null,        // 业务账号 ID
  authId: null,          // SSO authId(业务头)
  userName: null,        // 登录账号
  areaCode: '86',        // 区号
  ssoRsaKey: null,       // SSO RSA 公钥缓存
  bizRsaKey: null,       // 业务 RSA 公钥缓存
  bizDeviceId: null,     // 业务设备 ID
  bizMac: null,          // 业务 mac
  bizMachineId: null,    // 业务 machineId
  registId: null,        // 推送 registId
  apiHost: null,         // 业务网关(默认取 site.config.js)
  imDeviceId: null,      // IM 设备标识
  imSyncKey: 0,          // IM 已同步到的 syncKey
  imAccountId: null,     // 自己的 IM 账号 ID
  watchStatus: {},       // IM 推送缓存的手表状态 { watchId: { battery, lastLat, lastLng, ... } }
  autoAgreeWatchIds: [], // 自动同意好友申请的手表
  webui: {
    port: 8787,          // WebUI 监听端口
    host: '0.0.0.0',     // 默认允许局域网访问(接口需访问令牌)
    token: '',           // 访问令牌, 为空时首次启动自动生成并写回
  },
  // OneBot v11 桥接的**公共行为**设置。端口/令牌/会话范围都是按手表分开的,
  // 见下面的 onebotWatches —— 这里只放每块表都要用同一份的开关
  onebot: {
    heartbeat: 30,       // 心跳间隔(秒), 0 = 关闭
    // QQ 兼容层: 微聊做不到的动作(撤回/禁言/戳一戳等)静默成功, 让按 QQ 写的插件不崩
    qqCompat: true,
  },
  ai: {
    baseUrl: '',         // OpenAI 兼容地址, 例如 https://api.openai.com/v1
    apiKey: '',
    model: 'gpt-4o-mini',
    temperature: 0.7,
    trigger: 'auto',     // auto=自动回复, keyword=关键词触发
    // 用户自己设置的关键词, 默认空 —— 项目不内置任何触发词
    keywords: [],
    // 关键词匹配方式: auto(前缀优先 + 词边界包含, 默认) / prefix(只认前缀) / contains(只认包含)
    // 新增：anjianhe
    keywordsMode: 'auto',
    // 上次是否在运行。以前这个状态只在内存里, 重启服务就变回停止, 看着像功能坏了
    // 新增：anjianhe
    autoStart: true,
    // 单次请求超时。推理模型(reasoner/o1 系列)先想再答, 60 秒经常来不及
    // 新增：anjianhe
    timeoutMs: 120000,
    // 0 = 不传 max_tokens, 交给上游默认
    // 新增：anjianhe
    maxTokens: 0,
    systemPrompt: '你是一个家长端聊天助手。请用简短、口语化的中文回复，不要使用表情符号。',
    // 识图：手表发来图片时也交给 AI 看（要求模型支持视觉输入）。
    // 关掉就回到老行为 —— 图片消息直接跳过，AI 一声不吭。
    vision: true,
    // 单张图上限（原图字节数）。超了先用 ffmpeg 缩到 1280 再试，还超就放弃本条识图。
    // 上限封在 5MB：base64 会涨到 1.37 倍，平台网关的请求体上限是 8MB，
    // 再大就会被平台以 413 拒掉，用户看到的只是「AI 没回」
    visionMaxBytes: 4 * 1024 * 1024,
    // 只在「这条消息带图」时追加到系统提示词后面，用来告诉模型怎么看待图片
    visionPrompt: '用户发来的是图片，请直接看图回答，不要复述图片的描述文字。',
    sessions: [],        // 启用 AI 的会话 { key, type, name, receiverId|dialogId }
  },
  // 按手表分开的 OneBot 实例: watchId -> { enabled, http:{}, ws:{}, wsClient:{}, targets:[] }
  // 每块表一套自己的端口/令牌, 各自只推自己那块表的会话。port=0 表示自动分配(见 webui.js)
  onebotWatches: {},
  // 按手表分开的对外 API 令牌: watchId -> { enabled, token }。令牌即身份, 只能操作对应的那块表
  extApi: {},
  // 按手表分开的微聊 B 站点播: watchId -> { enabled, targets, maxDuration, maxBytes, maxPerDay }
  // 每块表单独开关、单独会话范围、单独限额 —— 家里两块表, 一块给老大开一块不给, 互不影响
  biliBots: {},
  // B 站评论长图的公共设置。sessdata 是账号级的(B 站登录 Cookie), 不按手表分:
  // 不填只能拿到热门的前 3 条评论, 填了才能翻页拿全
  biliComment: {
    sessdata: '',
    maxComments: 60,     // 最多抓多少条主楼评论
    maxHeight: 12000,    // 长图最高多少像素(再高微聊那边看着也费劲, 还费内存)
  },
  // 公告服务地址写死在 src/site.config.js 的 notice.baseUrl, 不放进用户配置
  // 插件系统：插件代码和插件自己的数据都不在这里，这里只放「总开关」和「禁用名单」。
  // 禁用名单必须在主配置里：插件被卸载后目录没了，但「我禁过它」这件事要留住
  plugins: {
    enabled: true,
    disabled: [],        // 被禁用的插件 id
    managed: [],         // 从云端插件市场装的 id（仅用于界面显示）
  },
  // 白名单链接库：发链接卡片时可以直接挑的那些 H5 地址
  // 链接本体不在配置里（几万条塞进来配置文件会臃肿），存在 ~/.watch-parent-cli/links.txt，
  // 这里只有一个开关。地址是写死的（环境变量 JZ_LINKS_URL → 官方链接库），
  // 由平台后台统一维护，用户改不了：
  //   auto = false   → 不自动同步（手动点「立即同步」仍可用）
  links: {
    auto: true,
  },
  // ===== 家长端 node 版账号（可选）=====
  //
  // 本地版的定位是「不登录也能完整用」：连手表、聊天、定位、设备设置、
  // 自己装 ZIP 插件，全部不依赖平台。登录之后才多出这几样：
  //   官方 AI（按量扣积分）、插件市场、每日签到、插件投稿、个人信息。
  //
  // ⚠️ token 是平台会话凭据（jzc_sid），**只存在服务端这个文件里**，
  //    绝不下发到浏览器 —— 前端只看得到 loggedIn / email / nickname / credits。
  //    一旦泄露等于把账号交给别人，所以 /api/hub/status 里永远不带它。
  hub: {
    baseUrl: 'https://jz.laolibuhuifei.com',
    email: '',
    token: '',
    nickname: '',
    credits: 0,
    // 官方 AI 凭据。**不覆盖**用户自己填的 ai.baseUrl / ai.apiKey ——
    // 单独存一份，由 aiRuntime() 在「已登录且凭据没过期」时优先采用。
    // 这样退登只是把这份清空，用户原来那套自带密钥配置一个字节都没动。
    aiBaseUrl: '',
    aiToken: '',
    aiExpiresAt: 0,
    aiModel: '',
    // 用户点过「先不登录，直接使用」。
    // 记住它才不会每次打开 App 都把人拽到账号页 —— 那比不引导还烦。
    // 登录成功后也顺手置 true，退登时保留（他知道这页是干嘛的了）。
    skipped: false,
  },
};

// AI 助手配置归一化。
// 优化/修复：anjianhe —— 新增 keywordsMode / autoStart / timeoutMs / maxTokens 四个字段，
// 并把老配置里的脏数据（字符串形式的 keywords、数字型 receiverId、越界 temperature）收敛掉。
// 老配置里没有 keywordsMode / autoStart / timeoutMs 这些字段，直接 Object.assign 也能跑，
// 但出现过几种脏数据：keywords 是字符串、sessions 里 receiverId 被写成数字、
// model 后面带空格导致请求 404。这里统一收敛，保证升级前后行为一致。
function normalizeAi(raw) {
  const d = DEFAULTS.ai;
  const r = raw && typeof raw === 'object' ? raw : {};
  const num = (v, min, max, def) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  };
  // keywords 允许是数组（正常）或字符串（手改过 config.json、或早期版本留下的脏数据）。
  // 字符串必须拆开而不是丢掉 —— 直接给空数组等于「升级后关键词全没了」，
  // 那正是这次要修的「AI 怎么都不触发」的另一副面孔。
  const kwList = Array.isArray(r.keywords)
    ? r.keywords
    : (typeof r.keywords === 'string' ? r.keywords.split(/[,，、;；|/\n\r\t\s]+/) : []);
  const keywords = kwList.map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
  const sessions = Array.isArray(r.sessions)
    ? r.sessions.filter((s) => s && typeof s === 'object' && (s.type === 'group' || s.type === 'single'))
      .map((s) => {
        const out = { key: String(s.key || ''), type: s.type, name: String(s.name || '') };
        // 注意：dialogId / receiverId 保持原类型，不要转字符串。
        // im.js 的 tlv() 对 number 用大端整数编码、对 string 用 UTF-8，
        // 一旦转成字符串，发消息时服务端认不出接收方，直接「发送失败」。
        if (s.type === 'group') {
          if (s.dialogId != null && s.dialogId !== '') out.dialogId = s.dialogId;
        } else if (s.receiverId != null && s.receiverId !== '') {
          out.receiverId = s.receiverId;
        }
        return out;
      })
    : [];
  const mode = String(r.keywordsMode || '').trim();
  return {
    baseUrl: String(r.baseUrl || '').trim().replace(/\/+$/, ''),
    apiKey: String(r.apiKey || ''),
    model: String(r.model || d.model).trim() || d.model,
    temperature: num(r.temperature, 0, 2, d.temperature),
    trigger: r.trigger === 'keyword' ? 'keyword' : 'auto',
    keywords,
    keywordsMode: ['auto', 'prefix', 'contains'].indexOf(mode) >= 0 ? mode : d.keywordsMode,
    autoStart: r.autoStart !== false,
    timeoutMs: num(r.timeoutMs, 5000, 600000, d.timeoutMs),
    maxTokens: num(r.maxTokens, 0, 32000, d.maxTokens),
    systemPrompt: r.systemPrompt == null ? d.systemPrompt : String(r.systemPrompt),
    // vision 用 !== false 而不是 Boolean：老配置里根本没这个字段，
    // 取 false 会把升级后的识图功能默认关掉，用户还以为没做
    vision: r.vision !== false,
    visionMaxBytes: num(r.visionMaxBytes, 256 * 1024, 5 * 1024 * 1024, d.visionMaxBytes),
    visionPrompt: r.visionPrompt == null ? d.visionPrompt : String(r.visionPrompt),
    sessions,
  };
}

// 单块手表的 OneBot 默认配置(端口 0 = 由 webui 自动分配)
function onebotWatchDefaults() {
  return {
    enabled: false,
    http: { enabled: true, host: '0.0.0.0', port: 0, token: '' },
    ws: { enabled: true, host: '0.0.0.0', port: 0, token: '' },
    wsClient: { enabled: false, url: '', token: '', reconnect: 5 },
    targets: [],   // 手动指定的会话 key(s:xxx / g:xxx); 空数组 = 按手表自动匹配
  };
}

function normalizeOnebotWatch(raw) {
  const d = onebotWatchDefaults();
  const r = raw && typeof raw === 'object' ? raw : {};
  return Object.assign({}, d, r, {
    http: Object.assign({}, d.http, r.http || {}),
    ws: Object.assign({}, d.ws, r.ws || {}),
    wsClient: Object.assign({}, d.wsClient, r.wsClient || {}),
    targets: Array.isArray(r.targets) ? r.targets.map(String) : [],
  });
}

function normalizeOnebotWatches(raw) {
  const out = {};
  if (raw && typeof raw === 'object') {
    Object.keys(raw).forEach((k) => { out[String(k)] = normalizeOnebotWatch(raw[k]); });
  }
  return out;
}

function normalizeExtApi(raw) {
  const out = {};
  if (raw && typeof raw === 'object') {
    Object.keys(raw).forEach((k) => {
      const v = raw[k] || {};
      out[String(k)] = { enabled: !!v.enabled, token: String(v.token || '') };
    });
  }
  return out;
}

// 单块手表的 B 站点播默认值
//   maxDuration 秒, 0 = 不限; maxBytes 字节, 上限卡在 100MB(微聊视频上传本身就卡这个数);
//   maxPerDay 每天最多点播几条, 0 = 不限 —— 防小孩一口气刷十几条大视频把带宽和磁盘打满;
//   commentImage 点播时先发一张评论区长图(默认开, 关掉就只发视频);
//   searchImage 搜索结果画成带封面的图(默认开, 关掉回纯文字列表 —— 老手表看图慢的话可以关)
function biliWatchDefaults() {
  return {
    enabled: false,
    targets: [],                 // 会话 key(s:xxx / g:xxx); 空数组 = 按手表自动匹配
    maxDuration: 600,            // 10 分钟
    maxBytes: 100 * 1024 * 1024, // 100MB
    maxPerDay: 20,
    commentImage: true,
    searchImage: true,
    // 视频通话 B站 bot：开启后这块表打视频电话过来会**自动接听**，
    // 并接受语音指令点播 B站视频（画面推到通话里）
    callBot: false,
  };
}

// 数值收敛: 非法/越界一律回落到默认值, 免得手改配置文件把机器人搞崩
function biliInt(v, min, max, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  const i = Math.round(n);
  if (i < min) return min;
  if (i > max) return max;
  return i;
}

function normalizeBiliWatch(raw) {
  const d = biliWatchDefaults();
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: !!r.enabled,
    targets: Array.isArray(r.targets) ? r.targets.map(String).filter(Boolean) : [],
    maxDuration: biliInt(r.maxDuration, 0, 7200, d.maxDuration),
    maxBytes: biliInt(r.maxBytes, 0, d.maxBytes, d.maxBytes),
    maxPerDay: biliInt(r.maxPerDay, 0, 999, d.maxPerDay),
    // 老配置里没有这两个字段, 默认当开 —— 新功能上线后不用挨个手表去点一遍
    commentImage: r.commentImage !== false,
    searchImage: r.searchImage !== false,
    // 老配置没这个字段 → 默认关（和 B站点播的 enabled 不同：这个是"自动接电话"，
    // 默认开会让用户莫名其妙被接听，必须显式开启）
    callBot: !!r.callBot,
  };
}

// B 站评论长图的公共设置(全局一份)
function normalizeBiliComment(raw) {
  const d = DEFAULTS.biliComment;
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    sessdata: String(r.sessdata || '').trim(),
    maxComments: biliInt(r.maxComments, 10, 300, d.maxComments),
    maxHeight: biliInt(r.maxHeight, 2000, 20000, d.maxHeight),
  };
}

function normalizeBiliBots(raw) {
  const out = {};
  if (raw && typeof raw === 'object') {
    Object.keys(raw).forEach((k) => { out[String(k)] = normalizeBiliWatch(raw[k]); });
  }
  return out;
}

// 插件系统设置。enabled 是总开关(关掉后所有插件都不加载、也不收消息),
// disabled 是逐个插件的禁用名单
function normalizePlugins(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: r.enabled !== false,
    disabled: Array.isArray(r.disabled) ? r.disabled.map(String).filter(Boolean) : [],
    // 从云端插件市场装下来的插件 id。只用于界面显示「来自市场」和卸载提示
    managed: Array.isArray(r.managed) ? r.managed.map(String).filter(Boolean) : [],
  };
}

// 白名单链接库设置。链接本体存在独立的 links.txt 里，这里只有一个「要不要自动同步」。
// 老版本配置里的 remoteUrl 一律丢弃 —— 地址现在由平台注入，用户改不了
function normalizeLinks(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    // 默认开。老配置里没这个字段 → 当作开，也就是升级后自动跟官方链接库走
    auto: r.auto !== false,
  };
}

// 家长端 node 版账号。老配置里没有这一段 → 全部走默认（= 未登录状态），
// 升级后行为不变：本地功能照旧，只是没有官方 AI / 插件市场。
function normalizeHub(raw) {
  const d = DEFAULTS.hub;
  const r = raw && typeof raw === 'object' ? raw : {};
  const s = (v) => String(v == null ? '' : v).trim();
  const baseUrl = s(r.baseUrl).replace(/\/+$/, '');
  return {
    // 地址只认 http/https 开头，写坏了就回落官方地址。
    // 不校验的话，一个手滑（比如填成 `jz.laolibuhuifei.com` 少了协议）
    // 会让所有平台请求都抛 URL 解析错，用户只看到「登录失败」四个字。
    baseUrl: /^https?:\/\/[^\s/]+/i.test(baseUrl) ? baseUrl : d.baseUrl,
    email: s(r.email),
    token: s(r.token),
    nickname: s(r.nickname),
    // 积分只是显示用的缓存，真实值每次打开账号页都会重新拉，别信这个数
    credits: Math.max(0, Math.floor(Number(r.credits) || 0)),
    aiBaseUrl: s(r.aiBaseUrl),
    aiToken: s(r.aiToken),
    aiExpiresAt: Math.max(0, Number(r.aiExpiresAt) || 0),
    aiModel: s(r.aiModel),
    skipped: !!r.skipped,
  };
}

function resolveConfigDir(dir) {
  if (dir === false || dir === null) return null;
  if (dir) return path.resolve(String(dir));
  return CONFIG_DIR;
}

function configFile(dir) {
  const d = resolveConfigDir(dir);
  return d ? path.join(d, 'config.json') : null;
}

function load(dir) {
  try {
    const file = configFile(dir);
    if (file && fs.existsSync(file)) {
      const cfg = Object.assign({}, DEFAULTS, JSON.parse(fs.readFileSync(file, 'utf8')));
      cfg.ai = normalizeAi(cfg.ai);
      cfg.webui = Object.assign({}, DEFAULTS.webui, cfg.webui || {});
      // 老配置里的 onebot.http / ws / wsClient / enabled 属于「全局实例」时代。
      // 现在只有按手表的实例了, 但直接丢掉会让老用户已经接好的端口和令牌全废,
      // 所以先摘到 onebotLegacy 里(不可枚举, 不会被写回文件), 交给 webui.js 的
      // restartOneBot 搬到第一块手表上。
      const old = cfg.onebot || {};
      const legacy = (old.enabled || old.http || old.ws || old.wsClient)
        ? { enabled: old.enabled !== false, http: old.http || null, ws: old.ws || null, wsClient: old.wsClient || null }
        : null;
      cfg.onebot = Object.assign({}, DEFAULTS.onebot, old);
      ['enabled', 'http', 'ws', 'wsClient'].forEach((k) => { delete cfg.onebot[k]; });
      delete cfg.geniusApi;
      if (legacy) {
        Object.defineProperty(cfg, 'onebotLegacy', {
          value: legacy, enumerable: false, configurable: true, writable: true,
        });
      }
      cfg.onebotWatches = normalizeOnebotWatches(cfg.onebotWatches);
      cfg.extApi = normalizeExtApi(cfg.extApi);
      cfg.biliBots = normalizeBiliBots(cfg.biliBots);
      cfg.biliComment = normalizeBiliComment(cfg.biliComment);
      cfg.plugins = normalizePlugins(cfg.plugins);
      cfg.links = normalizeLinks(cfg.links);
      cfg.hub = normalizeHub(cfg.hub);
      return cfg;
    }
  } catch (e) { /* 损坏则用默认 */ }
  return Object.assign({}, DEFAULTS, {
    webui: Object.assign({}, DEFAULTS.webui),
    onebot: Object.assign({}, DEFAULTS.onebot),
    ai: normalizeAi(null),
    biliComment: Object.assign({}, DEFAULTS.biliComment),
    plugins: normalizePlugins(null),
    links: normalizeLinks(null),
    hub: normalizeHub(null),
    onebotWatches: {},
    extApi: {},
    biliBots: {},
  });
}

function save(cfg, dir) {
  const d = resolveConfigDir(dir);
  if (!d) return;
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify(cfg, null, 2), 'utf8');
}

// 确保设备标识存在(不存在则生成并持久化)
// persist=false 时只补内存里的字段, 不写盘(模块的内存模式用)
function ensureIdentity(cfg, dir, persist) {
  const shouldSave = persist !== false;
  let changed = false;
  if (!cfg.deviceId) {
    cfg.deviceId = crypto.randomUUID().replace(/-/g, '');
    changed = true;
  }
  if (!cfg.nDeviceId) {
    cfg.nDeviceId = cfg.deviceId;
    changed = true;
  }
  if (!cfg.machineId) {
    cfg.machineId = crypto.randomUUID().replace(/-/g, '').substring(0, 16);
    changed = true;
  }
  if (!cfg.ssoMac) {
    cfg.ssoMac = crypto.randomBytes(16).toString('hex');
    changed = true;
  }
  if (!cfg.mac) {
    const b = crypto.randomBytes(6);
    b[0] = (b[0] & 0xfc) | 0x02;
    cfg.mac = Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join(':').toUpperCase();
    changed = true;
  }
  if (!cfg.imDeviceId) {
    cfg.imDeviceId = crypto.randomUUID().replace(/-/g, '').toUpperCase();
    changed = true;
  }
  if (changed && shouldSave) save(cfg, dir);
  return cfg;
}

module.exports = {
  load, save, ensureIdentity, CONFIG_FILE, configFile, resolveConfigDir,
  // 按手表配置的归一化工具(webui 保存单个手表的 OneBot / 点播配置时要用)
  onebotWatchDefaults, normalizeOnebotWatch, normalizeExtApi,
  biliWatchDefaults, normalizeBiliWatch, normalizeBiliBots, normalizeBiliComment,
  normalizePlugins, normalizeLinks, normalizeAi, normalizeHub,
};
