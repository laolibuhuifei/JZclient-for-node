'use strict';

// 第三方接入示例：登录 → 列出手表 → 读定位 → 连微聊 → 监听/发送消息
// 用法：JZ_ACCOUNT=手机号 JZ_PASSWORD=密码 node examples/basic.js

const { JZClient, LoginChallengeError } = require('..');

async function main() {
  const client = new JZClient({
    configDir: process.env.JZ_CONFIG_DIR || undefined,
    logLevel: process.env.JZ_LOG || 'warn',
  });

  if (!client.isLoggedIn()) {
    const account = process.env.JZ_ACCOUNT;
    const password = process.env.JZ_PASSWORD;
    if (!account || !password) {
      console.error('请设置环境变量 JZ_ACCOUNT 和 JZ_PASSWORD');
      process.exit(1);
    }
    try {
      await client.login(account, password);
      console.log('登录成功');
    } catch (e) {
      if (e instanceof LoginChallengeError) {
        console.log('这台设备首次登录，需要密保验证。checkCode =', e.challenge.checkCode);
        console.log('请参考 MODULE.md 的「新设备登录验证」完成验证后再运行。');
        process.exit(2);
      }
      throw e;
    }
  }

  // 1) 手表列表
  const watches = await client.getWatches();
  if (!watches.length) {
    console.log('账号下没有绑定手表');
    return;
  }
  for (const w of watches) {
    console.log(`手表 ${w.watchId} | ${w.name || w.salutation} | ${w.model} | 电量 ${w.battery}% | 在线 ${w.online}`);
  }

  // 2) 常用数据
  const watchId = watches[0].watchId;
  const loc = await client.getLocation(watchId);
  console.log('最近定位：', JSON.stringify(loc).slice(0, 300));

  // 3) 微聊：连接、监听、发送
  await client.chat.connect();
  console.log('微聊已连接，imAccountId =', client.chat.im && client.chat.im.imAccountId);

  client.on('message', (msg) => {
    console.log(`[收到] ${msg.targetKey} (${msg.kind}) ${msg.text}${msg.url ? ' ' + msg.url : ''}`);
  });
  client.on('push', (p) => {
    if (p.type === 27) console.log(`[推送] 手表 ${p.watchId} 电量 ${p.data.battery}%`);
  });

  const targets = await client.chat.getTargets();
  console.log('会话列表：', targets.map((t) => `${t.key} ${t.name}`).join(' | '));

  const single = targets.find((t) => t.type === 'single');
  if (single) {
    await client.chat.sendText(single, '你好，我是通过 SDK 发来的消息');
    console.log('已发送一条测试消息到', single.name);
  }

  // 演示用：保持监听 60 秒后退出
  await new Promise((r) => setTimeout(r, 60000));
  await client.close();
}

main().catch((e) => {
  console.error('运行失败：', e);
  process.exit(1);
});
