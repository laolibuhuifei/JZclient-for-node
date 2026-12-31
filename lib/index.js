'use strict';

// jzclient-for-node 的公共入口。
//
// 第三方项目：
//   const { JZClient } = require('jzclient-for-node');
// 文档见仓库根目录 MODULE.md。

const { JZClient } = require('./client');
const { ApiError, LoginChallengeError } = require('./errors');
const { Chat } = require('./chat');
const { ApiClient, MODULES } = require('../src/api');
const { ImClient } = require('../src/im');
const { parseMessage, describe, buildText } = require('../src/message');

module.exports = {
  JZClient,
  ApiError,
  LoginChallengeError,
  Chat,
  ApiClient,
  ImClient,
  MODULES,
  // 透出几个消息相关工具，方便第三方处理自定义载荷
  parseMessage,
  describe,
  buildText,
  // 版本号与 package.json 保持一致（运行时读取避免硬编码漂移）
  version: require('../package.json').version,
};
