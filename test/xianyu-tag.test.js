const test = require('node:test');
const assert = require('node:assert');
process.env.DB_FILE = ':memory:';
const { autoTag } = require('../lib/xianyu');

test('早餐：标题写了早餐，或规格里有早餐菜品', () => {
  assert.equal(autoTag('麦当劳早餐代下单猪柳鸡扒 高达芝士蛋堡+小豆浆/小咖啡'), '早餐');
  assert.equal(autoTag('【秒发货】麦当劳代下三件套 猪柳麦满分+薯饼'), '早餐');
});

test('正餐：套餐和正餐菜品', () => {
  assert.equal(autoTag('【秒发货】麦当劳代下三件套 四件套-板烧堡+麦香鸡/卷+小薯+饮品'), '正餐');
  assert.equal(autoTag('【秒发货】麦当劳代下三件套 麦辣鸡腿堡(单堡)'), '正餐');
  assert.equal(autoTag('麦当劳三件套四件套麦辣鸡 单堡-双层吉士汉堡'), '正餐');
});

test('都不沾边的还是未分类', () => {
  assert.equal(autoTag('星巴克券 大杯拿铁'), '未分类');
});

test('超级擦亮：保存、从利润里扣、填 0 清除', () => {
  const { setPromo, overview, monthReport } = require('../lib/xianyu');
  const today = '2026-12-08';
  assert.deepEqual(setPromo({ date: today, amount: '5.5' }), { ok: true, date: today, amount: 550 });
  assert.equal(monthReport('2026-12').promo[today], 550);
  const o = overview(today);
  assert.equal(o.today.promo, 550);
  assert.equal(o.today.profit, -550);
  assert.equal(o.month.promo, 550);
  setPromo({ date: today, amount: '0' });
  assert.equal(monthReport('2026-12').promo[today], undefined);
  assert.throws(() => setPromo({ date: '2026-13-01', amount: '1' }));
  assert.throws(() => setPromo({ date: today, amount: 'abc' }));
});

test('手填成本：保存后不再缺成本，清空恢复缺成本', () => {
  const { setOrderCost, monthReport } = require('../lib/xianyu');
  const { db } = require('../lib/db');
  db.prepare(`INSERT INTO xy_orders (order_no, order_status, pay_time, date, hour, weekday, paid, synced_at) VALUES ('T1', 21, 1796700000, '2026-12-10', 15, 4, 2238, 0)`).run();
  const get = () => monthReport('2026-12').orders.find((o) => o.order_no === 'T1');
  assert.equal(get().cost_missing, true);
  setOrderCost({ order_no: 'T1', cost: '19.5' });
  assert.equal(get().cost, 1950);
  assert.equal(get().cost_manual, true);
  assert.equal(get().cost_missing, false);
  setOrderCost({ order_no: 'T1', cost: '' });
  assert.equal(get().cost_missing, true);
  assert.throws(() => setOrderCost({ order_no: 'NOPE', cost: '1' }));
});
