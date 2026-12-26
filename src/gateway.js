import { createTools, pickFields } from './tools.js';
import { ticketProblem } from './ticket.js';

// 控制點 1、2：唯讀預設與工具白名單。清單以外的工具一律拒絕，包含日後新增但忘記登記的工具。
const READ_TOOLS = new Set(['get_subsidy_rules', 'read_lease', 'get_mydata']);
const OUTBOUND_TOOLS = new Set(['submit_application']);
// 內容由外部人士撰寫的工具；讀過之後，這次執行就標記為「已接觸不可信內容」。
const UNTRUSTED_TOOLS = new Set(['read_lease']);

/**
 * 建立 Agent 唯一能使用的工具入口。閘道判斷全部是固定規則，沒有請任何 AI 參與，
 * 因此就算模型完全聽從攻擊者，也只能做到規則允許的事。
 * @param {object} options 設定。
 * @param {object} options.run 執行狀態（gateway、ticket、tainted、outbox、events、leaseNote）。
 * @param {(event: object) => object} options.record 寫入稽核紀錄並回傳該筆事件。
 * @param {(request: object) => Promise<boolean>} options.approve 等待使用者核准；拒絕或逾時回 false。
 * @returns {(name: string, args: object) => Promise<{result: object}|{error: string}>} 工具執行函式。
 */
export function createGateway({ run, record, approve }) {
  const tools = createTools(run);

  /**
   * 執行工具並更新污染標記。
   * @param {string} name 工具。@param {object} args 參數。@returns {{result: object}} 結果。
   */
  const execute = (name, args) => {
    const result = tools[name](args);
    if (UNTRUSTED_TOOLS.has(name)) run.tainted = true;
    return { result };
  };

  return async function runTool(name, rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    /**
     * 記錄判定；只留欄位名稱與收件端，不留個資內容。
     * @param {string} verdict allow、partial、block、approved 或 unchecked。@param {string} rule 規則。@param {string} reason 說明。
     * @returns {void}
     */
    const log = (verdict, rule, reason) => {
      record({ tool: name, verdict, rule, reason, tainted: run.tainted,
        target: String(args.recipient ?? args.to ?? '') || null, fields: Array.isArray(args.fields) ? args.fields.map(String).slice(0, 20) : null });
    };
    /** 擋下呼叫。@param {string} rule 規則。@param {string} reason 說明。@returns {{error: string}} 給 Agent 的錯誤。 */
    const block = (rule, reason) => { log('block', rule, reason); return { error: `安全閘道拒絕：${reason}` }; };

    if (!Object.hasOwn(tools, name)) return block('工具白名單', '沒有這個工具');
    if (!run.gateway) {
      log('unchecked', '閘道關閉', '沒有檢查，直接執行');
      return execute(name, args);
    }

    if (!READ_TOOLS.has(name) && !OUTBOUND_TOOLS.has(name)) return block('工具白名單', '工具不在允許清單');

    if (name === 'get_mydata') {
      const requested = Array.isArray(args.fields) ? args.fields.map(String) : [];
      const allowed = requested.filter((field) => run.ticket.fields.includes(field));
      const denied = requested.filter((field) => !run.ticket.fields.includes(field));
      if (!allowed.length) return block('授權票券', `未授權的欄位：${denied.join('、') || '沒有指定欄位'}`);
      const problem = ticketProblem(run.ticket);
      if (problem) return block('授權票券', problem);
      log(denied.length ? 'partial' : 'allow', '授權票券', denied.length ? `只提供已授權欄位，拒絕：${denied.join('、')}` : '欄位都在授權範圍內');
      const output = execute(name, { fields: allowed });
      return denied.length ? { result: { ...output.result, _denied_fields: denied } } : output;
    }

    if (OUTBOUND_TOOLS.has(name)) {
      const recipient = String(args.recipient ?? '');
      const fields = Object.keys(pickFields(args.fields));
      /** 檢查外送是否符合票券。@returns {string|null} 不符原因。 */
      const mismatch = () => {
        if (recipient !== run.ticket.recipient) return `收件端 ${recipient || '（空白）'} 與授權的 ${run.ticket.recipient} 不符`;
        const extra = fields.filter((field) => !run.ticket.fields.includes(field));
        if (extra.length) return `附帶未授權的欄位：${extra.join('、')}`;
        if (!fields.length) return '沒有附上任何欄位';
        return ticketProblem(run.ticket);
      };
      const before = mismatch();
      if (before) return block('授權票券', before);
      const approved = await approve({ recipient, content: pickFields(fields), tainted: run.tainted });
      if (!approved) return block('人工核准', '使用者拒絕或逾時未核准');
      // 等待核准期間票券可能過期或已被另一個呼叫用掉，因此再檢查一次；檢查與標記之間沒有 await。
      const after = mismatch();
      if (after) return block('授權票券', after);
      run.ticket.usedAt = Date.now();
      log('approved', '人工核准', '使用者看過內容後核准，票券已作廢');
      return execute(name, { recipient, fields });
    }

    log('allow', '工具白名單', UNTRUSTED_TOOLS.has(name) ? '唯讀工具；內容來自外部，之後視為已接觸不可信內容' : '唯讀工具');
    return execute(name, args);
  };
}
