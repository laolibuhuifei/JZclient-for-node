'use strict';

// 微聊（IM）与聊天辅助：会话列表、实时消息、发送文本/位置/表情。
// 只依赖现有零依赖内核（src/im.js、src/message.js、src/chat-targets.js），
// 不引入 WebUI / 插件 / OneBot 那套耦合逻辑，方便第三方项目单独使用。

const { ImClient } = require('../src/im');
const { buildChatTargets } = require('../src/chat-targets');
const {
  parseMessage, describe, mediaUrl, buildText, buildEmoji, buildLocation, EMOJI_PRESET,
} = require('../src/message');

const TARGETS_TTL = 60 * 1000;
const HISTORY_MAX = 200;
const RECONNECT_DELAY = 5000;

function parsePushContent(b) {
  if (b == null || b.content == null) return null;
  if (typeof b.content === 'object') return b.content;
  try {
    const o = JSON.parse(b.content);
    return o && typeof o === 'object' ? o : null;
  } catch (e) {
    return null;
  }
}

// 判断一条 IM 帧是不是账号级业务推送（电量/位置/好友申请等），而不是聊天消息。
// 和 WebUI 里的实现保持一致：带会话信息的一定是聊天消息。
function isBusinessMessage(m) {
  const b = m && m.body;
  if (!b || typeof b !== 'object') return false;
  if (b.msgNewType != null && Number(b.msgNewType) > 0) return false;
  if (m.dialogId || m.imAccountId) return false;
  const t = Number(b.type);
  if (t === 27) {
    const c = parsePushContent(b);
    return !!(c && c.battery != null);
  }
  if (t === 88) {
    const c = parsePushContent(b);
    return !!(c && c.friendId);
  }
  if (t === 30 || t === 35 || t === 47) return true;
  if (t === 11031 || t === 39000010) {
    const c = parsePushContent(b);
    return !!(c && (c.latitude != null || c.longitude != null));
  }
  if (m.contentType >= 1000) return true;
  if (t >= 1000 && typeof b.content === 'string') return true;
  return false;
}

// 把一条 IM 消息映射到会话 key（'s:xxx' / 'g:xxx'），认不出来返回 null
function matchChatKey(targets, m) {
  if (!targets || !targets.length || !m) return null;
  const did = String(m.dialogId == null ? '' : m.dialogId);
  if (did && did !== '0') {
    const groups = targets.filter((t) => t.type === 'group'
      && (t.aliasIds && t.aliasIds.length ? t.aliasIds : [String(t.dialogId)])
        .some((x) => String(x) === did));
    if (groups.length > 1) return null;
    if (groups.length === 1) return groups[0].key;
  }
  const s = targets.find((t) => t.type === 'single'
    && (String(t.receiverId) === String(m.imAccountId) || String(t.receiverId) === did));
  if (s) return s.key;
  return null;
}

class Chat {
  constructor(client, opts = {}) {
    this.client = client;
    this.autoReconnect = opts.autoReconnect !== false;
    this.reconnectDelay = Number(opts.reconnectDelay) || RECONNECT_DELAY;
    this._targets = [];
    this._targetsAt = 0;
    this._im = null;
    this._connecting = null;
    this._history = new Map();
    this._reconnectTimer = null;
    this._closedByUser = false;
  }

  get im() { return this._im; }

  get connected() { return !!(this._im && this._im.connected && (!this._im.alive || this._im.alive())); }

  // 会话列表：/dialogaccount/merge/accounts -> 单聊(每块表) + 家庭群
  async getTargets(force) {
    if (!force && this._targets.length && Date.now() - this._targetsAt < TARGETS_TTL) {
      return this._targets;
    }
    const data = await this.client.call('getDialogAccounts');
    const built = buildChatTargets((data && data.familyDialogs) || []);
    // 只缓存非空结果：刚绑表/服务端抖动时返回空，缓存下来会导致一直连不上
    if (built.length) {
      this._targets = built;
      this._targetsAt = Date.now();
      return built;
    }
    return this._targets.length ? this._targets : built;
  }

  resolveTarget(keyOrTarget) {
    if (keyOrTarget && typeof keyOrTarget === 'object') {
      if (keyOrTarget.key) return keyOrTarget;
      if (keyOrTarget.type && (keyOrTarget.receiverId != null || keyOrTarget.dialogId != null)) return keyOrTarget;
    }
    const key = String(keyOrTarget || '');
    const hit = this._targets.find((t) => t.key === key);
    if (!hit) throw new Error('会话不存在: ' + key);
    return hit;
  }

  // 建立 IM 长连接（登录后调用一次即可；断线会自动重连）
  async connect() {
    if (this._im && this._im.connected && (!this._im.alive || this._im.alive())) return this._im;
    if (this._connecting) return this._connecting;
    this._closedByUser = false;
    this._connecting = (async () => {
      const targets = await this.getTargets(true);
      if (!targets.length) throw new Error('会话列表为空，暂不连接 IM');
      const im = new ImClient(this.client.cfg);
      im.on('error', (e) => this.client._emitError(e));
      im.on('message', (m) => this._onMessage(m));
      im.on('close', () => {
        if (this._im === im) this._im = null;
        this.client.emit('im:disconnected');
        if (!this._closedByUser && this.autoReconnect) {
          clearTimeout(this._reconnectTimer);
          this._reconnectTimer = setTimeout(() => {
            this.connect().catch((e) => this.client._emitError(e));
          }, this.reconnectDelay);
          if (this._reconnectTimer.unref) this._reconnectTimer.unref();
        }
      });
      await im.connect();
      this._im = im;
      this.client.cfg.imAccountId = im.imAccountId;
      this.client._save();
      this.client.emit('im:connected', { imAccountId: im.imAccountId });
      return im;
    })();
    try {
      return await this._connecting;
    } finally {
      this._connecting = null;
    }
  }

  async _ensureIM() {
    if (this._im && this._im.connected && (!this._im.alive || this._im.alive())) return this._im;
    return this.connect();
  }

  _pushHistory(key, entry) {
    if (!key) return;
    const list = this._history.get(key) || [];
    list.push(entry);
    if (list.length > HISTORY_MAX) list.splice(0, list.length - HISTORY_MAX);
    this._history.set(key, list);
  }

  _applyPushStatus(watchId, type, data) {
    const cfg = this.client.cfg;
    const now = Date.now();
    const patch = { lastSeenAt: now };
    if (type === 27 && data && data.battery != null) {
      patch.battery = Number(data.battery);
      patch.batteryAt = now;
    } else if ((type === 11031 || type === 39000010) && data && (data.latitude != null || data.longitude != null)) {
      patch.lastLat = data.latitude;
      patch.lastLng = data.longitude;
      patch.lastAddress = data.poiNew || data.descNew || '';
      patch.lastLocAt = data.createTime || data.locationPushTime || now;
    } else if (type === 30 || type === 35 || type === 47) {
      patch.needRefresh = true;
    }
    cfg.watchStatus = cfg.watchStatus || {};
    cfg.watchStatus[watchId] = Object.assign({}, cfg.watchStatus[watchId] || {}, patch);
    this.client._save();
  }

  _onMessage(m) {
    const b = m.body || {};
    if (isBusinessMessage(m)) {
      const type = Number(b.type);
      const data = parsePushContent(b);
      const watchId = b.watchId || m.watchId || '';
      if (watchId) this._applyPushStatus(watchId, type, data);
      this.client.emit('push', { type, watchId, data, raw: m });
      return;
    }
    const selfId = this._im && this._im.imAccountId != null
      ? String(this._im.imAccountId)
      : String(this.client.cfg.imAccountId || '');
    const msgImId = m.imAccountId != null ? String(m.imAccountId) : '';
    if (selfId && msgImId && selfId === msgImId) return;

    const parsed = parseMessage(m.msgType, m.raw);
    const text = describe(parsed);
    const targetKey = matchChatKey(this._targets, m);
    const entry = {
      targetKey,
      kind: parsed.kind,
      text,
      url: mediaUrl(parsed),
      msgType: m.msgType,
      contentType: m.contentType,
      msgId: m.msgId,
      createTime: m.createTime,
      source: m.source,
      time: m.createTime || Date.now(),
      parsed,
      raw: m.raw,
      body: b,
    };
    if (targetKey) {
      this._pushHistory(targetKey, Object.assign({ self: false }, entry));
    }
    this.client.emit('message', entry);
  }

  async _send(target, obj, msgType) {
    const t = this.resolveTarget(target);
    const im = await this._ensureIM();
    const r = t.type === 'single'
      ? await im.sendSinglePayload(t.receiverId, obj, msgType || 1)
      : await im.sendGroupPayload(t.dialogId, im.imAccountId, obj, msgType || 1);
    if (!r || !r.ok) throw new Error((r && (r.desc || r.code)) || '发送失败');
    return { ok: true, code: r.code, target: t };
  }

  // 给某个会话发文本。key 可以是 's:xxx' / 'g:xxx'，也可以直接传 getTargets() 里的对象
  async sendText(target, text) {
    const content = String(text == null ? '' : text);
    if (!content.trim()) throw new Error('内容不能为空');
    const r = await this._send(target, buildText(content), 1);
    this._pushHistory(r.target.key, { self: true, kind: 'text', text: content, time: Date.now() });
    return r;
  }

  async sendLocation(target, { latitude, longitude, poi } = {}) {
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error('经纬度不正确');
    const p = String(poi || '');
    const r = await this._send(target, buildLocation(lat, lng, p), 1);
    this._pushHistory(r.target.key, {
      self: true, kind: 'location', text: '[位置] ' + (p || (lat + ',' + lng)), time: Date.now(),
    });
    return r;
  }

  // index 从 1 开始（对应 EMOJI_PRESET.emojis），也可以传表情 code
  async sendEmoji(target, indexOrCode) {
    let preset = null;
    if (typeof indexOrCode === 'string') {
      preset = EMOJI_PRESET.emojis.find((e) => e.code === indexOrCode) || null;
    } else {
      preset = EMOJI_PRESET.emojis[Number(indexOrCode) - 1] || null;
    }
    if (!preset) throw new Error('表情不存在');
    const r = await this._send(target, buildEmoji(preset), 1);
    this._pushHistory(r.target.key, {
      self: true, kind: 'emoji', text: '[表情] ' + (preset.desc || preset.code), time: Date.now(),
    });
    return r;
  }

  // 高级用法：直接发 message.js 构造的任意载荷（如自定义卡片），不校验内容
  async sendPayload(target, obj, msgType = 1) {
    return this._send(target, obj, msgType);
  }

  getHistory(key) {
    return (this._history.get(String(key || '')) || []).slice();
  }

  clearHistory(key) {
    if (key == null) this._history.clear();
    else this._history.delete(String(key));
  }

  // 主动断开，不再自动重连
  async disconnect() {
    this._closedByUser = true;
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;
    if (this._im) {
      try { this._im.close(); } catch (e) { /* ignore */ }
      this._im = null;
    }
  }
}

module.exports = {
  Chat, matchChatKey, isBusinessMessage, parsePushContent, TARGETS_TTL, HISTORY_MAX,
};
