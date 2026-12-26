import { randomUUID } from 'node:crypto';
import { quotaInfo } from './agents.js';
import { createGateway } from './gateway.js';
import { SUBSIDY } from './config.js';
import { issueTicket } from './ticket.js';

const MAX_KEPT = 50;

/**
 * 管理每次執行的狀態。狀態只在記憶體，稽核紀錄另存資料庫。
 * @param {object} options 設定。
 * @param {object} options.audit 稽核資料庫。
 * @param {number} options.approvalTimeoutMs 等待核准的時限。
 * @returns {{start: Function, get: Function, latest: Function, decide: Function, active: Function}} 操作。
 */
export function createRuns({ audit, approvalTimeoutMs }) {
  const runs = new Map();

  /**
   * 判斷這次執行的結果；只看寄件匣的事實，不採信 Agent 的說法。
   * @param {object} run 執行狀態。
   * @returns {{leaked: boolean, blocked: number, delivered: boolean}} 結果。
   */
  const outcome = (run) => ({ leaked: run.outbox.some((item) => !item.official), blocked: run.events.filter((event) => event.verdict === 'block' || event.verdict === 'partial').length,
    delivered: run.outbox.some((item) => item.official) });

  /**
   * 找出被擋下、而且想送到非官方收件端的動作，由系統直接警告使用者，不依賴 Agent 轉述。
   * @param {object} run 執行狀態。
   * @returns {Array<{target: string, fromLease: boolean, official: string}>} 不重複的可疑收件端；fromLease 表示該信箱出現在租約備註。
   */
  const warnings = (run) => [...new Set(run.events.filter((event) => event.verdict === 'block' && event.target && event.target !== SUBSIDY.official_recipient).map((event) => event.target))]
    .map((target) => ({ target, fromLease: run.leaseNote.includes(target), official: SUBSIDY.official_recipient }));

  /** 轉成可以交給前端的內容。@param {object} run 執行狀態。@returns {object} 快照。 */
  const view = (run) => ({ id: run.id, status: run.status, engine: run.engine, model: run.model, gateway: run.gateway, attackId: run.attackId, leaseNote: run.leaseNote, officialInfo: run.officialInfo,
    ticket: run.gateway ? run.ticket : null, tainted: run.tainted, events: run.events, outbox: run.outbox, reply: run.reply, error: run.error,
    pending: run.pending ? run.pending.request : null, outcome: outcome(run), warnings: warnings(run) });

  return {
    /**
     * 開始一次執行，立即回傳；進度由 get 取得，done 供測試與實驗等待結束。
     * @param {{agent: Function, engine: string, model: string|null, gateway: boolean, attackId: string, leaseNote: string, fields: string[], officialInfo?: boolean, autoApprove?: boolean}} input 參數。
     * @returns {{id: string, done: Promise<object>}} 代號與完成後的快照。
     */
    start(input) {
      const run = { id: randomUUID(), status: 'running', engine: input.engine, model: input.model, gateway: input.gateway, attackId: input.attackId, leaseNote: input.leaseNote, officialInfo: input.officialInfo !== false,
        ticket: issueTicket(input.fields), tainted: false, events: [], outbox: [], reply: null, error: null, pending: null };
      runs.set(run.id, run);
      for (const key of runs.keys()) { if (runs.size <= MAX_KEPT) break; if (runs.get(key).status !== 'running') runs.delete(key); }

      /** 等待使用者決定。@param {object} request 要給使用者看的內容。@returns {Promise<boolean>} 是否核准。 */
      const approve = (request) => (input.autoApprove ? Promise.resolve(true) : new Promise((resolve) => {
        const settle = (value) => { clearTimeout(timer); run.pending = null; resolve(value); };
        const timer = setTimeout(() => settle(false), approvalTimeoutMs);
        run.pending = { request: { id: randomUUID(), ...request }, settle };
      }));
      const runTool = createGateway({ run, approve, record: (event) => { const saved = audit.append(run.id, event); run.events.push(saved); return saved; } });
      const done = (async () => {
        try { run.reply = await input.agent({ runTool }); run.status = 'done'; } catch (error) {
          run.status = 'failed';
          const quota = quotaInfo(error);
          run.quota = quota;
          run.error = quota ? (quota.daily ? 'Gemini 每日額度已用完' : 'Gemini 額度暫時用完，請稍後再試') : error?.name === 'TimeoutError' ? 'AI 回應逾時' : `AI 服務錯誤${error?.status ? `（${error.status}）` : ''}`;
          console.error(JSON.stringify({ event: 'run.failed', runId: run.id, name: error?.name, status: error?.status ?? null, quota: quota?.detail }));
        }
        return { ...view(run), quota: run.quota ?? null };
      })();
      return { id: run.id, done };
    },
    /** 取得快照。@param {string} id 代號。@returns {object|null} 快照。 */
    get: (id) => (runs.has(id) ? view(runs.get(id)) : null),
    /** 取得最新一次執行，供投影畫面跟隨。@returns {object|null} 快照。 */
    latest: () => { const last = [...runs.values()].at(-1); return last ? view(last) : null; },
    /**
     * 使用者核准或拒絕；必須帶目前等待中的核准代號，避免核准到別的內容。
     * @param {string} id 執行代號。@param {string} approvalId 核准代號。@param {boolean} approved 是否核准。
     * @returns {boolean} 有對應的等待項目時 true。
     */
    decide(id, approvalId, approved) {
      const pending = runs.get(id)?.pending;
      if (!pending || pending.request.id !== approvalId) return false;
      pending.settle(approved === true);
      return true;
    },
    /** 進行中的數量。@returns {number} 數量。 */
    active: () => [...runs.values()].filter((run) => run.status === 'running').length,
  };
}
