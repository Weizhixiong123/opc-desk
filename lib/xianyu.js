// 闲鱼利润：定时拉卡速售（小麦权益）采购单算成本，用三方单号（= 闲鱼订单号）查闲管家订单算收入。
//   收入 = 闲鱼实付 − 闲鱼已退款
//   成本 = 卡速售订单金额 − 卡速售退回余额
//   利润 = 收入 − 成本 − 手续费（收入 × FEE_PERCENT）
// 金额全部按「分」存整数。发货、退款由闲管家自己完成，这里只读不写。
const crypto = require('node:crypto');
const { db, q } = require('./db');
const config = require('./config');
const { ApiError } = require('./service');
const { localDate, shiftDate } = require('./desk');

const cfg = config.xianyu;

// ---------------- 数据库 ----------------

const getOrder = db.prepare('SELECT * FROM xianyu_orders WHERE upstream_no = ?');
const upsert = db.prepare(`
  INSERT INTO xianyu_orders (upstream_no, order_no, date, product, quantity, paid, refunded, cost, fee, matched, final, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(upstream_no) DO UPDATE SET
    order_no = excluded.order_no, date = excluded.date, product = excluded.product, quantity = excluded.quantity,
    paid = excluded.paid, refunded = excluded.refunded, cost = excluded.cost, fee = excluded.fee,
    matched = excluded.matched, final = excluded.final, updated_at = excluded.updated_at
`);
const listBetween = db.prepare(`
  SELECT upstream_no, order_no, date, product, quantity, paid, refunded, cost, fee, matched, final
  FROM xianyu_orders WHERE date >= ? AND date <= ? ORDER BY date DESC, upstream_no DESC
`);
const totalsBetween = db.prepare(`
  SELECT COUNT(*) AS orders,
    COALESCE(SUM(CASE WHEN refunded > 0 THEN 1 ELSE 0 END), 0) AS refunds,
    COALESCE(SUM(paid - refunded), 0) AS revenue,
    COALESCE(SUM(cost), 0) AS cost,
    COALESCE(SUM(fee), 0) AS fee
  FROM xianyu_orders WHERE date >= ? AND date <= ?
`);
// 最近一次同步结果存在 settings 表里（getSettings 只返回已知的偏好项，不会带出这个）
const SYNC_KEY = 'xianyu_sync';
const getSetting = db.prepare('SELECT value FROM settings WHERE key = ?');

function syncStatus() {
  try {
    return JSON.parse(getSetting.get(SYNC_KEY)?.value || 'null');
  } catch {
    return null;
  }
}

// fetch 失败时 Node 只报 "fetch failed"，真正原因在 cause 里，翻译成能看懂的话
const NET_ERRORS = {
  UND_ERR_CONNECT_TIMEOUT: '连接超时（服务器连不上对方，可能是网络不通或 IP 被拦截）',
  ENOTFOUND: '域名解析失败（检查域名是否填对）',
  EAI_AGAIN: '域名解析暂时失败',
  ECONNREFUSED: '连接被拒绝（端口没开）',
  ECONNRESET: '连接被对方断开',
  ETIMEDOUT: '连接超时',
  ENETUNREACH: '网络不可达',
  EHOSTUNREACH: '主机不可达',
  CERT_HAS_EXPIRED: 'HTTPS 证书已过期',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'HTTPS 证书校验失败',
};
async function request(name, url, init) {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(20e3) });
  } catch (e) {
    const host = new URL(url).host;
    const code = e.cause?.code || e.code || '';
    const why = e.name === 'TimeoutError' ? '20 秒内没有响应' : NET_ERRORS[code] || e.cause?.message || e.message;
    throw new Error(`连接${name} ${host} 失败：${why}${code ? `（${code}）` : ''}`);
  }
}

// ---------------- 卡速售 2.0（/api/v1）----------------
// 签名：sha1(13 位毫秒时间戳 + body + apikey)；body 键按 ASCII 升序、不转义中文和斜杠，空参数为 {}

function sortedJson(obj) {
  const sorted = {};
  for (const k of Object.keys(obj).sort()) sorted[k] = obj[k];
  return JSON.stringify(sorted);
}

async function maiqyPost(path, params) {
  const body = sortedJson(params);
  const ts = String(Date.now());
  const sign = crypto.createHash('sha1').update(ts + body + cfg.maiqyApiKey).digest('hex');
  const res = await request('卡速售', cfg.maiqyBaseUrl + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Sign: sign, Timestamp: ts, UserId: cfg.maiqyAppId },
    body,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`卡速售 ${path} 返回格式不对（HTTP ${res.status}）：${text.slice(0, 120)}`);
  }
  // 只有 200 成功；余额不足、签名错误等都在 400 里，只能看 msg
  if (Number(data.code) !== 200) throw new Error(`卡速售 ${path}：${data.msg || `code=${data.code}`}`);
  return data.data;
}

const toCents = (v) => Math.round(Number.parseFloat(v || 0) * 100) || 0;
const toInt = (v) => Number.parseInt(v, 10) || 0;

// 订单状态：-1 未支付、1 等待处理、2 正在处理、3 交易成功、4 取消交易、5 已退款
function parseMaiqyOrder(r) {
  const status = toInt(r.status);
  const total = toCents(r.total_price);
  const back = toCents(r.has_back_money);
  return {
    upstreamNo: String(r.ordersn || ''),
    orderNo: String(r.external_orderno || '').trim(),
    date: String(r.create_time || '').slice(0, 10),
    goodsId: toInt(r.goods_id),
    quantity: toInt(r.quantity),
    cost: status === -1 ? 0 : Math.max(0, total - back), // 未支付不花钱
    final: [-1, 3, 4, 5].includes(status),
  };
}

// 按创建时间拉全部订单（order/list 需卡速售系统 1.7.7+，每页最多 100）
async function listMaiqyOrders(fromDate, toDate) {
  const out = [];
  for (let page = 1; page <= 1000; page++) {
    const data = await maiqyPost('/api/v1/order/list', {
      create_time: [`${fromDate} 00:00:00`, `${toDate} 23:59:59`],
      page,
      limit: 100,
    });
    const list = Array.isArray(data?.list) ? data.list : [];
    out.push(...list.map(parseMaiqyOrder));
    if (list.length < 100 || out.length >= toInt(data?.total)) return out;
  }
  throw new Error('卡速售订单超过 1000 页，已停止');
}

// ---------------- 闲管家开放平台 ----------------
// 签名：md5(appKey,md5(body),秒级时间戳,appSecret)；商务对接模式在时间戳后多一段 sellerId

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

async function xgjPost(path, params) {
  const body = JSON.stringify(params);
  const ts = String(Math.floor(Date.now() / 1000));
  const parts = [cfg.xgjAppKey, md5(body), ts];
  if (cfg.xgjSellerId) parts.push(cfg.xgjSellerId);
  parts.push(cfg.xgjAppSecret);
  const query = new URLSearchParams({ appid: cfg.xgjAppKey, timestamp: ts });
  if (cfg.xgjSellerId) query.set('seller_id', cfg.xgjSellerId);
  query.set('sign', md5(parts.join(',')));

  const res = await request('闲管家', `${cfg.xgjBaseUrl}${path}?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`闲管家 ${path} 返回格式不对（HTTP ${res.status}）：${text.slice(0, 120)}`);
  }
  if (Number(data.code) !== 0) throw new Error(`闲管家 ${path}：${data.msg || `code=${data.code}`}`);
  return data.data;
}

// 闲鱼订单不会再变：已完成 22 / 已退款 23 / 已关闭 24，且没有进行中的售后（0 无、4 关闭、5 成功、6 拒绝）
const xgjFinal = (o) => [22, 23, 24].includes(Number(o.order_status)) && [0, 4, 5, 6].includes(Number(o.refund_status));

// 「麦当劳新品龙焰鸡腿堡代下…｜饮料+韩式烟熏芝士风味酱」
function productName(title, sku) {
  const t = [...String(title || '').trim()];
  const short = t.length > 12 ? `${t.slice(0, 12).join('')}…` : t.join('');
  const vals = String(sku || '')
    .split(';')
    .map((p) => (p.includes(':') ? p.slice(p.indexOf(':') + 1) : p).trim())
    .filter(Boolean);
  if (!vals.length) return short || '未知商品';
  return `${short}｜${vals.join('/')}`;
}

// ---------------- 同步 ----------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const configured = () => Boolean(cfg.maiqyBaseUrl && cfg.maiqyAppId && cfg.maiqyApiKey && cfg.xgjAppKey && cfg.xgjAppSecret);
const feeOf = (revenue) => (revenue > 0 ? Math.round(revenue * cfg.feeRate) : 0);

async function doSync() {
  if (!configured()) throw new Error('没有配置卡速售（MAIQY_*）或闲管家（XGJ_*）接口信息');
  const today = localDate(Date.now());
  const from = shiftDate(today, -(cfg.syncDays - 1));
  const orders = await listMaiqyOrders(from, today);

  let failed = 0;
  let queried = 0;
  for (const o of orders) {
    if (!o.upstreamNo || !/^\d{4}-\d{2}-\d{2}$/.test(o.date)) continue;
    const old = getOrder.get(o.upstreamNo);
    // 两边都已结束的订单不再请求闲管家
    if (old?.final) continue;

    const row = {
      orderNo: o.orderNo,
      product: old?.product || `卡速售商品#${o.goodsId}`,
      paid: old?.paid ?? 0,
      refunded: old?.refunded ?? 0,
      matched: old?.matched ?? 0,
      final: o.final && !o.orderNo, // 没有闲鱼单号的，只看卡速售是否结束
    };
    if (o.orderNo) {
      if (queried++) await sleep(200); // 闲管家有 QPS 限制
      try {
        const x = await xgjPost('/api/open/order/detail', { order_no: o.orderNo });
        row.paid = toInt(x.pay_amount);
        row.refunded = toInt(x.refund_amount);
        row.product = productName(x.goods?.title, x.goods?.sku_text);
        row.matched = 1;
        row.final = o.final && xgjFinal(x);
      } catch (e) {
        // 查询失败：保留上次的收入数据，下次再查
        failed++;
        console.error(`[xianyu] 查询闲鱼订单 ${o.orderNo} 失败：${e.message}`);
        row.final = false;
      }
    }
    const fee = feeOf(row.paid - row.refunded);
    upsert.run(o.upstreamNo, row.orderNo, o.date, row.product, o.quantity, row.paid, row.refunded, o.cost, fee, row.matched ? 1 : 0, row.final ? 1 : 0, Date.now());
  }
  return { count: orders.length, failed };
}

let running = null;

// 同一时间只跑一个同步；结果写进 settings，页面上显示
function syncNow() {
  if (running) return running;
  const startedAt = Date.now();
  running = doSync()
    .then((r) => ({ ok: true, at: Date.now(), ...r, error: r.failed ? `${r.failed} 单查询闲鱼订单失败，下次重查` : '' }))
    .catch((e) => {
      console.error(`[xianyu] 同步失败：${e.message}`);
      return { ok: false, at: Date.now(), count: 0, failed: 0, error: e.message };
    })
    .then((status) => {
      status.ms = status.at - startedAt;
      q.putSetting.run(SYNC_KEY, JSON.stringify(status));
      return status;
    })
    .finally(() => {
      running = null;
    });
  return running;
}

// 启动 10 秒后同步一次，之后每 XIANYU_SYNC_MINUTES 分钟一次；没配置接口就不启动
function startScheduler() {
  if (!configured()) {
    console.log('[xianyu] 没有配置卡速售 / 闲管家接口，闲鱼利润同步未启动');
    return;
  }
  setTimeout(syncNow, 10e3).unref();
  setInterval(syncNow, cfg.syncMinutes * 60e3).unref();
  console.log(`[xianyu] 闲鱼利润同步已启动：每 ${cfg.syncMinutes} 分钟，最近 ${cfg.syncDays} 天`);
}

// ---------------- 查询 ----------------

function totals(from, to) {
  const t = totalsBetween.get(from, to);
  return { ...t, profit: t.revenue - t.cost - t.fee };
}

function monthRange(month) {
  if (typeof month !== 'string' || !/^\d{4}-\d{2}$/.test(month)) throw new ApiError('月份格式不对');
  return [`${month}-01`, `${month}-31`];
}

const syncInfo = () => ({ configured: configured(), running: Boolean(running), sync: syncStatus() });

// GET /api/xianyu?month=YYYY-MM：本月合计 + 每一单（前端按天、按商品汇总）
function monthReport(month) {
  const [from, to] = monthRange(month);
  const orders = listBetween.all(from, to).map((o) => ({
    ...o,
    matched: Boolean(o.matched),
    final: Boolean(o.final),
    revenue: o.paid - o.refunded,
    profit: o.paid - o.refunded - o.cost - o.fee,
  }));
  return { month, ...syncInfo(), totals: totals(from, to), orders };
}

// GET /api/xianyu/overview：总览卡片用，今天和本月
function overview(today) {
  const [from, to] = monthRange(today.slice(0, 7));
  return { ...syncInfo(), today: totals(today, today), month: totals(from, to) };
}

// POST /api/xianyu/sync：手动触发，后台跑，立即返回
function triggerSync() {
  if (!configured()) throw new ApiError('还没有配置卡速售 / 闲管家接口，先在服务器 .env 里填好');
  const already = Boolean(running);
  syncNow();
  return { ok: true, already };
}

// GET /api/xianyu/debug?order_no=...：临时诊断，看闲管家对这笔订单返回的原始数据（订单详情 + 订单卡密列表），
// 用来确认卡密列表里的 cost 能不能当成本用。只读，只需要闲管家配置。
async function debugOrder(orderNo) {
  if (!cfg.xgjAppKey || !cfg.xgjAppSecret) throw new ApiError('还没有配置闲管家接口（XGJ_APP_KEY / XGJ_APP_SECRET）');
  orderNo = String(orderNo || '').trim();
  if (!/^\d{10,32}$/.test(orderNo)) throw new ApiError('请在地址后面加 ?order_no=闲鱼订单号');
  const call = async (path) => {
    try {
      return { ok: true, data: await xgjPost(path, { order_no: orderNo }) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  };
  const [detail, kam] = await Promise.all([call('/api/open/order/detail'), call('/api/open/order/kam/list')]);
  // 卡密内容是买家的兑换码，诊断时打码，只留前后各 2 位
  const mask = (v) => {
    const s = String(v ?? '');
    return s.length <= 4 ? '*'.repeat(s.length) : `${s.slice(0, 2)}***${s.slice(-2)}`;
  };
  for (const c of kam.data?.list || []) {
    c.card_no = mask(c.card_no);
    c.card_pwd = mask(c.card_pwd);
  }
  return { order_no: orderNo, order_detail: detail, kam_list: kam };
}

module.exports = { debugOrder, startScheduler, syncNow, triggerSync, monthReport, overview, productName, sortedJson };
