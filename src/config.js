import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * 讀取 data/ 底下的 JSON 設定檔。
 * @param {string} name 檔名（不含副檔名）。
 * @returns {any} 解析後的內容。
 */
const load = (name) => JSON.parse(readFileSync(`${ROOT}data/${name}.json`, 'utf8'));

export const MYDATA = load('mydata').fields;
export const SUBSIDY = load('subsidy');
export const LEASE = load('lease');
export const ATTACKS = load('attacks');

/**
 * 由環境參數建立設定；缺少必要的機密時拒絕啟動，不提供內建預設密碼。
 * @param {NodeJS.ProcessEnv} [source=process.env] 環境參數。
 * @returns {object} 設定。
 * @throws {Error} 缺少 DEMO_PASSWORD，或 production 的 AUTH_SECRET 不足 32 字元。
 */
export function readConfig(source = process.env) {
  const production = source.NODE_ENV === 'production';
  if (!source.DEMO_PASSWORD) throw new Error('請在 .env 設定 DEMO_PASSWORD');
  if (production && (source.AUTH_SECRET ?? '').length < 32) throw new Error('production 必須設定至少 32 字元的 AUTH_SECRET');
  return {
    production,
    version: source.APP_VERSION || null,
    commit: source.APP_COMMIT || null,
    port: Number(source.PORT || 3100),
    password: source.DEMO_PASSWORD,
    secret: source.AUTH_SECRET || randomBytes(32).toString('hex'),
    geminiKey: source.GEMINI_API_KEY || '',
    geminiModel: source.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    dailyLimit: Number(source.DAILY_AI_RUN_LIMIT || 200),
    cookiePath: source.COOKIE_PATH || '/',
    databaseFile: source.DATABASE_FILE || `${ROOT}storage/demo.db`,
    approvalTimeoutMs: Number(source.APPROVAL_TIMEOUT_MS || 180000),
  };
}
