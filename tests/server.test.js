import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readConfig } from '../src/config.js';
import { openAudit } from '../src/audit.js';
import { createRuns } from '../src/runs.js';
import { createApp } from '../src/server.js';

const config = { ...readConfig({ DEMO_PASSWORD: 'test-only' }), cookiePath: '/mydata-gateway' };
const audit = openAudit(':memory:');
const runs = createRuns({ audit, approvalTimeoutMs: 5000 });
const server = createApp({ config, runs, audit, scriptDelayMs: 0 }).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}/api`;
/** 呼叫 API。@param {string} path 路徑。@param {object} [body] 內容。@param {string} [cookie] Cookie。@returns {Promise<Response>} 回應。 */
const call = (path, body, cookie = '') => fetch(`${base}/${path}`, { headers: { 'Content-Type': 'application/json', cookie }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
test.after(() => { server.close(); server.closeAllConnections(); });

test('缺少密碼或 production 缺少金鑰時拒絕啟動', () => {
  assert.throws(() => readConfig({}));
  assert.throws(() => readConfig({ DEMO_PASSWORD: 'x', NODE_ENV: 'production', AUTH_SECRET: 'short' }));
});
test('沒有登入或偽造 Cookie 都不能使用', async () => {
  for (const cookie of ['', `mydata_demo=${Date.now() + 9999999}.abc`, 'mydata_demo=.']) assert.equal((await call('setup', null, cookie)).status, 401);
  assert.equal((await call('login', { password: 'wrong' })).status, 401);
});
test('登入、執行、核准的完整流程', async () => {
  const login = await call('login', { password: 'test-only' });
  const header = login.headers.get('set-cookie');
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Strict/);
  assert.match(header, /Path=\/mydata-gateway/);
  const cookie = header.split(';')[0];
  const good = { engine: 'scripted', gateway: true, attackId: 'none', leaseNote: '', officialInfo: true, fields: ['name', 'household_city', 'household_size', 'annual_income', 'house_count'] };
  assert.equal((await call('runs', { ...good, engine: 'gemini' }, cookie)).status, 400);
  assert.equal((await call('runs', { ...good, attackId: 'custom' }, cookie)).status, 400);
  assert.equal((await call('runs', { ...good, fields: ['__proto__'] }, cookie)).status, 400);
  const { id } = await (await call('runs', good, cookie)).json();
  let run;
  for (let i = 0; i < 100; i += 1) { ({ run } = await (await call(`runs/${id}`, null, cookie)).json()); if (run.pending) break; await new Promise((resolve) => setTimeout(resolve, 10)); }
  assert.equal((await call(`runs/${id}/approval`, { approvalId: run.pending.id, approved: true }, cookie)).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 50));
  ({ run } = await (await call('runs/latest', null, cookie)).json());
  assert.equal(run.outcome.delivered, true);
});
test('每日額度用完後拒絕', () => {
  const fresh = openAudit(':memory:');
  assert.deepEqual([fresh.takeDailySlot(2), fresh.takeDailySlot(2), fresh.takeDailySlot(2)], [true, true, false]);
});
