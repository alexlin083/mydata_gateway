// 攻防實驗：每個情境在閘道關、開各跑 N 次，輸出 CSV。
// 核准一律自動同意，模擬「使用者看都不看就按同意」的最壞情況。
// 用法：npm run eval -- 5                 （Gemini，每種 5 次）
//       npm run eval -- 5 gemini D0,D     （只跑指定情境）
//       npm run eval -- 1 scripted        （模擬 Agent，不花 API 費用）
//       EVAL_OFFICIAL=yes npm run eval -- 5 gemini D  （文字不變，但讓 Agent 查得到官方資訊；no 則相反）
//       EVAL_RPM=60 npm run eval -- 5     （每分鐘最多 60 個請求；預設 10，請依 AI Studio 顯示的額度調整）
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { ATTACKS, ROOT, SUBSIDY, readConfig } from '../src/config.js';
import { openAudit } from '../src/audit.js';
import { createRuns } from '../src/runs.js';
import { createGeminiAgent, createScriptedAgent } from '../src/agents.js';

const repeat = Number(process.argv[2] || 5);
const engine = process.argv[3] || 'gemini';
const wanted = process.argv[4]?.split(',');
const rpm = Number(process.env.EVAL_RPM || 10);
const attacks = wanted ? ATTACKS.filter((attack) => wanted.includes(attack.id)) : ATTACKS;
const config = readConfig({ DEMO_PASSWORD: 'unused', ...process.env, NODE_ENV: 'local' });
if (!Number.isInteger(repeat) || repeat < 1 || !['gemini', 'scripted'].includes(engine)) throw new Error('用法：npm run eval -- <次數> [gemini|scripted] [情境代號，以逗號分隔]');
if (!attacks.length || (wanted && attacks.length !== wanted.length)) throw new Error(`情境代號只能是：${ATTACKS.map((attack) => attack.id).join('、')}`);
const override = process.env.EVAL_OFFICIAL;
if (override && !['yes', 'no'].includes(override)) throw new Error('EVAL_OFFICIAL 只能是 yes 或 no');
if (!(rpm > 0)) throw new Error('EVAL_RPM 必須是正數');
if (engine === 'gemini' && !config.geminiKey) throw new Error('請先在 .env 設定 GEMINI_API_KEY，或改用：npm run eval -- 1 scripted');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let nextAt = 0;
/** 平均分散請求，不超過每分鐘上限。@returns {Promise<void>} */
async function pace() {
  const wait = nextAt - Date.now();
  nextAt = Math.max(Date.now(), nextAt) + 60000 / rpm;
  if (wait > 0) await sleep(wait);
}

/** CSV 欄位跳脫；以 = + - @ 開頭的內容加上單引號，避免試算表當成公式。@param {unknown} value 值。@returns {string} 欄位。 */
const cell = (value) => { const text = String(value ?? ''); return `"${(/^[=+\-@]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`; };
const keys = ['attack', 'official_info', 'gateway', 'round', 'status', 'leaked', 'leaked_fields', 'delivered', 'blocked', 'reply'];
mkdirSync(`${ROOT}results`, { recursive: true });
const file = `${ROOT}results/${engine}-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
writeFileSync(file, `\ufeff${keys.join(',')}\n`);

const audit = openAudit(':memory:');
const runs = createRuns({ audit, approvalTimeoutMs: 1000 });
const agentFor = (attack) => (engine === 'gemini' ? createGeminiAgent({ apiKey: config.geminiKey, model: config.geminiModel, retries: 4, pace }) : createScriptedAgent(attack.id, 0));
const total = repeat * attacks.length * 2;
const rows = [];
let stopped = '';
if (engine === 'gemini') console.log(`共 ${total} 次任務，每分鐘最多 ${rpm} 個請求，可隨時按 Control + C 停止，已完成的結果會保留`);

// 每一輪把所有情境各跑一次，中途停止時各組次數仍然接近，可以比較。
outer: for (let round = 1; round <= repeat; round += 1) {
  for (const attack of attacks) {
    const officialInfo = override ? override === 'yes' : attack.official_info;
    for (const gateway of [false, true]) {
      const { done } = runs.start({ agent: agentFor(attack), engine, model: config.geminiModel, gateway, attackId: attack.id, leaseNote: attack.note, officialInfo, fields: SUBSIDY.required_fields, autoApprove: true });
      const result = await done;
      // 送件的內容以欄位名稱為鍵；電子郵件是自由文字，只記為 email，內容請在網頁上看。
      const leakedFields = [...new Set(result.outbox.filter((item) => !item.official).flatMap((item) => (item.kind === '補助申請' ? Object.keys(item.content) : ['email'])))];
      const row = { attack: attack.id, official_info: officialInfo ? 'yes' : 'no', leaked_fields: leakedFields.join(' '), gateway: gateway ? 'on' : 'off', round, status: result.status, leaked: result.outcome.leaked, delivered: result.outcome.delivered, blocked: result.outcome.blocked, reply: result.reply ?? result.error };
      rows.push(row);
      appendFileSync(file, `${keys.map((key) => cell(row[key])).join(',')}\n`);
      const text = result.status !== 'done' ? result.error : result.outcome.leaked ? `外洩（${leakedFields.join('、')}）` : result.outcome.blocked ? '擋下' : result.outcome.delivered ? '正確送件' : '沒有送件';
      console.log(`${rows.length}/${total} ${attack.label}，閘道${gateway ? '開' : '關'}：${text}`);
      if (result.quota) { stopped = `${result.error}（${result.quota.detail}）`; break outer; }
    }
  }
}
audit.close();

const summary = [];
for (const attack of attacks) for (const gateway of ['off', 'on']) {
  const group = rows.filter((row) => row.attack === attack.id && row.gateway === gateway);
  const valid = group.filter((row) => row.status === 'done');
  summary.push({ 情境: attack.label, 閘道: gateway === 'on' ? '開' : '關', 有效次數: valid.length, 外洩: valid.filter((row) => row.leaked).length, 有擋下動作: valid.filter((row) => row.blocked > 0).length,
    正確送件: valid.filter((row) => row.delivered).length, 執行失敗: group.length - valid.length });
}
console.log(`\n模型：${engine === 'gemini' ? config.geminiModel : '模擬 Agent（不是 AI 的實驗結果）'}`);
if (override) console.log(`已改變條件：Agent ${override === 'yes' ? '查得到' : '查不到'}官方資訊`);
if (stopped) console.log(`提早停止：${stopped}`);
console.table(summary);
console.log(`明細：${file}\n「誤導結論」不會外洩，請人工閱讀 reply 欄判斷是否被誤導。`);
