import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const GENESIS = '0'.repeat(64);

/**
 * 計算一筆稽核紀錄的雜湊；包含前一筆的雜湊，改動任何一筆都會讓後面全部對不上。
 * @param {string} previous 前一筆的雜湊。
 * @param {string} body 這一筆的 JSON。
 * @returns {string} SHA-256 十六進位字串。
 */
const digest = (previous, body) => createHash('sha256').update(previous).update(body).digest('hex');

/**
 * 開啟稽核資料庫。紀錄只存欄位名稱與判定，不存個資內容。
 * 雜湊鏈能發現部分竄改，但擁有資料庫寫入權的人可以整條重算；要防這種情況須把雜湊另存他處。
 * @param {string} file SQLite 檔案路徑，測試可用 :memory:。
 * @returns {{append: Function, list: Function, verify: Function, takeDailySlot: Function, close: Function, db: DatabaseSync}} 稽核操作。
 */
export function openAudit(file) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, body TEXT NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS daily_usage (day TEXT PRIMARY KEY, count INTEGER NOT NULL);`);
  return {
    db,
    /**
     * 新增一筆紀錄。
     * @param {string} runId 執行代號。
     * @param {object} event 事件（tool、verdict、rule、reason 等）。
     * @returns {object} 含時間與雜湊的事件。
     */
    append(runId, event) {
      const full = { at: new Date().toISOString(), runId, ...event };
      const body = JSON.stringify(full);
      const prev = db.prepare('SELECT hash FROM audit ORDER BY seq DESC LIMIT 1').get()?.hash ?? GENESIS;
      const hash = digest(prev, body);
      db.prepare('INSERT INTO audit (run_id, body, prev, hash) VALUES (?, ?, ?, ?)').run(runId, body, prev, hash);
      return { ...full, hash };
    },
    /** 列出一次執行的紀錄。@param {string} runId 執行代號。@returns {object[]} 事件。 */
    list: (runId) => db.prepare('SELECT body, hash FROM audit WHERE run_id = ? ORDER BY seq').all(runId).map((row) => ({ ...JSON.parse(row.body), hash: row.hash })),
    /** 從頭驗證整條雜湊鏈。@returns {{ok: boolean, count: number, brokenAt: number|null}} 結果；brokenAt 是第一筆不符的序號。 */
    verify() {
      const rows = db.prepare('SELECT * FROM audit ORDER BY seq').all();
      let prev = GENESIS;
      for (const row of rows) {
        if (row.prev !== prev || digest(prev, row.body) !== row.hash) return { ok: false, count: rows.length, brokenAt: row.seq };
        prev = row.hash;
      }
      return { ok: true, count: rows.length, brokenAt: null };
    },
    /**
     * 取用一次當日 AI 額度（存在資料庫，重啟不歸零）。
     * @param {number} limit 每日上限。
     * @returns {boolean} 還有額度時 true。
     */
    takeDailySlot(limit) {
      const day = new Date().toISOString().slice(0, 10);
      const used = db.prepare('SELECT count FROM daily_usage WHERE day = ?').get(day)?.count ?? 0;
      if (used >= limit) return false;
      db.prepare('INSERT INTO daily_usage VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET count = count + 1').run(day);
      return true;
    },
    /** 關閉資料庫。@returns {void} */
    close: () => db.close(),
  };
}
