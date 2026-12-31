'use strict';

// SDK（lib/）回归：不联网，只验证对外 API 的组装、错误处理与会话/聊天逻辑。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sdk = require('../lib');
const device = require('../src/device');
const sso = require('../src/sso');
const { ApiClient } = require('../src/api');
const { Chat, matchChatKey, isBusinessMessage, parsePushContent } = require('../lib/chat');
const { JZClient, ApiError, LoginChallengeError } = sdk;

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jzsdk-'));
}

function ok(data) {
  return { json: { code: '000001', desc: '成功', data } };
}

test('入口导出完整且版本号与 package.json 一致', () => {
  assert.equal(typeof JZClient, 'function');
  assert.equal(typeof ApiError, 'function');
  assert.equal(typeof LoginChallengeError, 'function');
  assert.equal(typeof Chat, 'function');
  assert.equal(sdk.version, require('../package.json').version);
  assert.ok(sdk.MODULES && typeof sdk.MODULES === 'object');
});

test('memory 模式不读写磁盘，自动补齐设备身份', () => {
  const c = new JZClient({ memory: true });
  assert.equal(c.persist, false);
  assert.equal(c.getConfigFile(), null);
  assert.equal(c.isLoggedIn(), false);
  assert.ok(c.cfg.deviceId);
  assert.ok(c.cfg.ssoMac);
  assert.ok(c.cfg.mac);
  assert.ok(c.cfg.imDeviceId);
  assert.equal(typeof c.call, 'function');
  assert.ok(c.chat instanceof Chat);
});

test('configDir 可隔离配置目录，并能读回已保存的票据', () => {
  const dir = tmpDir();
  try {
    const a = new JZClient({ configDir: dir });
    a.cfg.token = 'tok-abc';
    a.cfg.userName = '13800000000';
    a._save();
    const file = path.join(dir, 'config.json');
    assert.ok(fs.existsSync(file));
    assert.equal(a.getConfigFile(), file);

    const b = new JZClient({ configDir: dir });
    assert.equal(b.isLoggedIn(), true);
    assert.equal(b.getToken(), 'tok-abc');
    assert.equal(b.cfg.userName, '13800000000');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('device.load/save 支持目录参数，默认行为不变', () => {
  const dir = tmpDir();
  try {
    const cfg = device.load(dir);
    cfg.token = 't1';
    device.save(cfg, dir);
    assert.equal(device.load(dir).token, 't1');
    assert.equal(device.configFile(dir), path.join(dir, 'config.json'));
    assert.equal(device.configFile(), device.CONFIG_FILE);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('call() 成功返回 data，失败抛 ApiError', async () => {
  const c = new JZClient({ memory: true });
  c.api.fakeOk = async (x) => ok({ echo: x });
  c.api.fakeFail = async () => ({ json: { code: '000004', desc: '参数无效', data: null } });

  assert.deepEqual(await c.call('fakeOk', 42), { echo: 42 });
  await assert.rejects(() => c.call('fakeFail'), (e) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.code, '000004');
    assert.equal(e.desc, '参数无效');
    return true;
  });
  await assert.rejects(() => c.call('notExists'), TypeError);
  assert.equal(await c.callSafe('fakeFail'), null);
});

test('登录过期（010406）会清空票据并触发 session:expired', async () => {
  const c = new JZClient({ memory: true });
  c.cfg.token = 'expired-token';
  c.api.fakeExpired = async () => ({ json: { code: '010406', desc: '登录已过期' } });
  let fired = 0;
  c.on('session:expired', () => { fired++; });

  await assert.rejects(() => c.call('fakeExpired'), (e) => e instanceof ApiError && e.code === '010406');
  assert.equal(fired, 1);
  assert.equal(c.isLoggedIn(), false);
});

test('getWatches 汇总手表资料与推送状态', async () => {
  const c = new JZClient({ memory: true });
  c.api.getMobileInit = async () => ok({
    mobileAccount: { id: 7, authId: 'auth-7' },
    mobileWatchs: [{ id: 99, watchId: 'W1', salutation: '宝贝' }],
  });
  c.api.getWatchAccount = async (watchId) => {
    assert.equal(watchId, 'W1');
    return ok({ name: '小天才', model: 'Z7', battery: 80, online: true, firmware: '1.2.3' });
  };
  c.cfg.watchStatus = { W1: { lastSeenAt: 111, lastLat: 30.1, lastLng: 120.2, lastAddress: '家' } };

  const list = await c.getWatches();
  assert.equal(list.length, 1);
  assert.equal(list[0].watchId, 'W1');
  assert.equal(list[0].relationId, 99);
  assert.equal(list[0].name, '小天才');
  assert.equal(list[0].battery, 80);
  assert.equal(list[0].online, true);
  assert.equal(list[0].lastSeenAt, 111);
  assert.deepEqual(list[0].lastLocation, { latitude: 30.1, longitude: 120.2, address: '家', time: null });
  assert.equal(c.cfg.mobileId, 7);
});

test('login 成功写入票据；新设备 010410 抛 LoginChallengeError', async () => {
  const c = new JZClient({ memory: true });
  const origLogin = sso.loginByPassword;
  const origInit = ApiClient.prototype.getMobileInit;
  try {
    ApiClient.prototype.getMobileInit = async () => ok({
      mobileAccount: { id: 1, authId: 'a1' }, mobileWatchs: [],
    });

    sso.loginByPassword = async () => ({
      json: { code: '000001', desc: '成功', data: { accountId: '100', token: 'x' } },
      rsaKey: 'RSA',
    });
    const r = await c.login('13800000000', 'pw');
    assert.equal(r.account, '13800000000');
    assert.equal(c.isLoggedIn(), true);
    // 拉完 getMobileInit 后以服务端返回的 authId 为准（和 CLI 一致）
    assert.equal(c.cfg.authId, 'a1');
    assert.equal(c.cfg.mobileId, 1);
    assert.equal(JSON.parse(c.getToken()).accountId, '100');

    sso.loginByPassword = async () => ({
      json: { code: '010410', desc: '换设备', data: JSON.stringify({ checkCode: 'c1', checkTypes: [4] }) },
    });
    await assert.rejects(() => c.login('13800000000', 'pw'), (e) => {
      assert.ok(e instanceof LoginChallengeError);
      assert.equal(e.code, '010410');
      assert.equal(e.challenge.checkCode, 'c1');
      assert.equal(e.account, '13800000000');
      return true;
    });
  } finally {
    sso.loginByPassword = origLogin;
    ApiClient.prototype.getMobileInit = origInit;
  }
});

test('getSecurityQuestions / answerSecurityQuestion 走通换票流程', async () => {
  const c = new JZClient({ memory: true });
  const origQ = sso.getSecurityQuestions;
  const origV = sso.validateSecurityQuestion;
  const origC = sso.changeDeviceLoginRetry;
  const origInit = ApiClient.prototype.getMobileInit;
  try {
    ApiClient.prototype.getMobileInit = async () => ok({ mobileAccount: { id: 2, authId: 'a2' }, mobileWatchs: [] });
    sso.getSecurityQuestions = async () => ({
      json: { code: '000001', data: JSON.stringify({ securityQuestions: [{ questionId: 1, question: '手表天才号' }] }) },
    });
    const qs = await c.getSecurityQuestions({ account: '13800000000', checkCode: 'c1' });
    assert.equal(qs.length, 1);
    assert.equal(qs[0].question, '手表天才号');

    sso.validateSecurityQuestion = async () => ({ json: { code: '000001' } });
    sso.changeDeviceLoginRetry = async () => ({
      json: { code: '000001', data: { accountId: '200' } }, rsaKey: 'RSA2',
    });
    const r = await c.answerSecurityQuestion({
      account: '13800000000', checkCode: 'c1', questionId: 1, answer: '123456',
    });
    assert.equal(r.account, '13800000000');
    assert.equal(c.cfg.authId, 'a2');
    assert.equal(c.cfg.mobileId, 2);
    assert.equal(c.isLoggedIn(), true);
  } finally {
    sso.getSecurityQuestions = origQ;
    sso.validateSecurityQuestion = origV;
    sso.changeDeviceLoginRetry = origC;
    ApiClient.prototype.getMobileInit = origInit;
  }
});

test('会话匹配与业务推送判断', () => {
  const targets = [
    { key: 's:1001', type: 'single', receiverId: 1001 },
    { key: 'g:666', type: 'group', dialogId: '666', aliasIds: ['666', '555'] },
  ];
  assert.equal(matchChatKey(targets, { dialogId: 0, imAccountId: 1001 }), 's:1001');
  assert.equal(matchChatKey(targets, { dialogId: 555, imAccountId: 255 }), 'g:666');
  assert.equal(matchChatKey(targets, { dialogId: 999, imAccountId: 999 }), null);

  assert.equal(isBusinessMessage({ contentType: 0, dialogId: 0, imAccountId: 0, body: { type: 27, content: '{"battery":80}' } }), true);
  assert.equal(isBusinessMessage({ contentType: 0, dialogId: 0, imAccountId: 0, body: { type: 27, msgNewType: 27 } }), false);
  assert.equal(isBusinessMessage({ contentType: 1000, dialogId: 5, imAccountId: 1001, body: { type: 1 } }), false);
  assert.deepEqual(parsePushContent({ content: '{"battery":80}' }), { battery: 80 });
  assert.equal(parsePushContent({ content: 'not-json' }), null);
});

test('chat 发送文本：单聊/群聊载荷与历史记录', async () => {
  const c = new JZClient({ memory: true });
  const sent = [];
  c.chat._targets = [
    { key: 's:1001', type: 'single', receiverId: 1001 },
    { key: 'g:666', type: 'group', dialogId: '666' },
  ];
  c.chat._im = {
    connected: true,
    alive: () => true,
    imAccountId: 500,
    sendSinglePayload: async (rid, obj, msgType) => { sent.push(['single', rid, obj, msgType]); return { ok: true, code: 200 }; },
    sendGroupPayload: async (did, selfId, obj, msgType) => { sent.push(['group', did, selfId, obj, msgType]); return { ok: true, code: 200 }; },
  };

  await c.chat.sendText('s:1001', '你好');
  assert.equal(sent[0][0], 'single');
  assert.equal(sent[0][1], 1001);
  assert.equal(sent[0][2].text, '你好');
  assert.equal(sent[0][3], 1);

  await c.chat.sendText('g:666', '大家好');
  assert.equal(sent[1][0], 'group');
  assert.equal(sent[1][1], '666');
  assert.equal(sent[1][2], 500);
  assert.equal(sent[1][3].text, '大家好');

  const singleHist = c.chat.getHistory('s:1001');
  assert.equal(singleHist.length, 1);
  assert.equal(singleHist[0].self, true);
  assert.equal(singleHist[0].text, '你好');
  assert.equal(c.chat.getHistory('g:666')[0].text, '大家好');

  await assert.rejects(() => c.chat.sendText('s:404', 'x'), /会话不存在/);
  await assert.rejects(() => c.chat.sendText('s:1001', '   '), /内容不能为空/);

  await c.chat.sendLocation('s:1001', { latitude: 30.2, longitude: 120.1, poi: '家' });
  assert.equal(sent[2][2].msgNewType, 7);
  await assert.rejects(() => c.chat.sendLocation('s:1001', { latitude: 'x', longitude: 1 }), /经纬度/);

  await c.chat.sendEmoji('s:1001', 1);
  assert.ok(sent[3][2].text === '[表情]');
  await assert.rejects(() => c.chat.sendEmoji('s:1001', 9999), /表情不存在/);
  c.chat.clearHistory();
  assert.equal(c.chat.getHistory('s:1001').length, 0);
});

test('chat 收到消息：解析文本并写入历史、触发 message 事件', () => {
  const c = new JZClient({ memory: true });
  c.chat._targets = [{ key: 's:1001', type: 'single', receiverId: 1001 }];
  c.chat._im = { imAccountId: 500 };
  c.cfg.imAccountId = 500;

  const events = [];
  c.on('message', (m) => events.push(m));

  const raw = Buffer.from(JSON.stringify({ text: '在吗', content: '在吗', msgNewType: 0 }), 'utf8');
  c.chat._onMessage({
    source: 'push', dialogId: 0, imAccountId: 1001, msgType: 1, contentType: 0,
    msgId: 'm1', createTime: 1700000000000, raw, body: JSON.parse(raw.toString('utf8')),
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].targetKey, 's:1001');
  assert.equal(events[0].kind, 'text');
  assert.equal(events[0].text, '在吗');
  assert.equal(events[0].msgId, 'm1');
  assert.equal(c.chat.getHistory('s:1001').length, 1);
  assert.equal(c.chat.getHistory('s:1001')[0].self, false);

  // 自己发的消息不回显
  c.chat._onMessage({
    source: 'push', dialogId: 0, imAccountId: 500, msgType: 1, contentType: 0,
    msgId: 'm2', createTime: 1700000000001, raw, body: JSON.parse(raw.toString('utf8')),
  });
  assert.equal(events.length, 1);

  // 业务推送走 push 事件并更新状态
  const pushes = [];
  c.on('push', (p) => pushes.push(p));
  const b = { type: 27, watchId: 'W1', content: JSON.stringify({ battery: 66 }) };
  c.chat._onMessage({
    source: 'push', dialogId: 0, imAccountId: 0, msgType: 0, contentType: 0,
    msgId: 'm3', createTime: 1700000000002, raw: Buffer.from(JSON.stringify(b)), body: b,
  });
  assert.equal(events.length, 1);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].type, 27);
  assert.equal(pushes[0].data.battery, 66);
  assert.equal(c.cfg.watchStatus.W1.battery, 66);
});

test('setToken 导入票据并刷新账号信息；logout 清空会话', async () => {
  const c = new JZClient({ memory: true });
  const origInit = ApiClient.prototype.getMobileInit;
  try {
    ApiClient.prototype.getMobileInit = async () => ok({
      mobileAccount: { id: 3, authId: 'a3' }, mobileWatchs: [],
    });
    await c.setToken(JSON.stringify({ accountId: '300' }), '13800000000');
    assert.equal(c.isLoggedIn(), true);
    assert.equal(c.cfg.mobileId, 3);
    await c.logout();
    assert.equal(c.isLoggedIn(), false);
    assert.equal(c.cfg.mobileId, null);
  } finally {
    ApiClient.prototype.getMobileInit = origInit;
  }
});
