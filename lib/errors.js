'use strict';

// SDK 错误类型。保持零依赖，字段简单，方便第三方项目做分支处理。

class ApiError extends Error {
  constructor(code, desc, data, response) {
    const c = code || '000000';
    super(`[${c}] ${desc || '请求失败'}`);
    this.name = 'ApiError';
    this.code = c;
    this.desc = desc || '';
    this.data = data === undefined ? null : data;
    this.response = response || null;
  }
}

// 登录返回 010410：这台设备没登录过，需要先完成安全验证（密保问题等）
class LoginChallengeError extends Error {
  constructor(challenge, account, message) {
    super(message || '该账号在新设备登录，需要先完成安全验证');
    this.name = 'LoginChallengeError';
    this.code = '010410';
    this.challenge = challenge || {};
    this.account = account || '';
  }
}

// 服务端不少接口的 data 是 JSON 字符串，统一转成对象
function parseData(v) {
  if (!v) return {};
  if (typeof v === 'object') return v;
  try {
    const o = JSON.parse(v);
    return o && typeof o === 'object' ? o : {};
  } catch (e) {
    return {};
  }
}

module.exports = { ApiError, LoginChallengeError, parseData };
