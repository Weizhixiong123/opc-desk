// 闲鱼店铺：所有数据都来自闲管家开放平台，不再连小麦权益（卡速售）。
//   订单：/api/open/order/list 按「更新时间」增量拉，存进 xy_orders
//   成本：/api/open/order/kam/list 里每张卡密的 cost（自动发货时按卡种成本记下的），按单求和
//   收入 = 实付 − 已退款；利润 = 收入 − 成本 − 手续费（收入 × FEE_PERCENT）
//   全额退款的单按成本 0 算（卡一般没被用掉），并单独列出来方便抽查
// 金额全部按「分」存整数。发货、退款由闲管家自己完成，这里只读不写。
const crypto = require('node:crypto');
const { db, q } = require('./db');
const config = require('./config');
const { ApiError, parseAmount, isDate } = require('./service');
const { localDate } = require('./desk');

const cfg = config.xianyu;
const TZ = process.env.TZ || 'Asia/Shanghai';
const TAGS = ['早餐', '正餐', '其他'];

// ---------------- 数据库 ----------------

const upsertOrder = db.prepare(`
  INSERT INTO xy_orders (order_no, seller, order_status, refund_status, pay_time, date, hour, weekday,
    title, sku_text, code, quantity, paid, refunded, update_time, synced_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(order_no) DO UPDATE SET
    seller = excluded.seller, order_status = excluded.order_status, refund_status = excluded.refund_status,
    pay_time = excluded.pay_time, date = excluded.date, hour = excluded.hour, weekday = excluded.weekday,
    title = excluded.title, sku_text = excluded.sku_text, code = excluded.code, quantity = excluded.quantity,
    paid = excluded.paid, refunded = excluded.refunded, update_time = excluded.update_time, synced_at = excluded.synced_at
`);
// 已发货 / 已完成 / 已退款、还没查到成本、不是全额退款的单（全额退款成本按 0 算，不用查）
const needCost = db.prepare(`
  SELECT order_no FROM xy_orders
  WHERE cost IS NULL AND kam_tries < 3 AND order_status IN (21, 22, 23) AND NOT (paid > 0 AND refunded >= paid)
  ORDER BY pay_time DESC LIMIT 500
`);
const setCost = db.prepare('UPDATE xy_orders SET cost = ? WHERE order_no = ?');
// 手动填成本；清除时设回 NULL 并把查询次数记满，不再自动去查（页面上又显示「缺成本」）
const setManualCost = db.prepare('UPDATE xy_orders SET cost = ?, cost_manual = 1 WHERE order_no = ?');
const clearManualCost = db.prepare('UPDATE xy_orders SET cost = NULL, cost_manual = 0, kam_tries = 3 WHERE order_no = ?');
const bumpTries = db.prepare('UPDATE xy_orders SET kam_tries = kam_tries + 1 WHERE order_no = ?');
const listBetween = db.prepare(`
  SELECT * FROM xy_orders WHERE date >= ? AND date <= ? AND (? = '' OR seller = ?) ORDER BY pay_time DESC
`);
// 已付款还没签收（待发货 12 / 已发货 21）的单，不分月份；买家签收后状态变成 22，下次同步就不算了
const listPending = db.prepare(`
  SELECT * FROM xy_orders WHERE order_status IN (12, 21) AND (? = '' OR seller = ?)
`);
const sellersBetween = db.prepare(`SELECT DISTINCT seller FROM xy_orders WHERE date >= ? AND date <= ? AND seller <> '' ORDER BY seller`);
const promoBetween = db.prepare('SELECT date, amount FROM xy_promo WHERE date >= ? AND date <= ?');
const putPromo = db.prepare('INSERT INTO xy_promo (date, amount, updated_at) VALUES (?, ?, ?) ON CONFLICT(date) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at');
const delPromo = db.prepare('DELETE FROM xy_promo WHERE date = ?');
const allTags = db.prepare('SELECT code, tag FROM xy_tags');
const putTag = db.prepare('INSERT INTO xy_tags (code, tag) VALUES (?, ?) ON CONFLICT(code) DO UPDATE SET tag = excluded.tag');
const delTag = db.prepare('DELETE FROM xy_tags WHERE code = ?');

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

// ---------------- 闲管家开放平台 ----------------
// 签名：md5(appKey,md5(body),秒级时间戳,appSecret)；商务对接模式在时间戳后多一段 sellerId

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
  const url = `${cfg.xgjBaseUrl}${path}?${query}`;

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body,
      signal: AbortSignal.timeout(20e3),
    });
  } catch (e) {
    const code = e.cause?.code || e.code || '';
    const why = e.name === 'TimeoutError' ? '20 秒内没有响应' : NET_ERRORS[code] || e.cause?.message || e.message;
    throw new Error(`连接闲管家 ${new URL(url).host} 失败：${why}${code ? `（${code}）` : ''}`);
  }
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

// ---------------- 订单整理 ----------------

const toInt = (v) => Number.parseInt(v, 10) || 0;
const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' });

// 商品编号：规格编码 > 商家编码 > 规格 ID > 商品 ID
function codeOf(g = {}) {
  const s = (v) => String(v ?? '').trim();
  if (s(g.sku_outer_id)) return s(g.sku_outer_id);
  if (s(g.outer_id)) return s(g.outer_id);
  if (toInt(g.sku_id)) return `SKU${g.sku_id}`;
  if (toInt(g.product_id)) return `ID${g.product_id}`;
  return '';
}

// 「麦当劳新品龙焰鸡腿堡代下…｜饮料+韩式烟熏芝士风味酱」
// 规格文字「套餐:三件套;口味:原味」→「三件套/原味」
const specText = (sku) =>
  String(sku || '')
    .split(';')
    .map((p) => (p.includes(':') ? p.slice(p.indexOf(':') + 1) : p).trim())
    .filter(Boolean)
    .join('/');

function productName(title, sku) {
  const t = [...String(title || '').trim()];
  const short = t.length > 12 ? `${t.slice(0, 12).join('')}…` : t.join('');
  const spec = specText(sku);
  if (!spec) return short || '未知商品';
  return `${short}｜${spec}`;
}

// 没手动打标签的编号，按标题 + 规格猜一下：先认早餐（早餐菜品名也算），再认正餐
const BREAKFAST = /早餐|早饭|早点|猪柳|麦满分|蛋堡|薯饼|豆浆|吉士蛋/;
const MEAL = /正餐|午餐|晚餐|午饭|晚饭|三件套|四件套|五件|套餐|巨无霸|板烧|麦辣鸡腿堡|麦香鸡|双吉|鸡块/;
function autoTag(text) {
  if (BREAKFAST.test(text)) return '早餐';
  if (MEAL.test(text)) return '正餐';
  return '未分类';
}

function saveOrder(o, now) {
  const payTime = toInt(o.pay_time);
  if (!o.order_no || !payTime) return false; // 没付款的单不算
  const date = localDate(payTime * 1000);
  const g = o.goods || {};
  upsertOrder.run(
    String(o.order_no),
    String(o.seller_name || ''),
    toInt(o.order_status),
    toInt(o.refund_status),
    payTime,
    date,
    Number(hourFmt.format(payTime * 1000)) % 24,
    new Date(`${date}T00:00:00Z`).getUTCDay(),
    String(g.title || ''),
    String(g.sku_text || ''),
    codeOf(g),
    toInt(g.quantity) || 1,
    toInt(o.pay_amount),
    toInt(o.refund_amount),
    toInt(o.update_time),
    now,
  );
  return true;
}

// ---------------- 同步 ----------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const configured = () => Boolean(cfg.xgjAppKey && cfg.xgjAppSecret);
const PAGE = 100;
const CHUNK = 3 * 86400; // 按 3 天一段拉，避免单段超过 100 页 × 100 条

// 拉 [from, to]（秒）之间有更新的订单
async function pullOrders(from, to) {
  let saved = 0;
  let calls = 0;
  for (let start = from; start < to; start += CHUNK) {
    const end = Math.min(to, start + CHUNK);
    for (let page = 1; ; page++) {
      if (page > 100) throw new Error('3 天内的订单超过 1 万单，已停止');
      if (calls++) await sleep(200); // 闲管家有 QPS 限制
      const data = await xgjPost('/api/open/order/list', { update_time: [start, end], page_no: page, page_size: PAGE });
      const list = Array.isArray(data?.list) ? data.list : [];
      const now = Date.now();
      db.exec('BEGIN');
      try {
        for (const o of list) if (saveOrder(o, now)) saved++;
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      if (list.length < PAGE || page * PAGE >= toInt(data?.count)) break;
    }
  }
  return saved;
}

// 给还没成本的单查卡密列表，成本 = 各张卡密 cost 之和（每次最多 500 单，剩下的下次接着查）
async function fillCosts() {
  let checked = 0;
  let failed = 0;
  for (const { order_no } of needCost.all()) {
    await sleep(200);
    try {
      const data = await xgjPost('/api/open/order/kam/list', { order_no });
      const cards = Array.isArray(data?.list) ? data.list : [];
      if (cards.length) {
        setCost.run(cards.reduce((s, c) => s + toInt(c.cost), 0), order_no);
        checked++;
      } else {
        bumpTries.run(order_no); // 手动发货的单没有卡密，查 3 次后不再查，页面上标「缺成本」
        failed++;
      }
    } catch (e) {
      bumpTries.run(order_no);
      failed++;
      console.error(`[xianyu] 查询订单 ${order_no} 卡密成本失败：${e.message}`);
    }
  }
  return { checked, failed };
}

async function doSync(last) {
  if (!configured()) throw new Error('没有配置闲管家接口（XGJ_APP_KEY / XGJ_APP_SECRET）');
  const now = Math.floor(Date.now() / 1000);
  // 有游标就只拉之后有更新的（往前多重叠 10 分钟）；第一次拉最近 XIANYU_SYNC_DAYS 天
  let from = last?.cursor ? last.cursor - 600 : now - cfg.syncDays * 86400;
  from = Math.max(from, now - 180 * 86400 + 3600); // 接口只支持最近 6 个月
  const saved = await pullOrders(from, now);
  const { checked, failed } = await fillCosts();
  return { cursor: now, saved, checked, failed };
}

let running = null;

// 同一时间只跑一个同步；结果写进 settings，页面上显示
function syncNow() {
  if (running) return running;
  const startedAt = Date.now();
  const last = syncStatus();
  running = doSync(last)
    .then((r) => ({ ok: true, at: Date.now(), ...r, lastOkAt: Date.now(), error: r.failed ? `${r.failed} 单没查到卡密成本` : '' }))
    .catch((e) => {
      console.error(`[xianyu] 同步失败：${e.message}`);
      // 失败时沿用上次成功的游标，下次从那里接着拉，不会漏单
      return { ok: false, at: Date.now(), cursor: last?.cursor || 0, lastOkAt: last?.lastOkAt || 0, saved: 0, checked: 0, failed: 0, error: e.message };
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
    console.log('[xianyu] 没有配置闲管家接口，闲鱼店铺同步未启动');
    return;
  }
  setTimeout(syncNow, 10e3).unref();
  setInterval(syncNow, cfg.syncMinutes * 60e3).unref();
  console.log(`[xianyu] 闲鱼店铺同步已启动：每 ${cfg.syncMinutes} 分钟`);
}

// ---------------- 查询 ----------------

const feeOf = (revenue) => (revenue > 0 ? Math.round(revenue * cfg.feeRate) : 0);
const tagMap = () => new Map(allTags.all().map((r) => [r.code, r.tag]));

function shape(o, tags) {
  const fullRefund = o.paid > 0 && o.refunded >= o.paid;
  const shipped = [21, 22, 23].includes(o.order_status);
  const revenue = o.paid - o.refunded;
  const cost = fullRefund ? 0 : (o.cost ?? 0);
  const fee = feeOf(revenue);
  return {
    order_no: o.order_no,
    seller: o.seller,
    date: o.date,
    hour: o.hour,
    weekday: o.weekday,
    pay_time: o.pay_time,
    code: o.code,
    name: productName(o.title, o.sku_text),
    spec: specText(o.sku_text), // 订单明细只显示规格，没有规格才用 name
    tag: tags.get(o.code) || autoTag(`${o.title} ${o.sku_text}`),
    tag_manual: tags.has(o.code),
    quantity: o.quantity,
    order_status: o.order_status,
    refund_status: o.refund_status,
    paid: o.paid,
    refunded: o.refunded,
    revenue,
    cost,
    fee,
    profit: revenue - cost - fee,
    full_refund: fullRefund,
    cost_manual: Boolean(o.cost_manual),
    cost_missing: shipped && o.cost == null && !fullRefund,
    waiting: o.order_status === 12,
  };
}

function monthRange(month) {
  if (typeof month !== 'string' || !/^\d{4}-\d{2}$/.test(month)) throw new ApiError('月份格式不对');
  return [`${month}-01`, `${month}-31`];
}

const syncInfo = () => ({ configured: configured(), running: Boolean(running), sync: syncStatus() });

// 合计：订单数不含全额退款（单独计 refunds），金额全部算上
function sumUp(orders) {
  const t = { orders: 0, refunds: 0, quantity: 0, revenue: 0, cost: 0, fee: 0, profit: 0 };
  for (const o of orders) {
    if (o.full_refund) t.refunds++;
    else {
      t.orders++;
      t.quantity += o.quantity;
    }
    t.revenue += o.revenue;
    t.cost += o.cost;
    t.fee += o.fee;
    t.profit += o.profit;
  }
  return t;
}

// 未签收合计：金额 = 实付 − 已退款，全额退款的不算
function pendingSum(seller, tags) {
  const p = { amount: 0, orders: 0, waiting: 0 };
  for (const o of listPending.all(seller, seller).map((r) => shape(r, tags))) {
    if (o.full_refund) continue;
    p.amount += o.revenue;
    p.orders++;
    if (o.waiting) p.waiting++;
  }
  return p;
}

// GET /api/xianyu?month=YYYY-MM&seller=店铺：本月每一单（前端按天、时段、编号汇总画图）
function monthReport(month, seller = '') {
  const [from, to] = monthRange(month);
  seller = String(seller || '');
  const tags = tagMap();
  return {
    month,
    seller,
    sellers: sellersBetween.all(from, to).map((r) => r.seller),
    tags: TAGS,
    ...syncInfo(),
    fee_rate: cfg.feeRate,
    pending: pendingSum(seller, tags),
    promo: Object.fromEntries(promoBetween.all(from, to).map((r) => [r.date, r.amount])),
    orders: listBetween.all(from, to, seller, seller).map((o) => shape(o, tags)),
  };
}

// GET /api/xianyu/overview：总览卡片用，今天和本月
function overview(today) {
  const [from, to] = monthRange(today.slice(0, 7));
  const tags = tagMap();
  const month = listBetween.all(from, to, '', '').map((o) => shape(o, tags));
  const promo = promoBetween.all(from, to);
  // 利润扣掉超级擦亮花费
  const withPromo = (t, rows) => {
    t.promo = rows.reduce((s, r) => s + r.amount, 0);
    t.profit -= t.promo;
    return t;
  };
  return {
    ...syncInfo(),
    today: withPromo(sumUp(month.filter((o) => o.date === today)), promo.filter((r) => r.date === today)),
    month: withPromo(sumUp(month), promo),
  };
}

// PUT /api/xianyu/cost {order_no, cost}：手动填某单的成本（元），用于闲管家发货失败、自己手动发货的单；留空表示清除
function setOrderCost(body) {
  const orderNo = String(body?.order_no ?? '').trim();
  if (!orderNo || orderNo.length > 64) throw new ApiError('订单号不对');
  const raw = String(body?.cost ?? '').trim();
  const res = raw === '' ? clearManualCost.run(orderNo) : setManualCost.run(raw === '0' ? 0 : parseAmount(raw), orderNo);
  if (!res.changes) throw new ApiError('没有这笔订单，先同步一下', 404);
  return { ok: true, order_no: orderNo };
}

// PUT /api/xianyu/promo {date, amount}：记某天的超级擦亮花费（元）；填 0 或留空表示清除
function setPromo(body) {
  const date = String(body?.date ?? '');
  if (!isDate(date)) throw new ApiError('日期格式不对');
  const raw = String(body?.amount ?? '').trim();
  if (raw === '' || Number(raw) === 0) {
    delPromo.run(date);
    return { ok: true, date, amount: 0 };
  }
  const amount = parseAmount(raw);
  putPromo.run(date, amount, Date.now());
  return { ok: true, date, amount };
}

// PUT /api/xianyu/tags {code, tag}：给商品编号打标签；tag 为空表示恢复自动判断
function setTag(body) {
  const code = String(body?.code ?? '').trim();
  const tag = String(body?.tag ?? '').trim();
  if (!code || code.length > 64) throw new ApiError('商品编号不对');
  if (!tag) delTag.run(code);
  else if (TAGS.includes(tag)) putTag.run(code, tag);
  else throw new ApiError(`标签只能是：${TAGS.join('、')}`);
  return { ok: true, code, tag };
}

// POST /api/xianyu/sync：手动触发，后台跑，立即返回
function triggerSync() {
  if (!configured()) throw new ApiError('还没有配置闲管家接口，先在服务器 .env 里填好 XGJ_APP_KEY / XGJ_APP_SECRET');
  const already = Boolean(running);
  syncNow();
  return { ok: true, already };
}

// GET /api/xianyu/debug?order_no=...：诊断用，看闲管家对这笔订单返回的原始数据（订单详情 + 订单卡密列表）
async function debugOrder(orderNo) {
  if (!configured()) throw new ApiError('还没有配置闲管家接口（XGJ_APP_KEY / XGJ_APP_SECRET）');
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

module.exports = { startScheduler, syncNow, triggerSync, monthReport, overview, setTag, setPromo, setOrderCost, debugOrder, productName, codeOf, autoTag };
