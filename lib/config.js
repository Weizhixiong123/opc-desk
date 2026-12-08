const fs = require('node:fs');
const path = require('node:path');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

module.exports = {
  port: num(env.PORT, 3000),
  host: env.HOST || '127.0.0.1',
  // 挂在子路径时填，例如 /desk；用独立域名就留空
  basePath: (env.BASE_PATH ?? '').replace(/\/+$/, ''),
  trustProxy: env.TRUST_PROXY === '1',
  dbFile: env.DB_FILE || path.join(__dirname, '..', 'data', 'app.db'),
  // 登录密码；会话签名也用它派生，改密码后所有设备需要重新登录
  password: env.LOGIN_PASSWORD || '',
  sessionDays: num(env.SESSION_DAYS, 30),
  // 走 https 时设为 1，cookie 加 Secure
  secureCookie: env.SECURE_COOKIE === '1',
  // 闲鱼利润：卡速售（小麦权益）算成本，闲管家开放平台算收入；没填就不同步
  xianyu: {
    maiqyBaseUrl: (env.MAIQY_BASE_URL || '').replace(/\/+$/, ''),
    maiqyAppId: env.MAIQY_APPID || '',
    maiqyApiKey: env.MAIQY_APIKEY || '',
    xgjBaseUrl: (env.XGJ_BASE_URL || 'https://open.goofish.pro').replace(/\/+$/, ''),
    xgjAppKey: env.XGJ_APP_KEY || '',
    xgjAppSecret: env.XGJ_APP_SECRET || '',
    xgjSellerId: env.XGJ_SELLER_ID || '', // 仅商务对接模式填写
    feeRate: num(env.FEE_PERCENT, 0) / 100, // 手续费，按闲鱼实收计算，0.6 表示 0.6%
    syncDays: Math.max(1, num(env.XIANYU_SYNC_DAYS, 40)), // 每次同步最近多少天的订单
    syncMinutes: Math.max(5, num(env.XIANYU_SYNC_MINUTES, 60)),
  },
};
