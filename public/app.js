'use strict';

const BASE = window.BASE || '';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const state = {
  today: '',
  period: '', // YYYY-MM，收支日历、流水、分类共用
  view: 'home',
  settings: { name: '', title: '一人公司', motto: '', accent: '#1d3557', hideAmt: false },
  entryType: '',
  keyword: '',
  dayFilter: '',
  selDay: '',
  categories: [],
  summary: null,
  monthRows: [],
  focus: null, // 最近一次拉到的专注汇总
  focusAt: 0, // 拉取时的本地时间，用来推算正在计时的那段
  focusKind: 'deep',
};

// ---- 工具 ----
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt2 = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt0 = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
const yuan = (cents) => fmt2.format(Math.abs(cents) / 100);
const money = (cents) => `${cents < 0 ? '-' : ''}¥${yuan(cents)}`;
const whole = (cents) => fmt0.format(Math.abs(cents) / 100);
const tiny = (cents) => {
  const y = Math.abs(cents) / 100;
  // 手机日历格子窄：不加千分位，一万以上写成「1.3万」
  return y >= 10000 ? `${(y / 10000).toFixed(y >= 100000 ? 0 : 1).replace(/\.0$/, '')}万` : String(Math.round(y));
};
const monthText = (p) => `${p.slice(0, 4)}年${Number(p.slice(5))}月`;
const dayText = (d) => `${Number(d.slice(5, 7))}月${Number(d.slice(8))}日`;
const weekday = (d) => `星期${'日一二三四五六'[new Date(`${d}T00:00:00`).getDay()]}`;
const sum = (rows, type) => rows.filter((r) => r.type === type).reduce((a, r) => a + r.amount, 0);
const icon = (id) => `<svg class="ic"><use href="#i-${id}"/></svg>`;
const hours = (secs) => (secs / 3600).toFixed(1).replace(/\.0$/, '');

function shiftMonth(p, delta) {
  const [y, m] = p.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
const lastDay = (p) => new Date(Number(p.slice(0, 4)), Number(p.slice(5)), 0).getDate();

// 人民币大写，记账时核对金额用
function rmbUpper(cents) {
  const digit = '零壹贰叁肆伍陆柒捌玖';
  const unit = ['', '拾', '佰', '仟'];
  const big = ['', '万', '亿', '万亿'];
  const y = Math.floor(cents / 100);
  const jiao = Math.floor(cents / 10) % 10;
  const fen = cents % 10;
  let out = '';
  if (y > 0) {
    const groups = [];
    for (let n = y; n > 0; n = Math.floor(n / 10000)) groups.push(n % 10000);
    let zero = false;
    for (let g = groups.length - 1; g >= 0; g--) {
      const v = groups[g];
      if (v === 0) { zero = out !== ''; continue; }
      if (zero || (out && v < 1000)) out += '零';
      zero = false;
      let s = '';
      let z = false;
      for (let i = 3; i >= 0; i--) {
        const d = Math.floor(v / 10 ** i) % 10;
        if (d === 0) { z = s !== ''; continue; }
        if (z) s += '零';
        z = false;
        s += digit[d] + unit[i];
      }
      out += s + big[g];
    }
    out += '元';
  }
  if (!jiao && !fen) return `${out || '零元'}整`;
  if (jiao) out += `${digit[jiao]}角`;
  else if (y) out += '零';
  if (fen) out += `${digit[fen]}分`;
  return out;
}

// 重新播放一次进场动画（同一个元素连续切换时也能看到）
function replay(el, cls = 'swap') {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

// 工作台自己的确认 / 输入弹窗。value 为 null 时只确认，返回 true/false；否则返回填的文字，取消返回 null
let askDone = null;
let askAllowEmpty = false;
function ask({ title, text = '', label = '', value = null, okText = '确定', danger = false, maxLength = 20, allowEmpty = false }) {
  const input = value !== null;
  askAllowEmpty = allowEmpty;
  $('#ask-title').textContent = title;
  $('#ask-text').textContent = text;
  $('#ask-field').hidden = !input;
  $('#ask-label').textContent = label;
  $('#ask-input').value = input ? value : '';
  $('#ask-input').maxLength = maxLength;
  $('#ask-err').textContent = '';
  $('#ask-ok').textContent = okText;
  $('#ask-ok').className = `btn ${danger ? 'red' : 'dark'}`;
  $('#ask').hidden = false;
  setTimeout(() => {
    if (input) {
      $('#ask-input').focus();
      $('#ask-input').select();
    } else {
      $('#ask-ok').focus();
    }
  }, 30);
  return new Promise((resolve) => {
    askDone = (ok) => {
      $('#ask').hidden = true;
      askDone = null;
      resolve(input ? (ok ? $('#ask-input').value.trim() : null) : ok);
    };
  });
}
$('#ask-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!$('#ask-field').hidden && !askAllowEmpty && !$('#ask-input').value.trim()) {
    $('#ask-err').textContent = '不能为空';
    return;
  }
  askDone?.(true);
});
$$('[data-ask-cancel]').forEach((el) => el.addEventListener('click', () => askDone?.(false)));
// Esc 先关最上面的确认弹窗，不连带关掉下面的记账弹窗
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && askDone) {
    e.stopImmediatePropagation();
    askDone(false);
  }
}, true);

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') {
    showLogin();
    throw new Error(data.error || '请先登录');
  }
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

// ---- 登录 / 账号 ----
function showLogin() {
  $('#app').hidden = true;
  $('#sheet').hidden = true;
  $('#login').hidden = false;
  $('#login-pw').focus();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-err').textContent = '';
  try {
    await api('/login', { method: 'POST', body: { password: $('#login-pw').value } });
    $('#login-pw').value = '';
    await boot();
  } catch (err) {
    $('#login-err').textContent = err.message;
  }
});

$('#logout').addEventListener('click', async () => {
  await api('/logout', { method: 'POST', body: {} }).catch(() => {});
  showLogin();
});

$$('[data-soon]').forEach((b) => b.addEventListener('click', () => toast(`「${b.dataset.soon}」还在开发`)));

// ---- 个人资料、主题色 ----
// [颜色, 名字, CSS 里 data-theme 的值]；颜色和服务器 lib/desk.js 的 ACCENTS 一一对应
const THEMES = [['#1d3557', '墨蓝', 'ink'], ['#1f5c4a', '松绿', 'pine'], ['#4b3a78', '黛紫', 'plum'], ['#7c4a1e', '赭石', 'ochre']];
function applySettings() {
  const s = state.settings;
  document.documentElement.dataset.theme = (THEMES.find((t) => t[0] === s.accent) || THEMES[0])[2];
  const initial = (s.name || '我').trim().slice(0, 1).toUpperCase();
  // 有头像用图片，没有就显示名字首字母
  $$('[data-avatar]').forEach((el) => {
    if (s.avatarAt) el.innerHTML = `<img src="${BASE}/api/avatar?v=${s.avatarAt}" alt="">`;
    else el.textContent = initial;
  });
  $('#avatar-remove').hidden = !s.avatarAt;
  $$('[data-profile-name]').forEach((el) => (el.textContent = s.name || '还没填名字'));
  $$('[data-profile-title]').forEach((el) => (el.textContent = s.title || '一人公司'));
  $$('[data-profile-sub]').forEach((el) => (el.textContent = `${s.title || '一人公司'}，一人工作室`));
}

async function saveSettings(patch) {
  try {
    state.settings = await api('/settings', { method: 'PATCH', body: patch });
  } catch (err) {
    toast(err.message);
    return;
  }
  applySettings();
  renderSettings();
  if (state.view === 'home') setHead();
}

// ---- 搜索 ----
$('#global-search').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  state.keyword = e.target.value.trim();
  state.dayFilter = '';
  setView('entries');
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    $('#global-search').focus();
  }
});

// ---- 月份 ----
function setPeriod(p) {
  state.period = p;
  state.selDay = '';
  state.dayFilter = '';
  $$('[data-period-label]').forEach((el) => (el.textContent = monthText(p)));
  monthChanged = true;
  refresh();
}
// 换月份后，数据回来时让日历、列表淡入一下
let monthChanged = false;
function afterMonthRender(...els) {
  if (!monthChanged) return;
  monthChanged = false;
  els.forEach((el) => replay(el));
}
$$('[data-shift]').forEach((b) => b.addEventListener('click', () => setPeriod(shiftMonth(state.period, Number(b.dataset.shift)))));
$$('[data-period-label]').forEach((b) => b.addEventListener('click', () => setPeriod(state.today.slice(0, 7))));

// ---- 视图 ----
const VIEWS = ['home', 'tasks', 'ledger', 'entries', 'categories', 'settings', 'blood-pressure', 'xianyu'];
function setHead(sub) {
  const s = state.settings;
  const titles = {
    // 总览的标题就是今天；副标题在数据回来后写今天的实际情况
    home: `${dayText(state.today)} ${weekday(state.today)}`,
    tasks: '我的任务',
    'blood-pressure': '血压记录',
    ledger: '收支日历',
    entries: '流水明细',
    categories: '分类',
    xianyu: '闲鱼店铺',
    settings: '设置',
  };
  $('#head-title').textContent = titles[state.view];
  if (sub !== undefined) $('#head-sub').textContent = sub;
  else if (state.view === 'home' && s.motto) $('#head-sub').textContent = s.motto;
  else if (state.view === 'settings') $('#head-sub').textContent = '个人资料与偏好';
}

function setView(v) {
  state.view = v;
  $$('[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  $$('.view').forEach((s) => (s.hidden = s.id !== `view-${v}`));
  replay($(`#view-${v}`), 'enter');
  $('#head-sub').textContent = '';
  setHead();
  try { localStorage.setItem('opc.view', v); } catch {}
  window.scrollTo(0, 0);
  refresh();
}
$$('[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

function refresh() {
  if (state.view === 'home') loadHomeBloodPressure();
  if (state.view === 'home') loadHomeXianyu();
  if (state.view === 'home') loadHome();
  else if (state.view === 'blood-pressure') loadBloodPressure();
  else if (state.view === 'tasks') loadTasksView();
  else if (state.view === 'ledger') loadLedger();
  else if (state.view === 'entries') loadEntries();
  else if (state.view === 'categories') loadCategoriesView();
  else if (state.view === 'xianyu') loadXianyu();
  else renderSettings();
}

// ---- 流水条目 ----
// 分类没有单独存图标，收入用向上箭头，支出用向下箭头
const entryCache = new Map();
function rowHtml(r, { showDate = false } = {}) {
  entryCache.set(r.id, r);
  const isInc = r.type === 'income';
  const title = r.note || r.category;
  const sub = [r.note ? r.category : '', showDate ? dayText(r.date) : ''].filter(Boolean).join('，');
  return `<div class="row-item">
    <button class="row-main" data-edit="${r.id}">
      <span class="row-ic ${isInc ? 'inc' : ''}">${icon(isInc ? 'up' : 'down')}</span>
      <span class="row-text"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>
      <span class="row-amt n ${isInc ? 'inc' : ''}">${isInc ? '+' : '-'}${yuan(r.amount)}</span>
    </button>
    <button class="row-del" data-del="${r.id}" aria-label="删除这笔">${icon('x')}</button>
  </div>`;
}
document.addEventListener('click', async (e) => {
  const edit = e.target.closest('[data-edit]');
  if (edit) return openSheet(entryCache.get(Number(edit.dataset.edit)));
  const del = e.target.closest('[data-del]');
  if (del) {
    const r = entryCache.get(Number(del.dataset.del));
    if (!r) return;
    const ok = await ask({
      title: '删除这笔流水？',
      text: `「${r.note || r.category}」${money(r.type === 'income' ? r.amount : -r.amount)}，删除后不能恢复。`,
      okText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/entries/${r.id}`, { method: 'DELETE' });
    } catch (err) {
      return toast(err.message);
    }
    toast('已删除');
    refresh();
  }
});

// ---- 总览 ----
async function loadHome() {
  const month = state.today.slice(0, 7);
  let s, rows;
  try {
    [s, rows] = await Promise.all([api(`/summary?period=${month}`), api(`/entries?period=${month}`), loadFocus(), loadTasks()]);
  } catch (e) {
    return toast(e.message);
  }
  if (state.view !== 'home') return;
  const hide = state.settings.hideAmt;
  const mask = (v) => (hide ? '****' : v);
  $('#home-month').textContent = `${Number(month.slice(5))}月账目`;
  $('#home-net').textContent = hide ? '¥ ****' : money(s.profit);
  $('#home-net').classList.toggle('neg-text', s.profit < 0);
  $('#home-inc').textContent = mask(yuan(s.income));
  $('#home-exp').textContent = mask(yuan(s.expense));
  const top = s.categories.filter((c) => c.type === 'expense').slice(0, 3);
  $('#home-top3').innerHTML = top.length
    ? top.map((c) => `<span class="mb-row"><span>${esc(c.name)}</span><span class="bar"><i style="width:${(c.amount / top[0].amount) * 100}%"></i></span><span class="val n">${mask(whole(c.amount))}</span></span>`).join('')
    : '<span class="muted">本月还没有支出</span>';
  renderDaily(month, rows, hide);
  $('#home-recent').innerHTML = rows.length
    ? rows.slice(0, 20).map((r) => rowHtml(r, { showDate: true })).join('')
    : '<p class="empty">这个月还没有流水。点右上角「记一笔」开始。</p>';

  renderFocus();
  renderHomeTasks();
  // 副标题：没写个人副标题时，用一句话说今天的情况
  if (!state.settings.motto) {
    const t = focusToday();
    const todo = todayTodo().length;
    const parts = [todo ? `今天还有 ${todo} 项待办` : '今天的任务都做完了'];
    parts.push(t ? `已专注 ${hours(t)} 小时` : '还没开始专注');
    if (!hide) parts.push(`本月净收入 ${money(s.profit)}`);
    $('#head-sub').textContent = `${parts.join('，')}。`;
  }
}

// 本月每天的收入（中线上方）和支出（下方），收支两边用同一个比例
// ---- 每天收支折线图（总览、收支日历共用）----
// 两条线共用一个纵轴；还没到的日子不画；悬停显示十字线、两个点和提示
const dailyCharts = {};
function renderDaily(month, rows, hide, where = 'home') {
  const days = lastDay(month);
  const inc = new Array(days + 1).fill(0);
  const exp = new Array(days + 1).fill(0);
  for (const r of rows) (r.type === 'income' ? inc : exp)[Number(r.date.slice(8))] += r.amount;
  // 画到哪一天：本月画到今天，以前的月份画满，以后的月份不画
  const thisMonth = state.today.slice(0, 7);
  const lastIdx = month < thisMonth ? days : month === thisMonth ? Number(state.today.slice(8)) : 0;
  dailyCharts[where] = { month, days, inc, exp, lastIdx, hide };
  drawDaily(where);
}

// 纵轴取整：最大值往上取到 1/2/2.5/5 × 10^n 的 4 等分
function niceStep(maxYuan) {
  const raw = Math.max(maxYuan, 100) / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * pow).find((st) => st >= raw);
}
const axisYuan = (y) => (y >= 10000 ? `${+(y / 10000).toFixed(1)}万` : fmt0.format(y));

function drawDaily(where) {
  const c = dailyCharts[where];
  const el = $(`#${where}-daily`);
  if (!c || !el) return;
  const W = el.clientWidth;
  const H = el.clientHeight;
  if (W < 60 || H < 60) return;
  const { month, days, inc, exp, lastIdx, hide } = c;
  const maxYuan = Math.max(...inc.slice(1, lastIdx + 1), ...exp.slice(1, lastIdx + 1), 0) / 100;
  const step = niceStep(maxYuan);
  const top = step * 4;
  const padL = hide ? 8 : 40;
  const padR = 40;
  const padT = 8;
  const padB = 22;
  const x = (d) => padL + ((d - 1) / Math.max(days - 1, 1)) * (W - padL - padR);
  const y = (cents) => padT + (1 - cents / 100 / top) * (H - padT - padB);

  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${monthText(month)}每天收入和支出折线图">`;
  // 横向网格和纵轴刻度
  for (let k = 0; k <= 4; k++) {
    const yy = Math.round(y(k * step * 100)) + 0.5;
    svg += `<line class="${k ? 'grid' : 'base'}" x1="${padL}" x2="${W - padR}" y1="${yy}" y2="${yy}"/>`;
    if (!hide) svg += `<text class="tick" x="${padL - 6}" y="${yy + 4}" text-anchor="end">${axisYuan(k * step)}</text>`;
  }
  // 横轴：1、5、10…和月底
  const ticks = [...new Set([1, 5, 10, 15, 20, 25, days])].filter((d) => d === 1 || d === days || days - d >= 3);
  for (const d of ticks) svg += `<text class="tick" x="${x(d)}" y="${H - 6}" text-anchor="middle">${d}日</text>`;

  if (lastIdx >= 1) {
    const path = (arr) => Array.from({ length: lastIdx }, (_, i) => `${i ? 'L' : 'M'}${x(i + 1).toFixed(1)} ${y(arr[i + 1]).toFixed(1)}`).join('');
    svg += `<path class="l exp" d="${path(exp)}"/><path class="l inc" d="${path(inc)}"/>`;
    // 线尾的点和名字：名字不压到横轴的日期上；两个名字挨得太近时，把上面那个往上推
    const yi = y(inc[lastIdx]);
    const ye = y(exp[lastIdx]);
    const floor = H - padB - 8;
    const labels = [{ t: '收入', y: Math.min(yi, floor) }, { t: '支出', y: Math.min(ye, floor) }].sort((p, q) => p.y - q.y);
    if (labels[1].y - labels[0].y < 14) labels[0].y = labels[1].y - 14;
    const xe = x(lastIdx);
    svg += `<circle class="end exp" cx="${xe}" cy="${ye}" r="4"/><circle class="end inc" cx="${xe}" cy="${yi}" r="4"/>`;
    for (const lb of labels) svg += `<text class="end-label" x="${xe + 8}" y="${lb.y + 4}">${lb.t}</text>`;
    // 悬停层
    svg += `<g class="hover"><line class="cross" x1="0" x2="0" y1="${padT}" y2="${H - padB}"/>
      <circle class="dot exp" r="4.5"/><circle class="dot inc" r="4.5"/></g>`;
  }
  svg += '</svg>';

  // 给读屏用的表格
  let table = `<table class="sr-only"><caption>${monthText(month)}每天收支</caption><tr><th>日期</th><th>收入</th><th>支出</th></tr>`;
  for (let d = 1; d <= lastIdx; d++) table += `<tr><td>${d}日</td><td>${hide ? '隐藏' : yuan(inc[d])}</td><td>${hide ? '隐藏' : yuan(exp[d])}</td></tr>`;
  table += '</table>';
  el.innerHTML = `${svg}<div class="daily-tip"></div>${table}`;

  if (lastIdx < 1) return;
  const g = el.querySelector('.hover');
  const tip = el.querySelector('.daily-tip');
  const move = (e) => {
    const rect = el.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const d = Math.min(lastIdx, Math.max(1, Math.round(((px - padL) / (W - padL - padR)) * (days - 1)) + 1));
    const xx = x(d);
    g.querySelector('.cross').setAttribute('x1', xx);
    g.querySelector('.cross').setAttribute('x2', xx);
    g.querySelector('.dot.inc').setAttribute('cx', xx);
    g.querySelector('.dot.inc').setAttribute('cy', y(inc[d]));
    g.querySelector('.dot.exp').setAttribute('cx', xx);
    g.querySelector('.dot.exp').setAttribute('cy', y(exp[d]));
    const date = `${month}-${String(d).padStart(2, '0')}`;
    const v = (cents) => (hide ? '****' : `¥${yuan(cents)}`);
    const net = inc[d] - exp[d];
    tip.innerHTML = `<b>${dayText(date)} ${weekday(date)}</b>
      <span><i class="ln inc"></i>收入<em>${v(inc[d])}</em></span>
      <span><i class="ln exp"></i>支出<em>${v(exp[d])}</em></span>
      <span>净收支<em>${hide ? '****' : money(net)}</em></span>`;
    // 提示框放在十字线旁边，靠右时翻到左边
    const tw = tip.offsetWidth || 140;
    tip.style.left = `${xx + 12 + tw > W ? xx - 12 - tw : xx + 12}px`;
    tip.style.top = `${padT}px`;
    el.classList.add('hovering');
  };
  el.onpointermove = move;
  el.onpointerdown = move;
  el.onpointerleave = () => el.classList.remove('hovering');
}

// 容器大小变了（窗口缩放、切换页面）就按新尺寸重画
const dailyObserver = new ResizeObserver((entries) => {
  for (const en of entries) drawDaily(en.target.id.replace('-daily', ''));
});
['home-daily', 'ledger-daily'].forEach((id) => $(`#${id}`) && dailyObserver.observe($(`#${id}`)));

function focusToday() {
  const f = state.focus;
  if (!f) return 0;
  const cur = f.current;
  return f.today + (cur && cur.date === state.today ? Math.max(0, Math.round((Date.now() - state.focusAt) / 1000)) : 0);
}

// ---- 专注计时 ----
async function loadFocus() {
  state.focus = await api('/focus');
  state.focusAt = Date.now();
}

// 正在计时的那段到现在为止多少秒
function runningSecs() {
  const f = state.focus;
  if (!f?.current) return 0;
  return Math.max(0, Math.round((f.now + (Date.now() - state.focusAt) - f.current.started_at) / 1000));
}

function renderFocus() {
  const f = state.focus;
  if (!f) return;
  const run = runningSecs();
  const cur = f.current;
  const todayIdx = f.week.findIndex((d) => d.date === state.today);
  // 服务器已把正在计时的那段算到拉取时为止，这里只补上拉取之后过去的秒数
  const extra = cur ? Math.max(0, Math.round((Date.now() - state.focusAt) / 1000)) : 0;
  const kindKey = cur?.kind === 'other' ? 'other' : 'deep';
  const week = f.week.map((d) => (cur && d.date === cur.date ? { ...d, [kindKey]: d[kindKey] + extra } : d));
  const today = f.today + (cur && cur.date === state.today ? extra : 0);

  $('#focus-today').textContent = hours(today);
  const diff = today - f.yesterday;
  $('#focus-vs').textContent = !today && !f.yesterday
    ? '选好类型，点「开始计时」。'
    : !f.yesterday ? '昨天没有记录。'
    : Math.abs(diff) < 360 ? '和昨天差不多。' : `比昨天${diff > 0 ? '多' : '少'} ${hours(Math.abs(diff))} 小时。`;

  const deepSum = week.reduce((a, d) => a + d.deep, 0);
  const otherSum = week.reduce((a, d) => a + d.other, 0);
  $('#focus-week').innerHTML = deepSum + otherSum
    ? `本周 <b>${hours(deepSum + otherSum)}</b> 小时，其中深度工作 <b>${hours(deepSum)}</b>，其他 <b>${hours(otherSum)}</b>。`
    : '本周还没有专注记录。';

  // 柱子按本周最长那天缩放，最少按 6 小时算，免得一点时长就顶满
  const maxSecs = Math.max(6 * 3600, ...week.map((d) => d.deep + d.other));
  $('#focus-bars').innerHTML = week
    .map((d) => `<div title="${dayText(d.date)}：深度工作 ${hours(d.deep)} 小时，其他 ${hours(d.other)} 小时">
      <i class="other" style="height:${(d.other / maxSecs) * 100}%"></i>
      <i class="deep" style="height:${(d.deep / maxSecs) * 100}%"></i>
    </div>`)
    .join('');
  $('#focus-days').innerHTML = week
    .map((d, i) => `<span class="${i === todayIdx ? 'today-d' : ''}">${i === todayIdx ? '今天' : '一二三四五六日'[i]}</span>`)
    .join('');

  $('#focus-idle').hidden = Boolean(cur);
  $('#focus-running').hidden = !cur;
  if (cur) {
    $('#focus-kind-label').textContent = cur.kind === 'other' ? '其他' : '深度工作';
    const s = run;
    const hh = Math.floor(s / 3600);
    $('#focus-clock').textContent = `${hh ? `${hh}:` : ''}${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }
}

setInterval(() => {
  if (state.view === 'home' && state.focus?.current) renderFocus();
}, 1000);

$$('#focus-kind button').forEach((b) =>
  b.addEventListener('click', () => {
    state.focusKind = b.dataset.kind;
    $$('#focus-kind button').forEach((x) => {
      x.classList.toggle('on', x === b);
      x.setAttribute('aria-pressed', String(x === b));
    });
  })
);
$('#focus-start').addEventListener('click', async () => {
  try {
    state.focus = await api('/focus/start', { method: 'POST', body: { kind: state.focusKind } });
    state.focusAt = Date.now();
  } catch (err) {
    return toast(err.message);
  }
  renderFocus();
});
$('#focus-stop').addEventListener('click', async () => {
  try {
    state.focus = await api('/focus/stop', { method: 'POST', body: {} });
    state.focusAt = Date.now();
  } catch (err) {
    return toast(err.message);
  }
  toast(state.focus.discarded ? '不到 1 分钟，这段没有记录' : '已记录这段专注');
  renderFocus();
});

// ---- 我的任务 ----
const TAGS = ['设计', '开发', '内容', '沟通', '整理', '规划', '学习'];
state.tasks = [];
state.taskFilter = 'all';

function shiftDay(d, n) {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
function dateLabel(d) {
  if (d === state.today) return '今天';
  if (d === shiftDay(state.today, 1)) return '明天';
  if (d === shiftDay(state.today, -1)) return '昨天';
  return dayText(d);
}
// 本周一到本周日
function thisWeek() {
  const dow = new Date(`${state.today}T00:00:00Z`).getUTCDay();
  const mon = shiftDay(state.today, -((dow + 6) % 7));
  return [mon, shiftDay(mon, 6)];
}
const isLate = (t) => !t.done && t.date < state.today;
// 以前的任务今天才做完，也算在今天里，勾完不会突然消失
const doneToday = (t) => t.done && t.done_at && new Date(t.done_at).toLocaleDateString('sv-SE') === state.today;
const inToday = (t) => t.date === state.today || isLate(t) || doneToday(t);
// 今天要做的：今天的，加上以前没做完的
const todayTodo = () => state.tasks.filter((t) => !t.done && t.date <= state.today);

async function loadTasks() {
  state.tasks = await api('/tasks');
  updateTaskBadge();
}
function updateTaskBadge() {
  const n = todayTodo().length;
  $('#nav-task-count').textContent = n ? String(n) : '';
}

const timeText = (t) => (t.start_time ? (t.end_time ? `${t.start_time}-${t.end_time}` : t.start_time) : '');
function taskRow(t, { showDate = true } = {}) {
  const cls = ['task-row', t.done ? 'done' : '', isLate(t) ? 'late' : ''].join(' ');
  const dateCls = isLate(t) ? 'late' : t.date === state.today ? 'is-today' : '';
  const meta = timeText(t);
  return `<div class="${cls}">
    <button class="check" role="checkbox" aria-checked="${t.done}" aria-label="${t.done ? '标记为没完成' : '标记为完成'}：${esc(t.title)}" data-task-toggle="${t.id}">${icon('check')}</button>
    <button class="task-main" data-task-edit="${t.id}"><b>${esc(t.title)}</b>${meta ? `<small>${meta}</small>` : ''}</button>
    ${showDate ? `<span class="task-date ${dateCls}">${isLate(t) ? `逾期，${dateLabel(t.date)}` : dateLabel(t.date)}</span>` : ''}
    <span class="tag tag-${t.tag}">${t.tag}</span>
    <button class="row-del" data-task-del="${t.id}" aria-label="删除任务">${icon('x')}</button>
  </div>`;
}

const TASK_FILTERS = {
  all: () => true,
  today: inToday,
  upcoming: (t) => !t.done && t.date > state.today,
  done: (t) => t.done,
};

function renderHomeTasks() {
  const list = state.tasks.filter(inToday);
  const done = list.filter((t) => t.done).length;
  $('#home-task-link').textContent = list.length ? `${done} / ${list.length} 已完成` : '全部任务';
  $('#home-tasks').innerHTML = list.length
    ? list.map((t) => taskRow(t, { showDate: t.date !== state.today })).join('')
    : '<p class="empty">今天还没有任务。在下面写一项，回车就加上。</p>';
}

async function loadTasksView() {
  try {
    await loadTasks();
  } catch (e) {
    return toast(e.message);
  }
  renderTasksView();
}

function renderTasksView() {
  const tasks = state.tasks;
  const open = tasks.filter((t) => !t.done).length;
  setHead(`共 ${tasks.length} 项，未完成 ${open} 项`);
  $$('#task-filter button').forEach((b) => {
    b.classList.toggle('on', b.dataset.filter === state.taskFilter);
    b.querySelector('span').textContent = tasks.filter(TASK_FILTERS[b.dataset.filter]).length;
  });
  const list = tasks.filter(TASK_FILTERS[state.taskFilter]);
  const empty = {
    all: '还没有任务。在上面写一项，回车就加上。',
    today: '今天没有要做的事。',
    upcoming: '后面几天还没有安排。',
    done: '还没有完成的任务。',
  };
  $('#task-list').innerHTML = list.length ? list.map((t) => taskRow(t)).join('') : `<p class="empty">${empty[state.taskFilter]}</p>`;

  // 概况
  const todayList = tasks.filter((t) => t.date === state.today);
  const todayDone = todayList.filter((t) => t.done).length;
  $('#ts-today').innerHTML = `${todayDone} <small>/ ${todayList.length}</small>`;
  $('#ts-today-bar').style.width = `${todayList.length ? (todayDone / todayList.length) * 100 : 0}%`;
  $('#ts-open').textContent = open;
  const [mon, sun] = thisWeek();
  $('#ts-week').textContent = tasks.filter((t) => t.done && t.date >= mon && t.date <= sun).length;
  const byTag = new Map();
  for (const t of tasks) if (!t.done) byTag.set(t.tag, (byTag.get(t.tag) || 0) + 1);
  const tags = [...byTag].sort((a, b) => b[1] - a[1]);
  const max = tags[0]?.[1] || 1;
  $('#ts-tags').innerHTML = tags.length
    ? tags.map(([name, n]) => `<li><span>${name}</span><span class="bar"><i style="width:${(n / max) * 100}%"></i></span><span class="val n">${n}</span></li>`).join('')
    : '<li class="muted">都做完了</li>';
}

function afterTaskChange() {
  updateTaskBadge();
  if (state.view === 'tasks') renderTasksView();
  if (state.view === 'home') loadHome();
}

$('#task-filter').addEventListener('click', (e) => {
  const b = e.target.closest('[data-filter]');
  if (!b) return;
  state.taskFilter = b.dataset.filter;
  renderTasksView();
  replay($('#task-list'));
});

$('#ta-tag').innerHTML = TAGS.map((t) => `<option>${t}</option>`).join('');
$('#ta-tag').value = '规划';
$('#task-add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    title: $('#ta-title').value, tag: $('#ta-tag').value, date: $('#ta-date').value || state.today,
    start_time: $('#ta-start').value, end_time: $('#ta-end').value,
  };
  // 只填了结束、没填开始，说清楚而不是悄悄丢掉
  if (body.end_time && !body.start_time) return toast('填了结束时间，也要填开始时间');
  try {
    await api('/tasks', { method: 'POST', body });
  } catch (err) {
    return toast(err.message);
  }
  $('#ta-title').value = '';
  $('#ta-start').value = '';
  $('#ta-end').value = '';
  toast('已添加任务');
  await loadTasks();
  afterTaskChange();
  $('#ta-title').focus();
});
$('#home-task-add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('#home-task-title').value;
  if (!title.trim()) return;
  try {
    await api('/tasks', { method: 'POST', body: { title, date: state.today } });
  } catch (err) {
    return toast(err.message);
  }
  $('#home-task-title').value = '';
  await loadTasks();
  renderHomeTasks();
  updateTaskBadge();
});

document.addEventListener('click', async (e) => {
  const tog = e.target.closest('[data-task-toggle]');
  if (tog) {
    const t = state.tasks.find((x) => x.id === Number(tog.dataset.taskToggle));
    if (!t) return;
    // 先在界面上勾上，请求失败再改回来
    t.done = !t.done;
    afterTaskChangeLocal();
    try {
      Object.assign(t, await api(`/tasks/${t.id}`, { method: 'PATCH', body: { done: t.done } }));
    } catch (err) {
      t.done = !t.done;
      toast(err.message);
    }
    afterTaskChangeLocal();
    return;
  }
  const edit = e.target.closest('[data-task-edit]');
  if (edit) return openTask(state.tasks.find((x) => x.id === Number(edit.dataset.taskEdit)));
  const del = e.target.closest('[data-task-del]');
  if (del) {
    const t = state.tasks.find((x) => x.id === Number(del.dataset.taskDel));
    if (t && (await ask({ title: '删除这个任务？', text: `「${t.title}」，删除后不能恢复。`, okText: '删除', danger: true }))) deleteTask(t);
  }
});
// 勾选只重画任务部分，不重新拉总览的其他数据
function afterTaskChangeLocal() {
  updateTaskBadge();
  if (state.view === 'tasks') renderTasksView();
  if (state.view === 'home') renderHomeTasks();
}

async function deleteTask(t) {
  try {
    await api(`/tasks/${t.id}`, { method: 'DELETE' });
  } catch (err) {
    return toast(err.message);
  }
  state.tasks = state.tasks.filter((x) => x.id !== t.id);
  toast('已删除任务');
  closeTask();
  afterTaskChangeLocal();
}

// 修改任务
let editingTask = null;
let editTag = '规划';
function renderTaskTags() {
  $('#tf-tags').innerHTML = TAGS.map((t) => `<button type="button" data-tag="${t}" class="${t === editTag ? 'on' : ''}" aria-pressed="${t === editTag}">${t}</button>`).join('');
}
function openTask(t) {
  if (!t) return;
  editingTask = t;
  editTag = t.tag;
  $('#tf-title').value = t.title;
  $('#tf-date').value = t.date;
  $('#tf-start').value = t.start_time || '';
  $('#tf-end').value = t.end_time || '';
  $('#tf-err').textContent = '';
  renderTaskTags();
  $('#task-sheet').hidden = false;
  setTimeout(() => $('#tf-title').focus(), 50);
}
const closeTask = () => ($('#task-sheet').hidden = true);
$$('[data-task-close]').forEach((el) => el.addEventListener('click', closeTask));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#task-sheet').hidden) closeTask();
});
$('#tf-tags').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tag]');
  if (!b) return;
  editTag = b.dataset.tag;
  renderTaskTags();
});
$('#task-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { title: $('#tf-title').value, tag: editTag, date: $('#tf-date').value, start_time: $('#tf-start').value, end_time: $('#tf-end').value };
  if (body.end_time && !body.start_time) {
    $('#tf-err').textContent = '填了结束时间，也要填开始时间';
    return;
  }
  try {
    Object.assign(editingTask, await api(`/tasks/${editingTask.id}`, { method: 'PATCH', body }));
  } catch (err) {
    $('#tf-err').textContent = err.message;
    return;
  }
  toast('已保存任务');
  closeTask();
  await loadTasks();
  afterTaskChangeLocal();
});
$('#tf-delete').addEventListener('click', async () => {
  if (!editingTask) return;
  if (await ask({ title: '删除这个任务？', text: `「${editingTask.title}」，删除后不能恢复。`, okText: '删除', danger: true })) deleteTask(editingTask);
});

// ---- 收支日历 ----
async function loadLedger() {
  const period = state.period;
  let s, rows;
  try {
    [s, rows] = await Promise.all([api(`/summary?period=${period}`), api(`/entries?period=${period}`)]);
  } catch (e) {
    return toast(e.message);
  }
  if (period !== state.period || state.view !== 'ledger') return;
  state.summary = s;
  state.monthRows = rows;
  setHead(`${monthText(period)}，已记 ${rows.length} 笔，按实际收付款日期记录`);

  $('#sum-net').textContent = money(s.profit);
  $('#sum-net').closest('.sum-cell').classList.toggle('neg', s.profit < 0);
  $('#sum-inc').textContent = money(s.income);
  $('#sum-exp').textContent = money(s.expense);

  // 默认选中：今天在这个月就选今天，否则选最近一笔流水那天，都没有就选 1 号
  if (!state.selDay || state.selDay.slice(0, 7) !== period) {
    state.selDay = state.today.startsWith(period) ? state.today : rows[0]?.date || `${period}-01`;
  }
  renderCalendar();
  renderDay();
  const big = [...rows].sort((a, b) => b.amount - a.amount).slice(0, 12);
  $('#big-list').innerHTML = big.length
    ? big.map((r) => rowHtml(r, { showDate: true })).join('')
    : `<p class="empty">${monthText(period)}还没有流水。</p>`;
  renderDaily(period, rows, false, 'ledger');
  afterMonthRender($('.lsum'), $('#cal'), $('#day-card'), $('#big-list'), $('#ledger-daily'));
}

function renderCalendar() {
  const p = state.period;
  const byDay = new Map();
  for (const r of state.monthRows) {
    const d = byDay.get(r.date) || { inc: 0, exp: 0 };
    d[r.type === 'income' ? 'inc' : 'exp'] += r.amount;
    byDay.set(r.date, d);
  }
  const narrow = matchMedia('(max-width: 719px)').matches;
  const maxInc = Math.max(1, ...[...byDay.values()].map((d) => d.inc));
  const first = new Date(Number(p.slice(0, 4)), Number(p.slice(5)) - 1, 1).getDay();
  let html = '<span class="day pad"></span>'.repeat(first);
  for (let i = 1; i <= lastDay(p); i++) {
    const date = `${p}-${String(i).padStart(2, '0')}`;
    const d = byDay.get(date);
    const cls = ['day'];
    // 收入越多底色越深，分三档
    if (d?.inc) cls.push(d.inc / maxInc > 0.66 ? 'l3' : d.inc / maxInc > 0.33 ? 'l2' : 'l1');
    if (date === state.today) cls.push('today');
    if (date > state.today) cls.push('future');
    if (date === state.selDay) cls.push('sel');
    const title = d ? `${dayText(date)}：收入 ${yuan(d.inc)}，支出 ${yuan(d.exp)}` : dayText(date);
    html += `<button class="${cls.join(' ')}" data-date="${date}" title="${title}" aria-pressed="${date === state.selDay}">
      <span class="dn n">${i}</span>
      ${d?.inc ? `<span class="di n">${narrow ? tiny(d.inc) : `+${whole(d.inc)}`}</span>` : ''}
      ${d?.exp ? `<span class="de n"><span class="lbl">支出 </span>-${narrow ? tiny(d.exp) : whole(d.exp)}</span>` : ''}
      ${d?.inc && d.exp > d.inc ? '<i class="loss" title="当天支出比收入多"></i>' : ''}
    </button>`;
  }
  $('#cal').innerHTML = html;
}
matchMedia('(max-width: 719px)').addEventListener('change', () => state.view === 'ledger' && state.monthRows && renderCalendar());

$('#cal').addEventListener('click', (e) => {
  const b = e.target.closest('.day[data-date]');
  if (!b) return;
  state.selDay = b.dataset.date;
  renderCalendar();
  renderDay();
  replay($('#day-card'));
});

function renderDay() {
  const d = state.selDay;
  const rows = state.monthRows
    .filter((r) => r.date === d)
    .sort((a, b) => (a.type === b.type ? 0 : a.type === 'income' ? -1 : 1));
  $('#day-date').textContent = dayText(d);
  $('#day-week').textContent = `${weekday(d)}${d === state.today ? '，今天' : ''}`;
  const dayInc = sum(rows, 'income');
  const dayExp = sum(rows, 'expense');
  const net = dayInc - dayExp;
  $('#day-inc').textContent = money(dayInc);
  $('#day-exp').textContent = money(dayExp);
  // 当日盈利：赚了绿色带 +，亏了标题改「当日亏损」显示红色，没流水灰色
  $('#day-net-label').textContent = net < 0 ? '当日亏损' : '当日盈利';
  $('#day-net').textContent = net > 0 ? `+${money(net)}` : money(net);
  $('#day-profit').classList.toggle('loss', net < 0);
  $('#day-profit').classList.toggle('zero', net === 0);
  $('#day-count').textContent = rows.length ? `当日流水 ${rows.length} 笔` : '当日流水';
  $('#day-list').innerHTML = rows.length
    ? rows.map((r) => rowHtml(r)).join('')
    : `<p class="empty">${d > state.today ? '这天还没到。' : '这天还没有流水。'}</p>`;
  $('#day-add-text').textContent = `给 ${dayText(d)}记一笔`;

  const top = state.summary.categories.filter((c) => c.type === 'expense').slice(0, 3);
  const max = top[0]?.amount || 1;
  $('#top3').innerHTML = top.length
    ? top.map((c) => `<li><span>${esc(c.name)}</span><span class="bar"><i style="width:${(c.amount / max) * 100}%"></i></span><span class="val n">${whole(c.amount)}</span></li>`).join('')
    : '<li class="muted">本月还没有支出</li>';
}
$('#day-add').addEventListener('click', () => openSheet(null, { date: state.selDay }));

// ---- 闲鱼店铺 ----
// 数据全部来自闲管家：服务器定时同步订单和卡密成本；利润 = 实付 − 退款 − 卡密成本 − 手续费
// 这里拿到本月每一单，按天、时段、星期、商品编号、早餐/正餐在浏览器里汇总画图
const xy = { data: null, seller: '', day: '', hourMode: 'all', rankSort: 'orders', filter: 'all' };
const XY_TAGS = ['正餐', '早餐', '其他', '未分类']; // 颜色按这个顺序固定分配，不跟着排名变
const tagCls = (t) => `t${Math.max(0, XY_TAGS.indexOf(t))}`;
const signed = (c) => (c > 0 ? `+${money(c)}` : money(c));
const pct = (a, b) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—');
const marginText = (t) => pct(t.profit, t.revenue);
const hm = (sec) => new Date(sec * 1000).toTimeString().slice(0, 5);
function syncText(d) {
  if (!d.configured) return '还没有配置闲管家接口';
  if (d.running) return '正在同步…';
  const s = d.sync;
  if (!s) return '还没有同步过';
  if (!s.ok) return `同步失败：${s.error}`;
  const t = new Date(s.at);
  const date = t.toLocaleDateString('sv-SE');
  const when = `${date === state.today ? '今天' : dayText(date)} ${t.toTimeString().slice(0, 5)}`;
  return `同步于 ${when}${s.error ? `（${s.error}）` : ''}`;
}
// 合计：单数不含全额退款（另记 refunds），金额全部算上
function addUp(rows) {
  const t = { orders: 0, refunds: 0, quantity: 0, revenue: 0, cost: 0, fee: 0, profit: 0 };
  for (const o of rows) {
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
const valid = (rows) => rows.filter((o) => !o.full_refund);
// 超级擦亮花费按天记，只扣在月合计和每天利润上（分不到具体商品）
function withPromo(t, promo) {
  t.promo = promo || 0;
  t.profit -= t.promo;
  return t;
}
const promoOn = (d) => xy.data?.promo?.[d] || 0;
function countByTag(rows) {
  const m = {};
  for (const o of rows) m[o.tag] = (m[o.tag] || 0) + 1;
  return m;
}
function xyRow(title, sub, amount, orderNo = '') {
  const up = amount >= 0;
  const main = orderNo ? `<button class="row-main" data-order="${esc(orderNo)}" title="订单号 ${esc(orderNo)}，点击填写成本">` : '<div class="row-main">';
  return `<div class="row-item">${main}
    <span class="row-ic ${up ? 'inc' : 'loss'}">${icon(up ? 'up' : 'down')}</span>
    <span class="row-text"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>
    <span class="row-amt n ${up ? 'inc' : 'neg-text'}">${signed(amount)}</span>
  ${orderNo ? '</button>' : '</div>'}</div>`;
}
const STATUS = { 12: '待发货', 21: '已发货', 22: '已完成', 23: '已退款', 24: '已关闭' };
const REFUND = { 1: '退款待处理', 2: '待买家退货', 3: '待收退货', 4: '退款关闭', 6: '已拒绝退款', 8: '待确认退货地址' };
function orderSub(o) {
  const parts = [`${dayText(o.date)} ${hm(o.pay_time)}`, o.code ? `#${o.code}` : '无编号', o.tag];
  if (xy.data?.sellers.length > 1 && !xy.seller) parts.push(o.seller);
  if (o.full_refund) parts.push(`全额退款 ${yuan(o.refunded)}，成本按 0 算`);
  else {
    parts.push(`售 ${yuan(o.revenue)} / 本 ${o.cost_missing ? '缺' : yuan(o.cost)}${o.cost_manual ? '（手填）' : ''}`);
    if (o.refunded > 0) parts.push(`部分退款 ${yuan(o.refunded)}`);
  }
  if (REFUND[o.refund_status]) parts.push(REFUND[o.refund_status]);
  else if (o.order_status !== 22 && STATUS[o.order_status]) parts.push(STATUS[o.order_status]);
  return parts.join(' · ');
}

// ---------- 柱状图（SVG，按容器实际宽度画，文字不缩放）----------
// cols: [{ tick, segs: [{ cls, v }], tip }]；只有一段时允许负数（利润）
const svgNS = (tag, attrs, inner = '') => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}>${inner}</${tag}>`;
function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((m) => m >= v);
}
// 一根柱子：离基线远的一端圆角 4px，贴基线的一端是直角
function barPath(x, y, w, h, up) {
  const r = Math.min(4, w / 2, h);
  if (h <= 0) return '';
  return up
    ? `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`
    : `M${x},${y}V${y + h - r}Q${x},${y + h} ${x + r},${y + h}H${x + w - r}Q${x + w},${y + h} ${x + w},${y + h - r}V${y}Z`;
}
function drawBars(el, cols, { yFmt = (v) => String(v), sel = -1, onPick } = {}) {
  const W = Math.max(240, el.clientWidth || 600);
  const H = Number(el.dataset.h) || 160;
  const padL = 40, padR = 4, padT = 10, padB = 22;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  let hi = 0, lo = 0;
  for (const c of cols) {
    const pos = c.segs.reduce((s, g) => s + Math.max(0, g.v), 0);
    const neg = c.segs.reduce((s, g) => s + Math.min(0, g.v), 0);
    hi = Math.max(hi, pos);
    lo = Math.min(lo, neg);
  }
  // 上下各自取个整数边界；刻度用同一个步长（1、2、5 × 10ⁿ），再补上两头的边界，离得太近（<22px）的不标，正负悬殊时也不会挤在一起
  hi = niceMax(hi);
  lo = lo < 0 ? -niceMax(-lo) : 0;
  const y = (v) => padT + ((hi - v) / (hi - lo)) * plotH;
  const raw = Math.max(1, (hi - lo) / Math.max(2, Math.min(4, Math.floor(plotH / 30))));
  const p10 = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * p10).find((m) => m >= raw);
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  for (const v of [hi, lo]) if (ticks.every((t) => Math.abs(y(t) - y(v)) >= 22)) ticks.push(v);
  const slot = plotW / cols.length;
  const bw = Math.max(2, Math.min(28, slot * 0.66));
  let g = '';
  let hits = '';
  for (const v of ticks) {
    g += svgNS('line', { class: v === 0 ? 'base' : 'grid', x1: padL, x2: W - padR, y1: y(v), y2: y(v) });
    g += svgNS('text', { class: 'tick', x: padL - 6, y: y(v) + 4, 'text-anchor': 'end' }, esc(yFmt(v)));
  }
  cols.forEach((c, i) => {
    const x = padL + slot * i + (slot - bw) / 2;
    const dim = sel >= 0 && sel !== i ? ' dim' : '';
    // 叠加的段之间留 2px 缝；只有最上面一段有圆角
    let up = 0;
    const segs = c.segs.filter((s) => s.v > 0);
    segs.forEach((s, k) => {
      const top = y(up + s.v), bottom = y(up);
      const gap = k > 0 ? 2 : 0;
      const h = bottom - top - gap;
      if (h > 0.5) g += svgNS('path', { class: `bar ${s.cls}${dim}`, d: k === segs.length - 1 ? barPath(x, top, bw, h, true) : `M${x},${top}h${bw}v${h}h${-bw}Z` });
      up += s.v;
    });
    for (const s of c.segs.filter((s) => s.v < 0)) {
      const h = y(s.v) - y(0);
      if (h > 0.5) g += svgNS('path', { class: `bar ${s.cls}${dim}`, d: barPath(x, y(0), bw, h, false) });
    }
    if (c.tick) g += svgNS('text', { class: 'tick', x: x + bw / 2, y: H - 6, 'text-anchor': 'middle' }, esc(c.tick));
    hits += svgNS('rect', { class: 'hit', x: padL + slot * i, y: padT, width: slot, height: plotH, 'data-i': i });
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img">${hits}${g}</svg><div class="xy-tip"></div>`;
  const tip = el.querySelector('.xy-tip');
  const show = (i) => {
    if (!cols[i]?.tip) return (tip.style.visibility = 'hidden');
    tip.innerHTML = cols[i].tip;
    tip.style.visibility = 'visible';
    const cx = padL + slot * (i + 0.5);
    const left = Math.min(Math.max(0, cx - tip.offsetWidth / 2), W - tip.offsetWidth);
    tip.style.left = `${left}px`;
  };
  el.querySelector('svg').addEventListener('pointerover', (e) => e.target.dataset.i && show(Number(e.target.dataset.i)));
  el.querySelector('svg').addEventListener('pointerleave', () => (tip.style.visibility = 'hidden'));
  if (onPick) el.querySelector('svg').addEventListener('click', (e) => e.target.dataset.i && onPick(Number(e.target.dataset.i)));
  el.classList.toggle('pickable', Boolean(onPick));
}
function tipHtml(title, lines) {
  return `<b>${esc(title)}</b>${lines.map(([cls, name, val]) => `<span>${cls ? `<i class="sq ${cls}"></i>` : ''}${esc(name)}<em>${esc(val)}</em></span>`).join('')}`;
}
const tagSegs = (counts) => XY_TAGS.map((t) => ({ cls: tagCls(t), v: counts[t] || 0 }));
const tagLines = (counts) => XY_TAGS.filter((t) => counts[t]).map((t) => [tagCls(t), t, `${counts[t]} 单`]);
// 图例只列本月出现过的分类
function renderLegends(tags) {
  const html = tags.length > 1 ? XY_TAGS.filter((t) => tags.includes(t)).map((t) => `<span><i class="sq ${tagCls(t)}"></i>${t}</span>`).join('') : '';
  $$('.xy-view [data-legend]').forEach((el) => (el.innerHTML = html));
}

// ---------- 加载 ----------
async function loadHomeXianyu() {
  let o;
  try {
    o = await api('/xianyu/overview');
  } catch {
    return;
  }
  if (state.view !== 'home') return;
  const hide = state.settings.hideAmt;
  for (const [id, t] of [['#xyh-today', o.today], ['#xyh-month', o.month]]) {
    $(id).textContent = hide ? '****' : signed(t.profit);
    $(id).classList.toggle('neg-text', !hide && t.profit < 0);
  }
  $('#xyh-today-sub').textContent = `${o.today.orders} 单${o.today.refunds ? `，退款 ${o.today.refunds} 单` : ''}`;
  $('#xyh-month-sub').textContent = `${o.month.orders} 单${hide ? '' : `，利润率 ${marginText(o.month)}`}`;
  $('#xyh-sync').textContent = syncText(o);
}

async function loadXianyu() {
  const period = state.period;
  const seller = xy.seller;
  let d;
  try {
    d = await api(`/xianyu?${new URLSearchParams({ month: period, seller })}`);
  } catch (e) {
    return toast(e.message);
  }
  if (period !== state.period || seller !== xy.seller || state.view !== 'xianyu') return;
  if (xy.day && xy.day.slice(0, 7) !== period) xy.day = '';
  xy.data = d;
  const t = withPromo(addUp(d.orders), Object.values(d.promo || {}).reduce((s, v) => s + v, 0));
  setHead(`${monthText(period)}${seller ? ` · ${seller}` : ''}，${t.orders} 单${t.refunds ? `（全额退款 ${t.refunds} 单）` : ''}，利润率 ${marginText(t)}`);
  $('#xy-profit').textContent = signed(t.profit);
  $('#xy-profit').closest('.sum-cell').classList.toggle('neg', t.profit < 0);
  $('#xy-revenue').textContent = money(t.revenue);
  const p = d.pending;
  $('#xy-pending').textContent = money(p.amount);
  $('#xy-pending-sub').textContent = p.orders ? `${p.orders} 单${p.waiting ? ` · 待发货 ${p.waiting}` : ''}` : '全部已签收';
  $('#xy-cost-label').textContent = t.fee ? '成本 + 手续费' : '成本';
  $('#xy-cost').textContent = money(t.cost + t.fee);
  $('#xy-promo').textContent = money(t.promo);
  // 每单擦亮按所有成交摊，全额退款的单也算
  const allOrders = t.orders + t.refunds;
  $('#xy-promo-sub').textContent = t.promo && allOrders ? `每单 ${money(Math.round(t.promo / allOrders))}` : t.promo ? '' : '还没记';
  $('#xy-orders').textContent = String(t.orders);
  $('#xy-orders-sub').textContent = `${t.quantity} 件${t.refunds ? ` · 退 ${t.refunds} 单` : ''}`;
  $('#xy-margin').textContent = marginText(t);
  $('#xy-aov').textContent = t.orders ? `客单价 ${money(Math.round(t.revenue / t.orders))}` : '';

  const sel = $('#xy-seller');
  sel.hidden = d.sellers.length <= 1 && !seller;
  sel.innerHTML = `<option value="">全部店铺</option>${d.sellers.map((s) => `<option${s === seller ? ' selected' : ''}>${esc(s)}</option>`).join('')}`;
  $('#xy-sync').textContent = syncText(d);
  $('#xy-sync').classList.toggle('neg-text', Boolean(d.sync && !d.sync.ok));
  $('#xy-sync-btn').hidden = !d.configured;
  $('#xy-sync-btn').disabled = d.running;

  renderLegends([...new Set(valid(d.orders).map((o) => o.tag))]);
  renderXyCharts();
  renderXyTags();
  renderXyRank();
  renderXyOrders();
  afterMonthRender(...$$('.xy-view > .card, .xy-view .xy-top > .card, .xy-view .xy-grid'));
}

function renderXyCharts() {
  if (!xy.data) return;
  renderXyDaily();
  renderXyHours();
  renderXyWeekdays();
}
// 窗口宽度变了重画（图按像素宽度画）
let xyResize = 0;
new ResizeObserver(() => {
  cancelAnimationFrame(xyResize);
  xyResize = requestAnimationFrame(() => state.view === 'xianyu' && renderXyCharts());
}).observe($('#xy-daily'));

$('#xy-seller').addEventListener('change', (e) => {
  xy.seller = e.target.value;
  xy.day = '';
  loadXianyu();
});

// 手动同步：服务器后台跑，这边每 3 秒看一次，跑完刷新页面
$('#xy-sync-btn').addEventListener('click', async () => {
  const b = $('#xy-sync-btn');
  b.disabled = true;
  try {
    await api('/xianyu/sync', { method: 'POST' });
  } catch (e) {
    b.disabled = false;
    return toast(e.message);
  }
  toast('已开始同步，第一次订单多的话要几分钟');
  $('#xy-sync').textContent = '正在同步…';
  for (let i = 0; i < 400; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    let o;
    try {
      o = await api('/xianyu/overview');
    } catch {
      break;
    }
    if (!o.running) {
      toast(o.sync?.ok ? '同步完成' : `同步失败：${o.sync?.error || ''}`);
      break;
    }
  }
  if (state.view === 'xianyu') loadXianyu();
  else b.disabled = false;
});

// ---------- 每天出单 / 每天利润 ----------
function renderXyDaily() {
  const p = state.period;
  const n = lastDay(p);
  const days = Array.from({ length: n }, (_, i) => `${p}-${String(i + 1).padStart(2, '0')}`);
  const byDay = new Map(days.map((d) => [d, []]));
  for (const o of xy.data.orders) byDay.get(o.date)?.push(o);
  const every = $('#xy-daily').clientWidth < 520 ? 5 : 1;
  const tick = (i) => (i === 0 || (i + 1) % every === 0 ? String(i + 1) : '');
  const sel = xy.day ? days.indexOf(xy.day) : -1;
  const pick = (i) => {
    xy.day = xy.day === days[i] ? '' : days[i];
    renderXyDaily();
    renderXyOrders();
  };
  const stats = days.map((d) => ({ d, rows: byDay.get(d), t: withPromo(addUp(byDay.get(d)), promoOn(d)), counts: countByTag(valid(byDay.get(d))) }));
  const head = (s) => `${dayText(s.d)} ${weekday(s.d)}`;
  drawBars(
    $('#xy-daily'),
    stats.map((s, i) => ({
      tick: tick(i),
      segs: tagSegs(s.counts),
      tip: s.d > state.today ? '' : tipHtml(head(s), [...tagLines(s.counts), ['', '合计', `${s.t.orders} 单`], ...(s.t.refunds ? [['', '全额退款', `${s.t.refunds} 单`]] : [])]),
    })),
    { sel, onPick: pick },
  );
  drawBars(
    $('#xy-daily-profit'),
    stats.map((s, i) => ({
      tick: tick(i),
      segs: [{ cls: s.t.profit < 0 ? 'loss' : 'inc', v: s.t.profit }],
      tip: s.d > state.today ? '' : tipHtml(head(s), [
        ['', '销售额', money(s.t.revenue)],
        ['', '成本', money(s.t.cost + s.t.fee)],
        ...(s.t.promo ? [['', '超级擦亮', money(s.t.promo)], ...(s.t.orders + s.t.refunds ? [['', '每单擦亮', money(Math.round(s.t.promo / (s.t.orders + s.t.refunds)))]] : [])] : []),
        ['', '利润', signed(s.t.profit)],
      ]),
    })),
    { sel, onPick: pick, yFmt: (v) => `${v < 0 ? '-' : ''}${whole(v)}` },
  );
}

// ---------- 出单时段 ----------
function renderXyHours() {
  const mode = xy.hourMode;
  const rows = valid(xy.data.orders).filter((o) => mode === 'all' || (mode === 'weekend') === (o.weekday === 0 || o.weekday === 6));
  const hours = Array.from({ length: 24 }, (_, h) => countByTag(rows.filter((o) => o.hour === h)));
  const total = (c) => Object.values(c).reduce((s, v) => s + v, 0);
  drawBars(
    $('#xy-hours'),
    hours.map((c, h) => ({
      tick: h % 3 === 0 ? String(h) : '',
      segs: tagSegs(c),
      tip: tipHtml(`${h}:00 – ${h}:59`, [...tagLines(c), ['', '合计', `${total(c)} 单`], ['', '占比', pct(total(c), rows.length)]]),
    })),
  );
  // 文字说明：最忙的小时、营业时段里最冷清的小时、各分类的高峰
  if (!rows.length) return ($('#xy-hour-note').textContent = '这段时间没有订单。');
  const tot = hours.map(total);
  const peak = tot.indexOf(Math.max(...tot));
  const first = tot.findIndex((v) => v > 0);
  const last = 23 - [...tot].reverse().findIndex((v) => v > 0);
  const span = tot.slice(first, last + 1);
  const low = first + span.indexOf(Math.min(...span));
  const tagPeaks = XY_TAGS.filter((t) => rows.some((o) => o.tag === t)).map((t) => {
    const c = hours.map((x) => x[t] || 0);
    return `${t} ${c.indexOf(Math.max(...c))} 点`;
  });
  $('#xy-hour-note').innerHTML =
    `最多 <b>${peak} 点</b>（${tot[peak]} 单，${pct(tot[peak], rows.length)}）` +
    ` · 最少 <b>${low} 点</b>（${tot[low]} 单，${first}–${last} 点之间）` +
    (tagPeaks.length > 1 ? `<br>高峰：${tagPeaks.join('，')}` : '');
}
$('#xy-hour-mode').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (!b) return;
  xy.hourMode = b.dataset.mode;
  $$('#xy-hour-mode button').forEach((x) => x.classList.toggle('on', x === b));
  renderXyHours();
});

// ---------- 星期分布（周一到周日）----------
function renderXyWeekdays() {
  const rows = valid(xy.data.orders);
  const order = [1, 2, 3, 4, 5, 6, 0];
  // 本月到今天为止每个星期几出现了几天，用来算日均
  const p = state.period;
  const seen = Array(7).fill(0);
  for (let i = 1; i <= lastDay(p); i++) {
    const d = `${p}-${String(i).padStart(2, '0')}`;
    if (d > state.today) break;
    seen[new Date(`${d}T00:00:00`).getDay()]++;
  }
  const stats = order.map((w) => {
    const c = countByTag(rows.filter((o) => o.weekday === w));
    const n = Object.values(c).reduce((s, v) => s + v, 0);
    return { w, c, n, avg: seen[w] ? n / seen[w] : 0 };
  });
  drawBars(
    $('#xy-weekdays'),
    stats.map((s) => ({
      tick: '一二三四五六日'[order.indexOf(s.w)],
      segs: tagSegs(s.c),
      tip: tipHtml(`星期${'日一二三四五六'[s.w]}`, [...tagLines(s.c), ['', '合计', `${s.n} 单`], ['', '平均每天', `${s.avg.toFixed(1)} 单`]]),
    })),
  );
  const has = stats.filter((s) => seen[s.w]);
  if (!rows.length || !has.length) return ($('#xy-week-note').textContent = '');
  const best = has.reduce((a, b) => (b.avg > a.avg ? b : a));
  const worst = has.reduce((a, b) => (b.avg < a.avg ? b : a));
  $('#xy-week-note').innerHTML = `日均最多 <b>星期${'日一二三四五六'[best.w]}</b>（${best.avg.toFixed(1)} 单）· 最少 <b>星期${'日一二三四五六'[worst.w]}</b>（${worst.avg.toFixed(1)} 单）`;
}

// ---------- 早餐 / 正餐对比 ----------
function renderXyTags() {
  const all = addUp(xy.data.orders);
  const list = XY_TAGS.map((tag) => ({ tag, ...addUp(xy.data.orders.filter((o) => o.tag === tag)) })).filter((t) => t.orders || t.refunds);
  $('#xy-tag-compare').innerHTML = list.length
    ? list
        .map(
          (t) => `<div class="xy-tag">
      <div class="xy-tag-head"><i class="sq ${tagCls(t.tag)}"></i><b>${t.tag}</b><span class="muted">${pct(t.orders, all.orders)} 的订单</span></div>
      <div class="xy-tag-share"><i class="${tagCls(t.tag)}" style="width:${all.orders ? (t.orders / all.orders) * 100 : 0}%"></i></div>
      <dl>
        <div><dt>订单</dt><dd class="n">${t.orders}</dd></div>
        <div><dt>销售额</dt><dd class="n">${money(t.revenue)}</dd></div>
        <div><dt>利润</dt><dd class="n ${t.profit < 0 ? 'neg-text' : ''}">${signed(t.profit)}</dd></div>
        <div><dt>利润率</dt><dd class="n">${marginText(t)}</dd></div>
        <div><dt>客单价</dt><dd class="n">${t.orders ? money(Math.round(t.revenue / t.orders)) : '—'}</dd></div>
        <div><dt>单均利润</dt><dd class="n">${t.orders ? signed(Math.round(t.profit / t.orders)) : '—'}</dd></div>
      </dl>
    </div>`,
        )
        .join('')
    : `<p class="empty">${monthText(state.period)}没有订单。</p>`;
}

// ---------- 商品编号排行 ----------
function renderXyRank() {
  const groups = new Map();
  for (const o of xy.data.orders) {
    const key = o.code || `（无编号）${o.name}`;
    if (!groups.has(key)) groups.set(key, { code: o.code, name: o.spec || o.name, tag: o.tag, manual: o.tag_manual, rows: [] });
    groups.get(key).rows.push(o);
  }
  const list = [...groups.values()].map((g) => ({ ...g, ...addUp(g.rows) }));
  const all = list.reduce((s, g) => s + g.orders, 0);
  const by = {
    orders: (a, b) => b.orders - a.orders || b.profit - a.profit,
    profit: (a, b) => b.profit - a.profit,
    margin: (a, b) => (b.revenue > 0 ? b.profit / b.revenue : -1e9) - (a.revenue > 0 ? a.profit / a.revenue : -1e9),
  }[xy.rankSort];
  list.sort(by);
  const top = Math.max(1, ...list.map((g) => g.orders));
  const opts = (g) =>
    `<option value=""${g.manual ? '' : ' selected'}>自动（${esc(g.manual ? '按标题' : g.tag)}）</option>` +
    xy.data.tags.map((t) => `<option${g.manual && g.tag === t ? ' selected' : ''}>${t}</option>`).join('');
  $('#xy-rank').innerHTML = list.length
    ? `<thead><tr><th>#</th><th>编号 / 商品</th><th>分类</th><th class="r">单数</th><th class="r">件数</th><th class="r">销售额</th><th class="r">利润</th><th class="r">利润率</th></tr></thead><tbody>${list
        .map(
          (g, i) => `<tr>
        <td class="muted n">${i + 1}</td>
        <td class="xy-prod"><b class="n">${esc(g.code || '无编号')}</b><small>${esc(g.name)}</small>
          <span class="xy-share"><i class="${tagCls(g.tag)}" style="width:${(g.orders / top) * 100}%"></i></span></td>
        <td>${g.code ? `<select class="xy-select small" data-code="${esc(g.code)}" aria-label="${esc(g.code)} 的分类">${opts(g)}</select>` : `<span class="muted">${esc(g.tag)}</span>`}</td>
        <td class="r n"><b>${g.orders}</b><small>${pct(g.orders, all)}</small></td>
        <td class="r n">${g.quantity}</td>
        <td class="r n">${money(g.revenue)}</td>
        <td class="r n ${g.profit < 0 ? 'neg-text' : ''}">${signed(g.profit)}</td>
        <td class="r n">${marginText(g)}</td>
      </tr>`,
        )
        .join('')}</tbody>`
    : `<tbody><tr><td class="empty">${monthText(state.period)}没有订单。</td></tr></tbody>`;
}
$('#xy-rank-sort').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-sort]');
  if (!b) return;
  xy.rankSort = b.dataset.sort;
  $$('#xy-rank-sort button').forEach((x) => x.classList.toggle('on', x === b));
  renderXyRank();
});
// 改分类：存到服务器，重新拉一次（「自动」要服务器按标题重新判断）
$('#xy-rank').addEventListener('change', async (e) => {
  const s = e.target.closest('select[data-code]');
  if (!s) return;
  try {
    await api('/xianyu/tags', { method: 'PUT', body: { code: s.dataset.code, tag: s.value } });
    toast(s.value ? `#${s.dataset.code} 已归为${s.value}` : `#${s.dataset.code} 改回自动判断`);
  } catch (err) {
    toast(err.message);
  }
  loadXianyu();
});

// ---------- 订单明细 ----------
const XY_FILTERS = [
  ['all', '全部', () => true],
  ['loss', '亏损', (o) => o.profit < 0],
  ['missing', '缺成本', (o) => o.cost_missing],
  ['refund', '全额退款', (o) => o.full_refund],
  ['waiting', '待发货', (o) => o.waiting],
];
function renderXyOrders() {
  const base = xy.data.orders.filter((o) => !xy.day || o.date === xy.day);
  $('#xy-day-chip').hidden = !xy.day;
  $('#xy-day-chip-text').textContent = xy.day ? `只看 ${dayText(xy.day)}` : '';
  renderPromoBar();
  if (!XY_FILTERS.some(([k, , f]) => k === xy.filter && (k === 'all' || base.some(f)))) xy.filter = 'all';
  $('#xy-filter').innerHTML = XY_FILTERS.map(([k, name, f]) => [k, name, base.filter(f).length])
    .filter(([k, , n]) => k === 'all' || n)
    .map(([k, name, n]) => `<button data-filter="${k}" class="${k === xy.filter ? 'on' : ''}">${name} ${n}</button>`)
    .join('');
  const f = XY_FILTERS.find(([k]) => k === xy.filter)[2];
  const rows = base.filter(f);
  if (xy.filter === 'loss') rows.sort((a, b) => a.profit - b.profit);
  const LIMIT = 200;
  let html = rows.slice(0, LIMIT).map((o) => xyRow(o.spec || o.name, orderSub(o), o.profit, o.order_no)).join('');
  if (rows.length > LIMIT) html += `<p class="hint">只显示最近 ${LIMIT} 单，共 ${rows.length} 单；点上面的柱子按天看。</p>`;
  if (xy.filter === 'missing') html = `<p class="hint">这些单没查到卡密成本（可能是手动发货），利润里成本按 0 算，偏高。点一下订单，按订单号核对后填上实际成本。</p>${html}`;
  if (xy.filter === 'refund') html = `<p class="hint">全额退款的单成本按 0 算（卡一般没被用掉）。如果买家其实已经用了卡，这里会少算亏损，可以抽查一下。</p>${html}`;
  $('#xy-orders-list').innerHTML = html || `<p class="empty">${xy.day ? '这天没有订单。' : `${monthText(state.period)}没有订单。`}</p>`;
}
// 选了哪天就记哪天；没选时记今天（看的是本月才行）
const promoDay = () => xy.day || (state.today.slice(0, 7) === state.period ? state.today : '');
function renderPromoBar() {
  const d = promoDay();
  const bar = $('#xy-promo-bar');
  if (!d) {
    bar.innerHTML = '<span>点上面的柱子选一天，记那天的超级擦亮花费</span>';
    return;
  }
  const amt = promoOn(d);
  const dayRows = xy.data.orders.filter((o) => o.date === d);
  const n = dayRows.length; // 含全额退款
  const refunds = dayRows.filter((o) => o.full_refund).length;
  const label = d === state.today ? '今天' : dayText(d);
  const text = amt
    ? `${label}超级擦亮 <b class="n">${money(amt)}</b>${n ? `，${n} 单${refunds ? `（含全额退款 ${refunds} 单）` : ''}，每单 <b class="n">${money(Math.round(amt / n))}</b>` : '，还没出单'}`
    : `${label}还没记超级擦亮花费`;
  bar.innerHTML = `<span>${text}</span><button class="link-text" id="xy-promo-edit">${amt ? '修改' : '记一笔'}</button>`;
}
$('#xy-promo-bar').addEventListener('click', async (e) => {
  if (!e.target.closest('#xy-promo-edit')) return;
  const d = promoDay();
  const cur = promoOn(d);
  const v = await ask({
    title: `${dayText(d)}超级擦亮花费`,
    text: '会从当天利润里扣掉，并按当天单数算每单花费。填 0 表示清除。',
    label: '金额（元）',
    value: cur ? (cur / 100).toFixed(2).replace(/\.00$/, '') : '',
    okText: '保存',
    maxLength: 10,
  });
  if (v === null) return;
  try {
    await api('/xianyu/promo', { method: 'PUT', body: { date: d, amount: v } });
  } catch (err) {
    return toast(err.message);
  }
  toast(Number(v) ? '已保存擦亮花费' : '已清除擦亮花费');
  loadXianyu();
});

// 点订单：手动填成本（闲管家发货失败、自己手动发的单）
$('#xy-orders-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-order]');
  if (!b) return;
  const o = xy.data.orders.find((r) => r.order_no === b.dataset.order);
  if (!o) return;
  const cur = o.cost_missing ? '' : (o.cost / 100).toFixed(2).replace(/\.00$/, '');
  const v = await ask({
    title: '填写这单的成本',
    text: `订单号 ${o.order_no}\n${o.spec || o.name}，售 ${yuan(o.revenue)}。\n手动发货的单填实际花的钱，以后同步不会覆盖；清空再保存表示恢复成「缺成本」。`,
    label: '成本（元）',
    value: cur,
    okText: '保存',
    maxLength: 10,
    allowEmpty: true,
  });
  if (v === null) return;
  try {
    await api('/xianyu/cost', { method: 'PUT', body: { order_no: o.order_no, cost: v } });
  } catch (err) {
    return toast(err.message);
  }
  toast(v === '' ? '已清除手填成本' : '已保存成本');
  loadXianyu();
});

$('#xy-filter').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-filter]');
  if (!b) return;
  xy.filter = b.dataset.filter;
  renderXyOrders();
});
$('#xy-day-chip button').addEventListener('click', () => {
  xy.day = '';
  renderXyDaily();
  renderXyOrders();
});

// ---- 流水明细 ----
let entriesReq = 0;
async function loadEntries() {
  const id = ++entriesReq;
  const params = new URLSearchParams({ type: state.entryType, keyword: state.keyword });
  if (state.dayFilter) {
    params.set('from', state.dayFilter);
    params.set('to', state.dayFilter);
  } else {
    params.set('period', state.period);
  }
  const rows = await api(`/entries?${params}`).catch((e) => toast(e.message));
  if (!rows || id !== entriesReq) return;

  $('#day-filter').hidden = !state.dayFilter;
  $('#day-filter-text').textContent = state.dayFilter ? `只看 ${dayText(state.dayFilter)}` : '';
  $('#kw-filter').hidden = !state.keyword;
  $('#kw-filter-text').textContent = state.keyword ? `搜索：${state.keyword}` : '';
  if ($('#entry-search').value.trim() !== state.keyword) $('#entry-search').value = state.keyword;
  setHead(state.dayFilter ? `${dayText(state.dayFilter)} ${weekday(state.dayFilter)}` : monthText(state.period));

  const inc = sum(rows, 'income');
  const exp = sum(rows, 'expense');
  $('#entry-totals').innerHTML = rows.length
    ? `共 <b>${rows.length}</b> 笔，收入 <b class="n inc">${yuan(inc)}</b>，支出 <b class="n">${yuan(exp)}</b>`
    : '';
  // 右侧按分类汇总当前列表里的流水（跟着筛选条件变）
  for (const [type, sel] of [['expense', '#entries-cat-exp'], ['income', '#entries-cat-inc']]) {
    const by = new Map();
    for (const r of rows) if (r.type === type) by.set(r.category, (by.get(r.category) || 0) + r.amount);
    const list = [...by].sort((a, b) => b[1] - a[1]);
    const max = list[0]?.[1] || 1;
    $(sel).innerHTML = list.length
      ? list.map(([name, v]) => `<li><span>${esc(name)}</span><span class="bar"><i style="width:${(v / max) * 100}%"></i></span><span class="val n">${whole(v)}</span></li>`).join('')
      : `<li class="muted">没有${type === 'income' ? '收入' : '支出'}</li>`;
  }

  if (!rows.length) {
    $('#entry-list').innerHTML = `<p class="empty">${state.keyword || state.entryType || state.dayFilter ? '没有符合条件的流水。' : `${monthText(state.period)}还没有流水，点「记一笔」开始。`}</p>`;
    return;
  }
  const byDate = new Map();
  for (const r of rows) {
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  $('#entry-list').innerHTML = [...byDate]
    .map(([date, list]) => {
      const net = sum(list, 'income') - sum(list, 'expense');
      return `<div class="date-head"><span>${dayText(date)} ${weekday(date)}</span><span class="n">${net >= 0 ? '+' : '-'}${yuan(net)}</span></div>
        ${list.map((r) => rowHtml(r)).join('')}`;
    })
    .join('');
  afterMonthRender($('#entry-list'));
}

function bindSeg(sel, onPick) {
  $$(`${sel} button`).forEach((b) =>
    b.addEventListener('click', () => {
      $$(`${sel} button`).forEach((x) => x.classList.toggle('on', x === b));
      onPick(b.dataset);
    })
  );
}
bindSeg('#entry-type', ({ type }) => {
  state.entryType = type;
  loadEntries();
});
$('#day-filter button').addEventListener('click', () => {
  state.dayFilter = '';
  loadEntries();
});
$('#kw-filter button').addEventListener('click', () => {
  state.keyword = '';
  $('#global-search').value = '';
  $('#entry-search').value = '';
  loadEntries();
});
let searchTimer;
$('#entry-search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.keyword = e.target.value.trim();
    loadEntries();
  }, 250);
});

// ---- 分类 ----
async function loadCategories() {
  state.categories = await api('/categories');
}

async function loadCategoriesView() {
  try {
    [state.summary] = await Promise.all([api(`/summary?period=${state.period}`), loadCategories()]);
  } catch (e) {
    return toast(e.message);
  }
  setHead(monthText(state.period));
  renderCatBars();
  afterMonthRender($('#cat-bars-exp'), $('#cat-bars-inc'));
  for (const type of ['income', 'expense']) {
    const list = state.categories.filter((c) => c.type === type);
    $(`#cats-${type}`).innerHTML = list.length
      ? list
          .map((c) => `<li class="${c.archived ? 'archived' : ''}" data-id="${c.id}">
            <span class="row-ic ${type === 'income' ? 'inc' : ''}">${icon(type === 'income' ? 'up' : 'down')}</span>
            <span class="name">${esc(c.name)}</span>
            <button data-act="rename">改名</button>
            <button data-act="archive">${c.archived ? '启用' : '停用'}</button>
            <button data-act="delete">删除</button>
          </li>`)
          .join('')
      : '<li class="muted">还没有分类</li>';
  }
}

function renderCatBars() {
  renderCatBarsFor('expense', '#cat-bars-exp');
  renderCatBarsFor('income', '#cat-bars-inc');
  // 近 12 个月：点一个月就切过去
  const trend = state.summary.trend;
  const max = Math.max(1, ...trend.flatMap((t) => [t.income, t.expense]));
  $('#cat-months').innerHTML = trend
    .map((t) => `<button class="${t.month === state.period ? 'cur' : ''}" data-month="${t.month}" title="${monthText(t.month)}：收入 ${whole(t.income)}，支出 ${whole(t.expense)}">
      <span class="mb"><i class="inc" style="height:${(t.income / max) * 100}%"></i><i class="exp" style="height:${(t.expense / max) * 100}%"></i></span>
      <span class="ml">${Number(t.month.slice(5))}月</span>
    </button>`)
    .join('');
}
$('#cat-months').addEventListener('click', (e) => {
  const b = e.target.closest('[data-month]');
  if (b) setPeriod(b.dataset.month);
});
function renderCatBarsFor(type, sel) {
  const rows = state.summary.categories.filter((c) => c.type === type);
  const total = rows.reduce((a, r) => a + r.amount, 0);
  $(sel).innerHTML = rows.length
    ? rows
        .map((r) => {
          const pct = (r.amount / total) * 100;
          return `<li><span>${esc(r.name)} <span class="muted">${r.count} 笔</span></span>
            <span class="val n">${yuan(r.amount)}<small>${pct.toFixed(pct < 10 ? 1 : 0)}%</small></span>
            <span class="bar"><i style="width:${pct}%"></i></span></li>`;
        })
        .join('')
    : `<li class="empty">本月没有${type === 'income' ? '收入' : '支出'}。</li>`;
}

async function catAction(fn) {
  try {
    await fn();
    await loadCategoriesView();
  } catch (err) {
    toast(err.message);
  }
}
$$('[data-add-cat]').forEach((b) =>
  b.addEventListener('click', async () => {
    const kind = b.dataset.addCat === 'income' ? '收入' : '支出';
    const name = await ask({ title: `添加${kind}分类`, label: '分类名', value: '', okText: '添加' });
    if (name) catAction(() => api('/categories', { method: 'POST', body: { type: b.dataset.addCat, name } }));
  })
);
$('#view-categories').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const c = state.categories.find((x) => x.id === Number(b.closest('li').dataset.id));
  if (!c) return;
  if (b.dataset.act === 'rename') {
    const name = await ask({ title: '修改分类名', text: `现在叫「${c.name}」，改名后以前的流水也会跟着显示新名字。`, label: '新名字', value: c.name, okText: '保存' });
    if (name && name !== c.name) catAction(() => api(`/categories/${c.id}`, { method: 'PATCH', body: { name } }));
  } else if (b.dataset.act === 'archive') {
    catAction(() => api(`/categories/${c.id}`, { method: 'PATCH', body: { archived: !c.archived } }));
  } else if (b.dataset.act === 'delete' && (await ask({ title: '删除这个分类？', text: `「${c.name}」。已经有流水的分类不能删除，只能停用。`, okText: '删除', danger: true }))) {
    catAction(() => api(`/categories/${c.id}`, { method: 'DELETE' }));
  }
});

// ---- 设置 ----
function renderSettings() {
  const s = state.settings;
  for (const [id, key] of [['#s-name', 'name'], ['#s-title', 'title'], ['#s-motto', 'motto']]) {
    if (document.activeElement !== $(id)) $(id).value = s[key] || '';
  }
  $('#swatches').innerHTML = THEMES.map(
    ([hex, label]) => `<button style="background:${hex}" class="${hex === s.accent ? 'on' : ''}" data-accent="${hex}" title="${label}" aria-label="${label}" aria-pressed="${hex === s.accent}"></button>`
  ).join('');
  $('#s-hide').setAttribute('aria-checked', String(Boolean(s.hideAmt)));

  const year = state.today.slice(0, 4);
  const month = state.today.slice(0, 7);
  $('#export-period').href = `${BASE}/api/export.csv?period=${month}`;
  $('#export-period').textContent = `导出${monthText(month)}`;
  $('#export-year').href = `${BASE}/api/export.csv?period=${year}`;
  $('#export-year').textContent = `导出${year}年`;
  $('#export-all').href = `${BASE}/api/export.csv?from=2000-01-01&to=2099-12-31`;
}
for (const [id, key] of [['#s-name', 'name'], ['#s-title', 'title'], ['#s-motto', 'motto']]) {
  $(id).addEventListener('change', (e) => saveSettings({ [key]: e.target.value }));
}
$('#swatches').addEventListener('click', (e) => {
  const b = e.target.closest('[data-accent]');
  if (b) saveSettings({ accent: b.dataset.accent });
});
$('#s-hide').addEventListener('click', () => saveSettings({ hideAmt: !state.settings.hideAmt }));

// 头像：在浏览器里裁成居中的正方形、缩到 256，再上传，几十 KB 就够
async function squareAvatar(file) {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height);
  const size = Math.min(256, side);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  canvas.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
  // PNG 可能有透明背景，保持 PNG；其他转成 JPG
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  return new Promise((ok) => canvas.toBlob(ok, type, 0.9));
}
$('#avatar-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let blob;
  try {
    blob = await squareAvatar(file);
  } catch {
    return toast('这张图片读不出来，换一张 PNG 或 JPG 试试');
  }
  const res = await fetch(`${BASE}/api/avatar`, { method: 'PUT', headers: { 'Content-Type': blob.type }, body: blob, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return toast(data.error || '上传失败');
  state.settings = data;
  applySettings();
  toast('头像已更新');
});
$('#avatar-remove').addEventListener('click', async () => {
  if (!(await ask({ title: '移除头像？', text: '移除后显示名字的首字母，随时可以重新上传。', okText: '移除' }))) return;
  try {
    state.settings = await api('/avatar', { method: 'DELETE' });
  } catch (err) {
    return toast(err.message);
  }
  applySettings();
  toast('已移除头像');
});

// ---- 记一笔 ----
const form = { type: 'expense', categoryId: 0, editing: null };
const lastCat = { income: 0, expense: 0 };

function renderFormCats() {
  const list = state.categories.filter((c) => c.type === form.type && (!c.archived || c.id === form.categoryId));
  if (!list.some((c) => c.id === form.categoryId)) form.categoryId = lastCat[form.type] || list[0]?.id || 0;
  if (!list.some((c) => c.id === form.categoryId)) form.categoryId = list[0]?.id || 0;
  $('#f-cats').innerHTML = list.length
    ? list.map((c) => `<button type="button" data-id="${c.id}" class="${c.id === form.categoryId ? 'on' : ''}" aria-pressed="${c.id === form.categoryId}">${esc(c.name)}</button>`).join('')
    : '<span class="muted">还没有分类，先去「分类」添加一个。</span>';
}

function setFormType(t) {
  form.type = t;
  $$('#form-type button').forEach((b) => b.classList.toggle('on', b.dataset.type === t));
  $('#f-note').placeholder = t === 'income' ? '如：品牌官网项目尾款' : '如：阿里云续费';
  renderFormCats();
}

function updateUpper() {
  const s = $('#f-amount').value.trim().replace(/[,，\s]/g, '');
  const el = $('#f-upper');
  el.classList.remove('bad');
  if (!s) el.textContent = '';
  else if (!/^\d+(\.\d{1,2})?$/.test(s) || Number(s) > 1e10) {
    el.textContent = '金额只能是数字，最多两位小数';
    el.classList.add('bad');
  } else {
    const [y, f = ''] = s.split('.');
    el.textContent = `大写：${rmbUpper(Number(y) * 100 + Number(f.padEnd(2, '0')))}`;
  }
}
$('#f-amount').addEventListener('input', updateUpper);

function openSheet(entry, { date } = {}) {
  form.editing = entry || null;
  form.categoryId = entry?.category_id || 0;
  setFormType(entry?.type || form.type);
  $('#sheet-title').textContent = entry ? '修改这笔' : '记一笔';
  $('#f-amount').value = entry ? (entry.amount / 100).toFixed(2).replace(/\.00$/, '') : '';
  $('#f-date').value = entry?.date || date || state.today;
  $('#f-note').value = entry?.note || '';
  $('#form-err').textContent = '';
  $('#f-delete').hidden = !entry;
  updateUpper();
  $('#sheet').hidden = false;
  setTimeout(() => $('#f-amount').focus(), 50);
}
const closeSheet = () => ($('#sheet').hidden = true);

$$('[data-add]').forEach((b) => b.addEventListener('click', () => openSheet(null, { date: state.view === 'ledger' ? state.selDay : state.today })));
$$('[data-close]').forEach((el) => el.addEventListener('click', closeSheet));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet();
});
$$('#form-type button').forEach((b) => b.addEventListener('click', () => setFormType(b.dataset.type)));
$('#f-cats').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  form.categoryId = Number(b.dataset.id);
  $$('#f-cats button').forEach((x) => {
    x.classList.toggle('on', x === b);
    x.setAttribute('aria-pressed', String(x === b));
  });
});

$('#entry-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    type: form.type,
    amount: $('#f-amount').value,
    category_id: form.categoryId,
    date: $('#f-date').value,
    note: $('#f-note').value,
  };
  let saved;
  try {
    saved = form.editing
      ? await api(`/entries/${form.editing.id}`, { method: 'PUT', body })
      : await api('/entries', { method: 'POST', body });
  } catch (err) {
    $('#form-err').textContent = err.message;
    return;
  }
  lastCat[form.type] = form.categoryId;
  toast(form.editing ? '已保存修改' : `已记一笔${form.type === 'income' ? '收入' : '支出'}`);
  // 记完把日历定位到这笔的日期
  if (saved.date.startsWith(state.period)) state.selDay = saved.date;
  closeSheet();
  refresh();
});

$('#f-delete').addEventListener('click', async () => {
  if (!form.editing) return;
  if (!(await ask({ title: '删除这笔流水？', text: '删除后不能恢复。', okText: '删除', danger: true }))) return;
  try {
    await api(`/entries/${form.editing.id}`, { method: 'DELETE' });
  } catch (err) {
    $('#form-err').textContent = err.message;
    return;
  }
  toast('已删除');
  closeSheet();
  refresh();
});

// ---- 血压记录 ----
let bpRows = [];
let bpRequest = 0;
const bpPeriods = { morning: '早上', afternoon: '下午' };
const bpValue = (r) => r ? `${r.systolic} / ${r.diastolic}` : '未记录';

// 两个选择器共用一个中文日历浮层，沿用工作台的主题色。
let bpPicker = null;
function shiftBpPickerMonth(month, delta) {
  const date = new Date(0);
  date.setUTCFullYear(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + delta, 1);
  return date.toISOString().slice(0, 7);
}
function syncBpPickerLabels() {
  $('#bp-date-text').textContent = $('#bp-date').value.replaceAll('-', ' / ');
  $('#bp-month-text').textContent = monthText($('#bp-month').value);
}
function closeBpPicker(restoreFocus = false) {
  if (!bpPicker) return;
  const trigger = bpPicker.trigger;
  bpPicker = null;
  $('#bp-picker').hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger.focus();
}
function positionBpPicker() {
  if (!bpPicker) return;
  const panel = $('#bp-picker');
  const rect = bpPicker.trigger.getBoundingClientRect();
  panel.style.left = `${Math.max(12, Math.min(rect.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 12))}px`;
  const below = rect.bottom + 8;
  panel.style.top = `${Math.max(12, below + panel.offsetHeight <= window.innerHeight - 12 ? below : rect.top - panel.offsetHeight - 8)}px`;
}
function renderBpPicker(focusValue) {
  const p = bpPicker;
  if (!p) return;
  const panel = $('#bp-picker');
  const year = p.month.slice(0, 4);
  const selected = $(`#bp-${p.kind}`).value;
  const maxMonth = state.today.slice(0, 7);
  const isMonth = p.mode === 'month';
  const previous = isMonth ? `${String(Number(year) - 1).padStart(4, '0')}-01` : shiftBpPickerMonth(p.month, -1);
  const next = isMonth ? `${String(Number(year) + 1).padStart(4, '0')}-01` : shiftBpPickerMonth(p.month, 1);
  let grid;
  if (isMonth) {
    grid = `<div class="picker-months">${Array.from({ length: 12 }, (_, i) => {
      const month = `${year}-${String(i + 1).padStart(2, '0')}`;
      return `<button type="button" class="picker-cell ${selected.startsWith(month) ? 'selected' : ''} ${month === maxMonth ? 'today' : ''}" data-pick-month="${month}" aria-label="${monthText(month)}" aria-pressed="${selected.startsWith(month)}" ${month > maxMonth ? 'disabled' : ''}>${i + 1}月</button>`;
    }).join('')}</div>`;
  } else {
    const first = new Date(`${p.month}-01T00:00:00Z`);
    const offset = (first.getUTCDay() + 6) % 7;
    const cells = Math.ceil((offset + lastDay(p.month)) / 7) * 7;
    grid = `<div class="picker-week" aria-hidden="true">${[...'一二三四五六日'].map((d) => `<span>${d}</span>`).join('')}</div><div class="picker-days">${Array.from({ length: cells }, (_, i) => {
      const date = new Date(first.getTime() + (i - offset) * 864e5).toISOString().slice(0, 10);
      return `<button type="button" class="picker-cell ${date.startsWith(p.month) ? '' : 'other'} ${date === state.today ? 'today' : ''} ${date === selected ? 'selected' : ''}" data-pick-date="${date}" aria-label="${date.slice(0, 4)}年${Number(date.slice(5, 7))}月${Number(date.slice(8))}日" aria-pressed="${date === selected}" ${date === state.today ? 'aria-current="date"' : ''} ${date > state.today || date < '0001-01-01' ? 'disabled' : ''}>${Number(date.slice(8))}</button>`;
    }).join('')}</div>`;
  }
  panel.setAttribute('aria-label', p.kind === 'date' ? '选择记录日期' : '选择历史月份');
  panel.innerHTML = `<div class="picker-head"><button type="button" class="picker-arrow" data-picker-nav="${previous}" aria-label="${isMonth ? '上一年' : '上个月'}" ${previous < '0001-01' ? 'disabled' : ''}>${icon('left')}</button><button type="button" class="picker-title" data-picker-mode aria-label="${isMonth ? '当前年份' : '选择月份'}">${isMonth ? `${year}年` : monthText(p.month)}</button><button type="button" class="picker-arrow" data-picker-nav="${next}" aria-label="${isMonth ? '下一年' : '下个月'}" ${next > maxMonth ? 'disabled' : ''}>${icon('right')}</button></div>${grid}<div class="picker-foot"><span>${p.kind === 'date' ? '选择测量日期' : '按月查看记录'}</span><button type="button" data-picker-current>${p.kind === 'date' ? '今天' : '本月'}</button><button type="button" data-picker-close>关闭</button></div>`;
  positionBpPicker();
  if (focusValue) panel.querySelector(`[data-pick-date="${focusValue}"], [data-pick-month="${focusValue}"]`)?.focus();
}
function commitBpPicker(value) {
  const input = $(`#bp-${bpPicker.kind}`);
  input.value = value;
  closeBpPicker(true);
  input.dispatchEvent(new Event('change', { bubbles: true }));
}
$$('[data-bp-picker]').forEach((trigger) => trigger.addEventListener('click', () => {
  if (bpPicker?.trigger === trigger) return closeBpPicker(true);
  closeBpPicker();
  const kind = trigger.dataset.bpPicker;
  const value = $(`#bp-${kind}`).value;
  bpPicker = { trigger, kind, mode: kind, month: value.slice(0, 7) };
  trigger.setAttribute('aria-expanded', 'true');
  $('#bp-picker').hidden = false;
  renderBpPicker(value);
}));
$('#bp-picker').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.disabled || !bpPicker) return;
  if (b.hasAttribute('data-picker-close')) return closeBpPicker(true);
  if (b.hasAttribute('data-picker-current')) return commitBpPicker(bpPicker.kind === 'date' ? state.today : state.today.slice(0, 7));
  if (b.dataset.pickDate) return commitBpPicker(b.dataset.pickDate);
  if (b.dataset.pickMonth) {
    if (bpPicker.kind === 'month') return commitBpPicker(b.dataset.pickMonth);
    bpPicker.month = b.dataset.pickMonth;
    bpPicker.mode = 'date';
    return renderBpPicker(`${bpPicker.month}-01`);
  }
  if (b.dataset.pickerNav) bpPicker.month = b.dataset.pickerNav;
  else if (b.hasAttribute('data-picker-mode') && bpPicker.kind === 'date') bpPicker.mode = bpPicker.mode === 'date' ? 'month' : 'date';
  renderBpPicker();
  // 重绘后把焦点留在浮层中，方便继续用键盘翻页。
  if (b.hasAttribute('data-picker-mode')) $('[data-picker-mode]', $('#bp-picker')).focus();
  else if (b.hasAttribute('data-picker-nav')) {
    const arrows = $$('.picker-arrow', $('#bp-picker'));
    arrows[b.getAttribute('aria-label').startsWith('上') ? 0 : 1].focus();
  }
});
document.addEventListener('pointerdown', (e) => {
  if (bpPicker && !e.target.closest('#bp-picker, [data-bp-picker]')) closeBpPicker();
});
document.addEventListener('focusin', (e) => {
  if (bpPicker && !e.target.closest('#bp-picker, [data-bp-picker]')) closeBpPicker();
});
document.addEventListener('keydown', (e) => {
  if (!bpPicker) return;
  if (e.key === 'Escape') { e.preventDefault(); closeBpPicker(true); return; }
  const b = e.target.closest('[data-pick-date], [data-pick-month]');
  const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: bpPicker.mode === 'date' ? -7 : -3, ArrowDown: bpPicker.mode === 'date' ? 7 : 3 }[e.key];
  if (!b || !delta) return;
  e.preventDefault();
  if (b.dataset.pickDate) {
    const date = new Date(`${b.dataset.pickDate}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + delta);
    const value = date.toISOString().slice(0, 10);
    if (value > state.today || value < '0001-01-01') return;
    bpPicker.month = value.slice(0, 7);
    renderBpPicker(value);
  } else {
    const value = shiftBpPickerMonth(b.dataset.pickMonth, delta);
    if (value > state.today.slice(0, 7) || value < '0001-01') return;
    bpPicker.month = value;
    renderBpPicker(value);
  }
});
window.addEventListener('resize', positionBpPicker);
document.addEventListener('scroll', positionBpPicker, true);

async function loadHomeBloodPressure() {
  const el = $('#bp-home-today');
  try {
    const rows = await api(`/blood-pressure?month=${state.today.slice(0, 7)}`);
    el.innerHTML = Object.entries(bpPeriods).map(([period, label]) => {
      const r = rows.find((r) => r.date === state.today && r.period === period);
      return `<button data-bp-open="${period}"><small>${label}</small><b class="n">${bpValue(r)}</b></button>`;
    }).join('');
  } catch (err) { el.textContent = `加载失败：${err.message}`; }
}

function bpForm(period) {
  const r = bpRows.find((r) => r.date === $('#bp-date').value && r.period === period);
  return `<form class="bp-form" data-bp-period="${period}">
    <div class="row-between"><h2>${bpPeriods[period]}</h2><span class="muted">${r ? '已记录 · 可修改' : '未记录'}</span></div>
    <div class="bp-numbers">
      <label class="field col">高压（收缩压）<input class="inp n" name="systolic" type="number" inputmode="numeric" min="1" max="400" step="1" value="${r?.systolic ?? ''}" required><small>mmHg</small></label>
      <label class="field col">低压（舒张压）<input class="inp n" name="diastolic" type="number" inputmode="numeric" min="1" max="400" step="1" value="${r?.diastolic ?? ''}" required><small>mmHg</small></label>
    </div>
    <label class="field col">心率（次/分，选填）<input class="inp n" name="pulse" type="number" inputmode="numeric" min="1" max="300" step="1" value="${r?.pulse ?? ''}"></label>
    <label class="field col">备注（选填）<input class="inp" name="note" maxlength="500" placeholder="例如：测量时间、当天感受" value="${esc(r?.note || '')}"></label>
    <p class="err" role="alert"></p>
    <div class="row-between"><button class="btn dark" type="submit">${r ? '保存修改' : `保存${bpPeriods[period]}记录`}</button>${r ? `<button class="btn danger" type="button" data-bp-delete="${r.id}">删除</button>` : ''}</div>
  </form>`;
}

function renderBpHistory() {
  const month = $('#bp-month').value;
  const days = Math.min(lastDay(month), month === state.today.slice(0, 7) ? Number(state.today.slice(8)) : month > state.today.slice(0, 7) ? 0 : 31);
  const complete = new Set(bpRows.filter((r) => bpRows.some((x) => x.date === r.date && x.period !== r.period)).map((r) => r.date)).size;
  $('#bp-count').textContent = `本月已记 ${bpRows.length} 次，${complete} 天早上和下午均已记录`;
  $('#bp-history').innerHTML = days ? `<table><thead><tr><th scope="col">日期</th><th scope="col">早上</th><th scope="col">下午</th></tr></thead><tbody>${Array.from({ length: days }, (_, i) => {
    const date = `${month}-${String(days - i).padStart(2, '0')}`;
    return `<tr><th scope="row">${dayText(date)}${date === state.today ? ' · 今天' : ''}</th>${Object.keys(bpPeriods).map((p) => {
      const r = bpRows.find((r) => r.date === date && r.period === p);
      return `<td><button data-bp-date="${date}" data-bp-slot="${p}" aria-label="${date} ${bpPeriods[p]} ${r ? '修改记录' : '补记'}"><b class="n">${bpValue(r)}</b>${r?.pulse ? `<small>心率 ${r.pulse}</small>` : ''}${r?.note ? `<small>${esc(r.note)}</small>` : ''}</button></td>`;
    }).join('')}</tr>`;
  }).join('')}</tbody></table>` : '<p class="empty">这个月还没有记录。</p>';
}

async function loadBloodPressure() {
  syncBpPickerLabels();
  const request = ++bpRequest;
  const month = $('#bp-month').value;
  $('#bp-error').textContent = '';
  $('#bp-forms').inert = true;
  $('#bp-history').inert = true;
  try {
    const rows = await api(`/blood-pressure?month=${encodeURIComponent(month)}`);
    if (request !== bpRequest) return;
    bpRows = rows;
    $('#bp-forms').innerHTML = Object.keys(bpPeriods).map(bpForm).join('');
    renderBpHistory();
  } catch (err) {
    if (request !== bpRequest) return;
    $('#bp-forms').innerHTML = '';
    $('#bp-history').textContent = '';
    $('#bp-count').textContent = '';
    $('#bp-error').textContent = `加载失败：${err.message}，请重新选择日期或刷新页面重试。`;
  } finally {
    if (request === bpRequest) {
      $('#bp-forms').inert = false;
      $('#bp-history').inert = false;
    }
  }
}

$('#bp-date').addEventListener('change', () => {
  if (!$('#bp-date').value || !$('#bp-date').checkValidity()) return;
  $('#bp-month').value = $('#bp-date').value.slice(0, 7);
  loadBloodPressure();
});
$('#bp-month').addEventListener('change', () => {
  if (!$('#bp-month').value || !$('#bp-month').checkValidity()) return;
  $('#bp-date').value = $('#bp-month').value === state.today.slice(0, 7) ? state.today : `${$('#bp-month').value}-01`;
  loadBloodPressure();
});
$('#bp-today').addEventListener('click', () => {
  $('#bp-date').value = state.today;
  $('#bp-month').value = state.today.slice(0, 7);
  loadBloodPressure();
});
$('#bp-home-today').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-bp-open]');
  if (!b) return;
  $('#bp-date').value = state.today;
  $('#bp-month').value = state.today.slice(0, 7);
  setView('blood-pressure');
});
$('#bp-history').addEventListener('click', (e) => {
  const b = e.target.closest('[data-bp-date]');
  if (!b) return;
  $('#bp-date').value = b.dataset.bpDate;
  syncBpPickerLabels();
  $('#bp-forms').innerHTML = Object.keys(bpPeriods).map(bpForm).join('');
  $(`[data-bp-period="${b.dataset.bpSlot}"] input`).focus();
});
$('#bp-forms').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const body = { ...Object.fromEntries(new FormData(form)), date: $('#bp-date').value, period: form.dataset.bpPeriod };
  const button = $('button[type="submit"]', form);
  button.disabled = true;
  $('.err', form).textContent = '';
  try {
    const saved = await api('/blood-pressure', { method: 'PUT', body });
    // 切换日期期间请求完成时，不覆盖新日期的表单。
    if ($('#bp-date').value === saved.date && form.isConnected) {
      bpRows = bpRows.filter((r) => r.id !== saved.id).concat(saved);
      form.outerHTML = bpForm(saved.period);
      renderBpHistory();
    }
    toast(`已保存${bpPeriods[saved.period]}血压`);
  } catch (err) { $('.err', form).textContent = err.message; }
  finally { button.disabled = false; }
});
$('#bp-forms').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-bp-delete]');
  if (!b) return;
  const r = bpRows.find((r) => r.id === Number(b.dataset.bpDelete));
  if (!r || !await ask({ title: '删除这次血压记录？', text: `${r.date} ${bpPeriods[r.period]}：${bpValue(r)} mmHg，删除后不能恢复。`, okText: '删除', danger: true })) return;
  b.disabled = true;
  try {
    await api(`/blood-pressure/${r.id}`, { method: 'DELETE' });
    bpRows = bpRows.filter((x) => x.id !== r.id);
    if ($('#bp-date').value === r.date) b.closest('form').outerHTML = bpForm(r.period);
    renderBpHistory();
    toast('已删除记录');
  } catch (err) { toast(err.message); }
  finally { b.disabled = false; }
});

// ---- 启动 ----
async function boot() {
  let me;
  try {
    me = await api('/me');
  } catch {
    return; // 未登录时 api() 已切到登录页
  }
  state.today = me.today;
  $('#bp-date').value = me.today;
  $('#bp-date').max = me.today;
  $('#bp-month').value = me.today.slice(0, 7);
  state.settings = me.settings;
  if (!state.period) state.period = me.today.slice(0, 7);
  $$('[data-period-label]').forEach((el) => (el.textContent = monthText(state.period)));
  applySettings();
  await Promise.all([loadCategories(), loadTasks().catch(() => {})]);
  $('#ta-date').value = state.today;
  $('#login').hidden = true;
  $('#app').hidden = false;
  let v = 'home';
  try { v = localStorage.getItem('opc.view') || v; } catch {}
  setView(VIEWS.includes(v) ? v : 'home');
}

boot();
