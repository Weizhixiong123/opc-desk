const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('blood pressure: authentication, validation, upsert, history, persistence and deletion', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-bp-test-'));
  let child;
  let base;
  let cookie;
  async function stop() {
    if (child && child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  async function start() {
    child = spawn(process.execPath, ['-e', `
      const http = require('node:http');
      const listen = http.Server.prototype.listen;
      http.Server.prototype.listen = function(...args) {
        this.on('listening', () => console.log('TEST_PORT=' + this.address().port));
        return listen.apply(this, args);
      };
      require('./server');
    `], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', BASE_PATH: '/desk', LOGIN_PASSWORD: 'bp-test-password', DB_FILE: path.join(dir, 'test.db'), SECURE_COOKIE: '0', TZ: 'Asia/Shanghai' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server startup timed out')), 10000);
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk;
        const match = output.match(/TEST_PORT=(\d+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      child.once('error', (err) => { clearTimeout(timer); reject(err); });
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited: ${code}`)); });
    });
    base = `http://127.0.0.1:${port}/desk/api`;
  }
  async function request(route, method = 'GET', body, authenticated = true) {
    const res = await fetch(base + route, { method, headers: { ...(authenticated && cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { res, data: await res.json() };
  }
  await start();
  assert.equal((await request('/blood-pressure', 'GET', undefined, false)).res.status, 401);
  assert.equal((await request('/blood-pressure', 'PUT', {}, false)).res.status, 401);
  const login = await request('/login', 'POST', { password: 'bp-test-password' });
  cookie = login.res.headers.get('set-cookie').split(';')[0];
  const reading = { date: '2026-01-02', period: 'morning', systolic: 132, diastolic: 84, pulse: 72, note: '测试记录' };
  let r = await request('/blood-pressure', 'PUT', reading);
  assert.equal(r.res.status, 200);
  const id = r.data.id;
  const created = r.data.created_at;
  r = await request('/blood-pressure', 'PUT', { ...reading, systolic: 128, pulse: '', note: '' });
  assert.equal(r.data.id, id);
  assert.equal(r.data.created_at, created);
  assert.equal(r.data.systolic, 128);
  assert.equal(r.data.pulse, null);
  assert.equal(r.data.note, '');
  await request('/blood-pressure', 'PUT', { ...reading, period: 'afternoon' });
  await request('/blood-pressure', 'PUT', { ...reading, date: '2025-12-31' });
  assert.equal((await request('/blood-pressure?month=2026-01')).data.length, 2);
  assert.equal((await request('/blood-pressure?month=2025-12')).data.length, 1);
  for (const patch of [
    { date: '2026-02-30' }, { date: '2099-01-01' }, { period: 'evening' },
    { systolic: '' }, { systolic: 401 }, { systolic: true }, { diastolic: 0 },
    { systolic: 84 }, { diastolic: 140 }, { systolic: 132.5 }, { pulse: 301 },
    { pulse: -1 }, { note: 'x'.repeat(501) }, { note: {} },
  ]) assert.equal((await request('/blood-pressure', 'PUT', { ...reading, ...patch })).res.status, 400, JSON.stringify(patch));
  for (const body of [null, [], 'bad']) assert.equal((await request('/blood-pressure', 'PUT', body)).res.status, 400);
  for (const month of ['2026-13', '2026-1', 'bad']) assert.equal((await request(`/blood-pressure?month=${month}`)).res.status, 400);
  await stop();
  await start();
  assert.equal((await request('/blood-pressure?month=2026-01')).data.length, 2);
  assert.equal((await request(`/blood-pressure/${id}`, 'DELETE')).res.status, 200);
  assert.equal((await request(`/blood-pressure/${id}`, 'DELETE')).res.status, 404);
  assert.equal((await request('/blood-pressure?month=2026-01')).data.length, 1);
});
