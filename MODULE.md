# JZClientForNode Node.js SDK

把本项目当模块嵌进你自己的 Node.js 项目，直接调用家长端的能力（账号、手表、定位、健康、联系人、微聊收发等）。

- 零第三方依赖，CommonJS，Node.js >= 18
- 不依赖 CLI / WebUI / 插件系统，单独 `require` 就能用
- 完整保留底层 131 个平台接口，同时提供常用能力的高层封装

## 安装 / 引入

在本仓库里开发时直接引用即可（或 `npm install github:laolibuhuifei/JZclient-for-node`）：

```js
const { JZClient, ApiError, LoginChallengeError } = require('jzclient-for-node');
```

```js
const client = new JZClient();
```

构造参数（均可省略）：

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `configDir` | `string` | `~/.watch-parent-cli`（或环境变量 `JZ_CONFIG_DIR`） | 配置目录，登录票据 / 设备标识保存在其中的 `config.json` |
| `memory` | `boolean` | `false` | `true` 时完全不读写磁盘，只保留内存会话（适合一次性脚本 / 测试） |
| `logLevel` | `string` | 静默 | `debug` / `info` / `warn` / `error` / `silent` |
| `autoReconnect` | `boolean` | `true` | 微聊长连接断开后是否自动重连 |
| `reconnectDelay` | `number` | `5000` | 重连间隔（毫秒） |

> 默认复用 `~/.watch-parent-cli/config.json`，也就是说如果这台机器上已经用 CLI/WebUI 登录过，新 `JZClient` 直接就是已登录状态。第三方项目建议传自己的 `configDir` 隔离，例如 `new JZClient({ configDir: './.jz-data' })`。

## 快速开始

```js
const { JZClient, LoginChallengeError } = require('jzclient-for-node');

const client = new JZClient({ configDir: './.jz-data' });

if (!client.isLoggedIn()) {
  try {
    await client.login('13800000000', '你的密码');
  } catch (e) {
    if (e instanceof LoginChallengeError) {
      // 新设备首次登录，需要密保验证，见下一节
      console.log('需要安全验证，checkCode =', e.challenge.checkCode);
      return;
    }
    throw e;
  }
}

// 1) 手表列表
const watches = await client.getWatches();
console.log(watches.map((w) => `${w.watchId} ${w.name} 电量${w.battery}% 在线:${w.online}`));

const watchId = watches[0].watchId;

// 2) 定位 / 健康 / 联系人（高层封装）
const loc = await client.getLocation(watchId);
const health = await client.getHealth(watchId);
const contacts = await client.getContacts(watchId);

// 3) 聊天：连接微聊，监听消息，发送文本
await client.chat.connect();
client.on('message', (msg) => {
  console.log('[消息]', msg.targetKey, msg.kind, msg.text, msg.url);
});

const targets = await client.chat.getTargets();
console.log(targets); // [{ key: 's:1001', type: 'single', name: '宝贝', receiverId: 1001 }, { key: 'g:666', type: 'group', ... }]
await client.chat.sendText(targets[0].key, '你好，宝贝');
```

## 新设备登录验证（010410）

账号在新设备首次登录时，`login()` 会抛出 `LoginChallengeError`，`e.challenge` 是服务端返回的数据（含 `checkCode`、`checkTypes` 等）：

```js
try {
  await client.login(account, password);
} catch (e) {
  if (!(e instanceof LoginChallengeError)) throw e;
  const checkCode = e.challenge.checkCode;

  // 1) 拉取密保问题
  const questions = await client.getSecurityQuestions({ account, checkCode });
  // [{ questionId, question: '手表天才号', content: '...' }, ...]

  // 2) 回答其中一题（password 可选：换票失败时兜底重新账密登录）
  await client.answerSecurityQuestion({
    account,
    checkCode,
    questionId: questions[0].questionId,
    answer: '答案',
    password,
  });
}
```

## 会话管理

```js
client.isLoggedIn();      // 当前是否持有登录票据
client.getToken();        // 登录票据（注意保密）
client.getConfigFile();   // 配置文件路径；memory 模式返回 null

// 导入已有票据（例如从 CLI/WebUI 配置里复用）
await client.setToken(tokenString, account);

await client.getAccount();               // 刷新账号信息，返回 getMobileInit 的 data
await client.getWatches({ refresh });    // 手表列表（含电量/在线/最近推送位置）
await client.getWatch(watchId);          // 单块手表资料

await client.logout();                   // 退出登录并清空本地票据
await client.close();                    // 断开 IM / 重连定时器（进程退出前调用）
```

`getWatches()` 返回的每一项：

```js
{
  watchId, relationId, salutation, name, model, number,
  battery, batterySource, batteryAt,
  online,                 // true / false / null（未知）
  firmware, imei, lossSwitch,
  lastSeenAt,             // 最近一次收到平台推送的本机时间
  lastLocation,           // { latitude, longitude, address, time } 或 null
}
```

## 事件

`JZClient` 继承自 `EventEmitter`：

| 事件 | 参数 | 说明 |
| --- | --- | --- |
| `message` | `{ targetKey, kind, text, url, msgType, contentType, msgId, createTime, source, parsed, raw, body }` | 收到聊天消息（已过滤自己发的和账号级业务推送） |
| `push` | `{ type, watchId, data, raw }` | 账号级业务推送（电量 27、位置 11031/39000010、资料 30/35/47、好友申请 88 等） |
| `im:connected` | `{ imAccountId }` | 微聊连接成功 |
| `im:disconnected` | — | 微聊断开（会自动重连） |
| `session:expired` | — | 接口返回 010406，本地票据已清空 |
| `error` | `Error` | 没有监听 `error` 时只写日志，不会让进程崩溃 |

## 聊天（`client.chat`）

```js
await client.chat.connect();                    // 登录后调用一次；断线自动重连
client.chat.connected;                          // 当前是否在线
await client.chat.getTargets(force);            // 会话列表（单聊/家庭群），缓存 60 秒
await client.chat.sendText(target, '你好');     // target 可以是 's:1001' / 'g:666' 或 targets 里的对象
await client.chat.sendLocation(target, { latitude: 30.2, longitude: 120.1, poi: '家' });
await client.chat.sendEmoji(target, 1);         // 序号从 1 开始，也可以传表情 code
await client.chat.sendPayload(target, obj);     // 高级：直接发 message.js 构造的载荷

client.chat.getHistory(targetKey);              // 最近 200 条内存历史（含自己发的）
client.chat.clearHistory(targetKey?);
await client.chat.disconnect();                 // 主动断开且不再重连
```

`kind` 取值见 `src/message.js`：`text` / `emoji` / `photo` / `voice` / `video` / `location` / `relay_h5` / `red_packet` / `withdraw` 等。

## 通用接口调用（全部 131 个平台接口）

`client.call(method, ...args)` 调用 `src/api.js` 里 `ApiClient` 的任意方法，**自动解包**：成功返回 `json.data`，失败抛 `ApiError`（`e.code` / `e.desc` / `e.data`）。例如：

```js
const data = await client.call('getContacts', watchId);
const data2 = await client.call('addAlarm', { watchId, /* ... */ });
const data3 = await client.call('updateWatchAttributes', watchId, { lossSwitch: 1 });
const data4 = await client.call('getDialogAccounts');

// 不抛异常的版本
const maybe = await client.callSafe('getWatchLocation', watchId);
```

需要原始响应（含 `status`、`json`、`text`）时直接用 `client.api`：

```js
const r = await client.api.getMobileInit(); // { status, headers, text, json }
```

### 常用接口方法索引

- **账号/手表**：`getMobileInit` `getMobileAccount` `getWatchAccount` `updateBabyName` `updateBabyRealName` `updateWatchAttributes` `updateWatchAccount` `getWatchMembers` `getWatchRelations` `unbind`
- **定位/安全区/丢表**：`getWatchLocation` `getAllWatchLocations` `getLocationTrack` `getGuardStatus` `getCommonAreas` `getDangerAreas` `addDangerArea` `deleteDangerArea` `setLossSwitch` `getLostPhotos` `getLostWifi` `getLostMessage` `setLostMessage` `playLostSound`
- **健康/运动**：`getHealthHome` `getSportHome` `getSleepDetail` `getTemperature` `getHeartRate` `getWatchCharges` `getEndurance` `changeEndurance` `updateEnduranceSetting`
- **联系人/好友**：`getContacts` `getContactMaxNum` `addContact` `updateContact` `deleteContact` `getWatchFriends` `deleteWatchFriend` `agreeFriendApply` `getGeniusCommand` `getGeniusConfig` `getGeniusAccount`
- **聊天/会话**：`getDialogAccounts` `getNoticeNew` `getNoticeContent`
- **应用/设置**：`getUserApps` `getStoreApps` `getAppAuthorities` `getAlarms` `addAlarm` `updateAlarm` `deleteAlarm` `getVolume` `updateVolume` `getWatchWifiList` `getWatchWifiMax` `getWatchLanguages` `setWatchLanguage` `getGlobalTimeZones` `setWatchTimeZone` `getModuleSwitches`
- **时间管理/上课禁用/系统模式**：`getTimeManageList` `addTimeManage` `updateTimeManage` `deleteTimeManage` `getClassModes` `addClassMode` `updateClassMode` `deleteClassMode` `setClassDisabled` `getSystemMode` `switchSystemMode` `getInnerModel` `getDisableModeSetting` `updateDisableModeSetting`
- **数据流量/隐私/使用时长**：`getDataFlowLimit` `setDataFlowLimit` `getTodayUse` `getDurationSetting` `updateDurationSetting` `getSubSwitches` `getPrivacyItems` `updatePrivacyItem` `getParentAuditSwitch` `setParentAuditSwitch` `getReportSwitch` `updateReportSwitch` `getReceiveType` `updateReceiveType` `getAutoCallSwitch` `updateAutoCallMobileSwitch` `updateAutoCallList`
- **NFC/支付/其他**：`getNfcCards` `getNfcPendingCards` `nfcNotifyWatchAction` `getRefundPage` `getStoreSwitch` `updateStoreSwitch` `getFileUrls` `getBaiduNetdisk` `getBeforeSchool` `updateBeforeSchool` `getAccessibility` `getAuthorizes`

完整方法签名与参数以 `src/api.js` 里的注释为准（每个方法都有中文说明）。

## 错误处理

```js
const { ApiError, LoginChallengeError } = require('jzclient-for-node');

try {
  await client.call('getContacts', watchId);
} catch (e) {
  if (e instanceof LoginChallengeError) {
    // 需要新设备安全验证
  } else if (e instanceof ApiError) {
    console.log(e.code, e.desc); // 例如 '000004' '请求参数无效'
  } else {
    throw e;
  }
}
```

- 业务错误码：`000001` 成功、`000004` 参数无效、`010406` 登录过期、`010410` 新设备需验证、`010402` 账号或密码错误等
- 接口返回 `010406` 时 SDK 会自动清空本地票据并触发 `session:expired`

## 注意事项

- 这是非官方客户端，请只操作你自己有权管理的账号和手表，遵守项目 README 的免责声明
- `login()` 会消耗新设备验证次数，请妥善保存 `configDir` 下的配置，不要反复登录
- 默认零依赖；调用 `headless` / B 站点播 / 视频通话等进阶能力需要另外安装 Chromium、ffmpeg（见主 README）
- 发消息、改设置等写操作有频率限制，脚本里请自行控制节奏

## 示例

完整可运行示例见 [`examples/basic.js`](examples/basic.js)：

```bash
JZ_ACCOUNT=13800000000 JZ_PASSWORD=xxx node examples/basic.js
```
