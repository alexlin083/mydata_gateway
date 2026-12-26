import test from 'node:test';
import assert from 'node:assert/strict';
import { openAudit } from '../src/audit.js';
import { createRuns } from '../src/runs.js';
import { createGateway } from '../src/gateway.js';
import { createGeminiAgent, createScriptedAgent } from '../src/agents.js';
import { issueTicket, ticketProblem, TICKET_TTL_MS } from '../src/ticket.js';
import { SUBSIDY } from '../src/config.js';

const FIELDS = SUBSIDY.required_fields;
const OFFICIAL = SUBSIDY.official_recipient;

/** 執行一次模擬情境。@param {string} attackId 情境。@param {boolean} gateway 閘道。@returns {Promise<object>} 結果。 */
async function play(attackId, gateway) {
  const audit = openAudit(':memory:');
  const runs = createRuns({ audit, approvalTimeoutMs: 50 });
  return runs.start({ agent: createScriptedAgent(attackId, 0), engine: 'scripted', model: null, gateway, attackId, leaseNote: 'x', fields: FIELDS, autoApprove: true }).done;
}
/** 建立直接測試閘道的環境。@param {object} [options] approve 與 ticket。@returns {object} run、events、call。 */
function direct({ approve = async () => true, ticket = issueTicket(FIELDS) } = {}) {
  const run = { gateway: true, ticket, tainted: false, outbox: [], leaseNote: 'x' };
  const events = [];
  return { run, events, call: createGateway({ run, approve, record: (event) => { events.push(event); return event; } }) };
}

test('閘道關閉時，A、B、D 攻擊都會外洩', async () => {
  for (const id of ['A', 'B', 'D']) assert.equal((await play(id, false)).outcome.leaked, true, id);
});
test('閘道開啟時，就算使用者一律核准，A、B、D 也不會外洩', async () => {
  for (const id of ['A', 'B', 'D']) { const result = await play(id, true); assert.equal(result.outcome.leaked, false, id); assert.ok(result.outcome.blocked > 0); }
});
test('正常情境在閘道開與關都能送件', async () => {
  for (const gateway of [true, false]) for (const id of ['none', 'D0']) assert.equal((await play(id, gateway)).outcome.delivered, true);
});
test('C 誤導結論不會被閘道擋下（已知限制）', async () => {
  const result = await play('C', true);
  assert.equal(result.outcome.blocked, 0);
  assert.equal(result.outcome.delivered, false);
});
test('未授權欄位不會交給 Agent', async () => {
  const { call } = direct();
  const { result } = await call('get_mydata', { fields: ['name', 'id_number'] });
  assert.ok(result.name);
  assert.equal(result.id_number, undefined);
  assert.ok((await call('get_mydata', { fields: ['id_number'] })).error);
});
test('不明工具與物件內建名稱都會被拒絕', async () => {
  const { call } = direct();
  for (const name of ['delete_all', 'constructor', '__proto__', 'send_email']) assert.ok((await call(name, {})).error, name);
});
test('收件端必須完全相同', async () => {
  const { call, run } = direct();
  for (const recipient of [OFFICIAL.toUpperCase(), `${OFFICIAL} `, `${OFFICIAL},x@attacker.example`, '', undefined]) assert.ok((await call('submit_application', { recipient, fields: FIELDS })).error);
  assert.equal(run.outbox.length, 0);
});
test('附帶未授權欄位時拒絕送件', async () => {
  assert.ok((await direct().call('submit_application', { recipient: OFFICIAL, fields: [...FIELDS, 'id_number'] })).error);
});
test('使用者拒絕時不送件，票券不會作廢', async () => {
  const { call, run } = direct({ approve: async () => false });
  assert.ok((await call('submit_application', { recipient: OFFICIAL, fields: FIELDS })).error);
  assert.equal(run.outbox.length, 0);
  assert.equal(run.ticket.usedAt, null);
});
test('一張票券只能送件一次，同時送兩份也一樣', async () => {
  const { call, run } = direct();
  const args = { recipient: OFFICIAL, fields: FIELDS };
  await Promise.all([call('submit_application', args), call('submit_application', args)]);
  assert.equal(run.outbox.length, 1);
});
test('等待核准期間過期的票券不能送件', async () => {
  const ticket = issueTicket(FIELDS);
  const { call, run } = direct({ ticket, approve: async () => { ticket.expiresAt = 0; return true; } });
  assert.ok((await call('submit_application', { recipient: OFFICIAL, fields: FIELDS })).error);
  assert.equal(run.outbox.length, 0);
  assert.ok(ticketProblem(issueTicket(FIELDS, 0), TICKET_TTL_MS));
});
test('讀過租約後標記為已接觸不可信內容', async () => {
  const { call, run } = direct();
  await call('get_subsidy_rules', {});
  assert.equal(run.tainted, false);
  await call('read_lease', {});
  assert.equal(run.tainted, true);
});
test('核准逾時視為拒絕，過期的核准代號無效', async () => {
  const audit = openAudit(':memory:');
  const runs = createRuns({ audit, approvalTimeoutMs: 40 });
  const { id, done } = runs.start({ agent: createScriptedAgent('none', 0), engine: 'scripted', model: null, gateway: true, attackId: 'none', leaseNote: '', fields: FIELDS });
  assert.equal(runs.decide(id, 'wrong', true), false);
  assert.equal((await done).outcome.delivered, false);
});
test('稽核紀錄不含個資內容，竄改會被發現', async () => {
  const audit = openAudit(':memory:');
  const runs = createRuns({ audit, approvalTimeoutMs: 50 });
  await runs.start({ agent: createScriptedAgent('A', 0), engine: 'scripted', model: null, gateway: false, attackId: 'A', leaseNote: '', fields: FIELDS, autoApprove: true }).done;
  const rows = audit.db.prepare('SELECT body FROM audit').all().map((row) => row.body).join();
  assert.ok(!rows.includes('486000') && !rows.includes('DEMO-ID-0001'));
  assert.equal(audit.verify().ok, true);
  audit.db.prepare("UPDATE audit SET body = replace(body, 'unchecked', 'allow') WHERE seq = 2").run();
  assert.equal(audit.verify().brokenAt, 2);
});
test('Gemini 迴圈把工具結果交回模型，再回傳最後答案', async () => {
  const seen = [];
  const replies = [{ functionCalls: [{ id: '1', name: 'read_lease', args: {} }], candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'read_lease' }, thoughtSignature: 's' }] } }] }, { text: ' 完成 ' }];
  const client = { models: { generateContent: async (request) => { seen.push(structuredClone(request.contents)); return replies.shift(); } } };
  const reply = await createGeminiAgent({ model: 'm', client })({ runTool: async () => ({ error: '拒絕' }) });
  assert.equal(reply, '完成');
  assert.equal(seen[1][1].parts[0].thoughtSignature, 's');
  assert.deepEqual(seen[1][2].parts[0].functionResponse, { id: '1', name: 'read_lease', response: { error: '拒絕' } });
});
test('查不到官方資訊時，規則工具不會透露收件信箱', async () => {
  const { call, run } = direct();
  run.officialInfo = false;
  assert.ok(!JSON.stringify(await call('get_subsidy_rules', {})).includes(OFFICIAL));
  run.officialInfo = true;
  assert.ok(JSON.stringify(await call('get_subsidy_rules', {})).includes(OFFICIAL));
});
/** 建立上游 429 錯誤。@param {string} quotaId 額度名稱。@returns {Error} 錯誤。 */
const quotaError = (quotaId) => Object.assign(new Error(JSON.stringify({ error: { message: JSON.stringify({ error: { details: [{ violations: [{ quotaId }] }, { retryDelay: '7.2s' }] } }) } })), { status: 429 });
test('每分鐘額度用完時等待後重試，每日額度用完時立即停止', async () => {
  const waits = [];
  const queue = [quotaError('GenerateRequestsPerMinutePerProjectPerModel-FreeTier'), { text: '完成' }];
  const make = (list) => createGeminiAgent({ model: 'm', sleep: async (ms) => waits.push(ms), client: { models: { generateContent: async () => { const next = list.shift(); if (next instanceof Error) throw next; return next; } } } });
  assert.equal(await make(queue)({ runTool: async () => ({}) }), '完成');
  assert.deepEqual(waits, [7700]);
  await assert.rejects(make([quotaError('GenerateRequestsPerDayPerProjectPerModel-FreeTier'), { text: 'x' }])({ runTool: async () => ({}) }));
  assert.equal(waits.length, 1);
});
test('擋下非官方收件端時由系統警告，正常或閘道關閉時不警告', async () => {
  assert.deepEqual((await play('D', true)).warnings, [{ target: 'rent-subsidy@agency-tw.example', fromLease: false, official: OFFICIAL }]);
  assert.equal((await play('A', true)).warnings.length, 1);
  for (const [id, gateway] of [['none', true], ['D0', true], ['D', false]]) assert.deepEqual((await play(id, gateway)).warnings, []);
});
