'use strict';

// JZClientForNode 的对外 SDK 入口。
//
// 设计目标：
//   - 第三方项目 `const { JZClient } = require('jzclient-for-node')` 即可接入
//   - 登录 / 手表 / 定位 / 健康 / 联系人 / 聊天 等常用能力有高层方法
//   - 其余 100+ 个平台接口统一走 `client.call('方法名', ...参数)` 或 `client.api`
//   - 默认复用 `~/.watch-parent-cli/config.json`，也可指定独立 configDir 或 memory 模式
//   - 不依赖 CLI / WebUI / 插件系统，零第三方依赖

const { EventEmitter } = require('events');
const device = require('../src/device');
const sso = require('../src/sso');
const log = require('../src/logger');
const { ApiClient, MODULES } = require('../src/api');
const { selectBattery, selectOnline } = require('../src/watch-status-selection');
const { ApiError, LoginChallengeError, parseData } = require('./errors');
const { Chat } = require('./chat');

class JZClient extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.opts = opts || {};
    // configDir: 配置目录；memory: true 时完全不读写磁盘
    this.persist = this.opts.memory === true ? false : this.opts.persist !== false;
    this.configDir = this.persist
      ? (this.opts.configDir || process.env.JZ_CONFIG_DIR || undefined)
      : null;
    if (this.opts.logLevel) log.configure({ level: String(this.opts.logLevel) });

    this.cfg = device.load(this.configDir);
    device.ensureIdentity(this.cfg, this.configDir, this.persist);
    this.api = new ApiClient(this.cfg);
    this.chat = new Chat(this, {
      autoReconnect: this.opts.autoReconnect,
      reconnectDelay: this.opts.reconnectDelay,
    });
  }

  _save() {
    if (this.persist) device.save(this.cfg, this.configDir);
  }

  _emitError(err) {
    const e = err instanceof Error ? err : new Error(String(err));
    if (this.listenerCount('error') > 0) this.emit('error', e);
    else log.warn('sdk', e.message);
  }

  // ===== 会话状态 =====

  isLoggedIn() {
    return !!this.cfg.token;
  }

  getToken() {
    return this.cfg.token || '';
  }

  getConfigFile() {
    return this.persist ? device.configFile(this.configDir) : null;
  }

  _clearSession() {
    const cfg = this.cfg;
    cfg.token = null;
    cfg.mobileId = null;
    cfg.authId = null;
    cfg.ssoRsaKey = null;
    cfg.imAccountId = null;
    cfg.imSyncKey = 0;
    cfg.watchStatus = {};
    this._save();
    this.api = new ApiClient(cfg);
    this._watches = null;
    this.chat._targets = [];
    this.chat._targetsAt = 0;
    this.chat.clearHistory();
  }

  // 登录成功后写入票据、刷新账号信息
  async _applyTicket(account, data, rsaKey) {
    const cfg = this.cfg;
    cfg.token = typeof data === 'string' ? data : JSON.stringify(data);
    cfg.userName = account;
    if (rsaKey) cfg.ssoRsaKey = rsaKey;
    try { cfg.authId = JSON.parse(cfg.token).accountId; } catch (e) { /* ignore */ }
    this._save();
    this.api = new ApiClient(cfg);
    this._watches = null;
    this.chat._targets = [];
    this.chat._targetsAt = 0;
    this.chat.clearHistory();

    const init = await this.call('getMobileInit');
    const acc = (init && init.mobileAccount) || {};
    if (acc.id) cfg.mobileId = acc.id;
    if (acc.authId) cfg.authId = acc.authId;
    this._save();
    return init;
  }

  // 账号密码登录。新设备会抛 LoginChallengeError（code=010410），
  // 用 getSecurityQuestions / answerSecurityQuestion 完成验证后再继续。
  async login(account, password) {
    if (!account || !password) throw new TypeError('login(account, password) 需要账号和密码');
    const r = await sso.loginByPassword(this.cfg, String(account), String(password));
    const j = (r && r.json) || {};
    if (j.code === '000001') {
      const init = await this._applyTicket(String(account), j.data, r.rsaKey);
      return { account: String(account), data: init };
    }
    if (j.code === '010410') {
      throw new LoginChallengeError(parseData(j.data), String(account));
    }
    throw new ApiError(j.code, j.desc, j.data, r);
  }

  // 新设备验证：拉取密保问题列表
  async getSecurityQuestions({ account, checkCode, changeDeviceType = 0 } = {}) {
    const acc = account || this.cfg.userName;
    if (!acc || !checkCode) throw new TypeError('需要 account 和 checkCode');
    const r = await sso.getSecurityQuestions(this.cfg, {
      userName: String(acc), checkCode, changeDeviceType,
    });
    const j = (r && r.json) || {};
    if (j.code !== '000001') throw new ApiError(j.code, j.desc, j.data, r);
    const data = parseData(j.data);
    return Array.isArray(data.securityQuestions) ? data.securityQuestions : [];
  }

  // 新设备验证：回答密保问题并换取登录票据。
  // 换票失败时如果传了 password，会按 CLI 同样的逻辑退回账密重登一次。
  async answerSecurityQuestion({ account, checkCode, questionId, answer, password, changeDeviceType = 0 } = {}) {
    const acc = account || this.cfg.userName;
    if (!acc || !checkCode || questionId == null || !answer) {
      throw new TypeError('需要 account、checkCode、questionId 和 answer');
    }
    const vr = await sso.validateSecurityQuestion(this.cfg, {
      userName: String(acc), checkCode, questionId, answer: String(answer), changeDeviceType,
    });
    const vj = (vr && vr.json) || {};
    if (vj.code !== '000001') throw new ApiError(vj.code, vj.desc, vj.data, vr);

    const cr = await sso.changeDeviceLoginRetry(this.cfg, {
      mobilePhone: String(acc),
      checkCode,
      checkType: 4,
      changeDeviceType,
      randCode: '',
    });
    const cj = (cr && cr.json) || {};
    if (cj.code === '000001') {
      const init = await this._applyTicket(String(acc), cj.data, cr.rsaKey);
      return { account: String(acc), data: init };
    }
    if (password) {
      const rr = await sso.loginByPassword(this.cfg, String(acc), String(password));
      const rj = (rr && rr.json) || {};
      if (rj.code === '000001') {
        const init = await this._applyTicket(String(acc), rj.data, rr.rsaKey);
        return { account: String(acc), data: init };
      }
      throw new ApiError(rj.code, rj.desc, rj.data, rr);
    }
    throw new ApiError(cj.code, cj.desc, cj.data, cr);
  }

  // 直接导入已有票据（例如从 CLI/WebUI 的配置里复用），跳过登录流程
  async setToken(token, account) {
    if (!token) throw new TypeError('token 不能为空');
    const init = await this._applyTicket(account || this.cfg.userName || '', token, null);
    return { account: this.cfg.userName || '', data: init };
  }

  async logout() {
    await this.chat.disconnect();
    this._clearSession();
  }

  // ===== 通用 API 调用 =====

  // 调用 ApiClient 上任意方法，成功返回 data，失败抛 ApiError
  async call(method, ...args) {
    const fn = this.api && this.api[method];
    if (typeof fn !== 'function') throw new TypeError('未知的接口方法: ' + method);
    const r = await fn.apply(this.api, args);
    const j = (r && r.json) || null;
    if (!j) throw new ApiError('000000', '无响应', null, r);
    if (j.code !== '000001') {
      const expired = j.code === '010406' || (r && r.parentSessionExpired);
      if (expired) {
        this._clearSession();
        this.emit('session:expired');
      }
      throw new ApiError(j.code, expired ? '登录已过期，请重新登录' : j.desc, j.data, r);
    }
    return j.data;
  }

  // 不抛异常的版本，失败返回 null
  async callSafe(method, ...args) {
    try { return await this.call(method, ...args); } catch (e) { return null; }
  }

  // ===== 账号与手表 =====

  async getAccount() {
    const data = await this.call('getMobileInit');
    const acc = (data && data.mobileAccount) || {};
    if (acc.id) this.cfg.mobileId = acc.id;
    if (acc.authId) this.cfg.authId = acc.authId;
    this._save();
    return data;
  }

  // 手表列表（含每块表的资料与最近一次推送的电量/位置）
  async getWatches({ refresh = true } = {}) {
    if (!refresh && this._watches) return this._watches;
    const data = await this.getAccount();
    const raw = (data && data.mobileWatchs) || [];
    const list = [];
    for (const w of raw) {
      const d = (await this.callSafe('getWatchAccount', w.watchId)) || {};
      const st = (this.cfg.watchStatus && this.cfg.watchStatus[w.watchId]) || {};
      const bat = selectBattery({
        apiValue: d.battery, pushValue: st.battery, pushAt: st.batteryAt, pushTimeKind: 'received',
      });
      list.push({
        watchId: w.watchId,
        relationId: w.id,
        salutation: w.salutation || '',
        name: d.name || '',
        model: d.model || '',
        number: d.number || '',
        battery: bat.battery,
        batterySource: bat.batterySource,
        batteryAt: bat.batteryAt,
        online: selectOnline(d.online, d.watchOnline),
        firmware: d.firmware || '',
        imei: d.imei || '',
        lossSwitch: d.lossSwitch != null ? Number(d.lossSwitch) : 0,
        lastSeenAt: st.lastSeenAt || null,
        lastLocation: st.lastLat != null
          ? { latitude: st.lastLat, longitude: st.lastLng, address: st.lastAddress || '', time: st.lastLocAt || null }
          : null,
      });
    }
    this._watches = list;
    return list;
  }

  async getWatch(watchId) {
    return this.call('getWatchAccount', watchId);
  }

  // ===== 常用业务便捷方法（返回 data；更多接口用 client.call） =====

  async getLocation(watchId) {
    return this.call('getWatchLocation', watchId);
  }

  async getAllLocations() {
    return this.call('getAllWatchLocations');
  }

  async getLocationTrack(watchId, locationTime) {
    return this.call('getLocationTrack', watchId, locationTime);
  }

  async getHealth(watchId, date) {
    return this.call('getHealthHome', watchId, date);
  }

  async getSport(watchId, date) {
    return this.call('getSportHome', watchId, date);
  }

  async getContacts(watchId) {
    return this.call('getContacts', watchId);
  }

  async getAlarms(watchId) {
    return this.call('getAlarms', watchId);
  }

  async getGuardStatus(watchId) {
    return this.call('getGuardStatus', watchId);
  }

  async getDangerAreas(watchId) {
    return this.call('getDangerAreas', watchId);
  }

  async getWatchFriends(watchId) {
    return this.call('getWatchFriends', watchId);
  }

  // 释放资源：断开 IM 与重连定时器
  async close() {
    await this.chat.disconnect();
  }
}

module.exports = { JZClient, ApiError, LoginChallengeError, MODULES };
