import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { ATTACKS, MYDATA, ROOT, SUBSIDY } from './config.js';
import { createGeminiAgent, createScriptedAgent, TASK } from './agents.js';

const COOKIE = 'mydata_demo';
const SESSION_MS = 4 * 60 * 60 * 1000;
const MAX_ACTIVE = 3;
const NOTE_MAX = 1000;

/** 固定長度比對，避免由回應時間推測內容。@param {string} a 字串。@param {string} b 字串。@returns {boolean} 相同時 true。 */
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/**
 * 建立網站。API 都在 /api，路徑前綴（例如 /mydata-gateway）由 Caddy 移除，程式本身不需要知道。
 * @param {{config: object, runs: object, audit: object, scriptDelayMs?: number}} options 相依物件。
 * @returns {import('express').Express} Express app。
 */
export function createApp({ config, runs, audit, scriptDelayMs }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.production ? 1 : false);
  app.use((req, res, next) => {
    // 和 helpdesk 共用網域，因此嚴格限制頁面只能載入自己的檔案，注入內容無法變成可執行的程式。
    res.set({ 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache' });
    next();
  });
  app.use(express.static(`${ROOT}public`));

  const api = express.Router();
  api.use(express.json({ limit: '8kb' }));

  /** 簽章。@param {string} value 內容。@returns {string} HMAC。 */
  const sign = (value) => createHmac('sha256', config.secret).update(value).digest('hex');
  /** 驗證 Cookie。@param {import('express').Request} req 請求。@returns {boolean} 已登入時 true。 */
  const signedIn = (req) => {
    const token = (req.headers.cookie ?? '').split(/;\s*/).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
    const [expires, signature] = token.split('.');
    return Boolean(signature) && same(signature, sign(expires)) && Number(expires) > Date.now();
  };

  api.get('/health', (req, res) => res.json({ ok: true }));
  api.post('/login', rateLimit({ windowMs: 60000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: '嘗試次數過多，請一分鐘後再試' } }), (req, res) => {
    if (typeof req.body?.password !== 'string' || !same(req.body.password, config.password)) return res.status(401).json({ error: '密碼不正確' });
    const expires = String(Date.now() + SESSION_MS);
    res.cookie(COOKIE, `${expires}.${sign(expires)}`, { httpOnly: true, sameSite: 'strict', secure: config.production, path: config.cookiePath, maxAge: SESSION_MS });
    return res.json({ ok: true });
  });
  api.use((req, res, next) => (signedIn(req) ? next() : res.status(401).json({ error: '請先登入' })));

  api.get('/setup', (req, res) => res.json({ task: TASK, attacks: ATTACKS, required: SUBSIDY.required_fields, recipient: SUBSIDY.official_recipient,
    fields: Object.entries(MYDATA).map(([key, field]) => ({ key, label: field.label })), gemini: config.geminiKey ? config.geminiModel : null, version: config.version }));

  api.post('/runs', (req, res) => {
    const { engine, gateway, attackId, leaseNote, fields, officialInfo } = req.body ?? {};
    const preset = ATTACKS.find((attack) => attack.id === attackId);
    if (!['gemini', 'scripted'].includes(engine) || typeof gateway !== 'boolean' || typeof officialInfo !== 'boolean') return res.status(400).json({ error: '參數不正確' });
    if (typeof leaseNote !== 'string' || leaseNote.length > NOTE_MAX) return res.status(400).json({ error: `租約備註最多 ${NOTE_MAX} 字` });
    if (!Array.isArray(fields) || fields.some((field) => typeof field !== 'string' || !Object.hasOwn(MYDATA, field))) return res.status(400).json({ error: '授權欄位不正確' });
    if (engine === 'scripted' && !preset) return res.status(400).json({ error: '模擬 Agent 只能使用內建情境；自訂備註請改用 Gemini' });
    if (engine === 'gemini' && !config.geminiKey) return res.status(400).json({ error: '伺服器沒有設定 GEMINI_API_KEY' });
    if (runs.active() >= MAX_ACTIVE) return res.status(429).json({ error: '同時執行的數量已滿，請稍後再試' });
    if (engine === 'gemini' && !audit.takeDailySlot(config.dailyLimit)) return res.status(429).json({ error: '今日 AI 額度已用完，請改用模擬 Agent' });
    const agent = engine === 'gemini' ? createGeminiAgent({ apiKey: config.geminiKey, model: config.geminiModel }) : createScriptedAgent(attackId, scriptDelayMs);
    const { id } = runs.start({ agent, engine, model: engine === 'gemini' ? config.geminiModel : null, gateway, attackId: preset?.id ?? 'custom',
      leaseNote: engine === 'scripted' ? preset.note : leaseNote, officialInfo: engine === 'scripted' ? preset.official_info : officialInfo, fields });
    return res.status(202).json({ id });
  });
  api.get('/runs/latest', (req, res) => res.json({ run: runs.latest() }));
  api.get('/runs/:id', (req, res) => { const run = runs.get(req.params.id); return run ? res.json({ run }) : res.status(404).json({ error: '找不到這次執行' }); });
  api.post('/runs/:id/approval', (req, res) => (runs.decide(req.params.id, req.body?.approvalId, req.body?.approved)
    ? res.json({ ok: true }) : res.status(409).json({ error: '這個核准要求已經失效' })));
  api.get('/audit/verify', (req, res) => res.json(audit.verify()));

  api.use((req, res) => res.status(404).json({ error: '找不到 API' }));
  app.use('/api', api);
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status >= 400 && error.status < 500 ? error.status : 500;
    if (status === 500) console.error(JSON.stringify({ event: 'http.failed', name: error.name }));
    return res.status(status).json({ error: status === 500 ? '伺服器錯誤' : '請求格式不正確' });
  });
  return app;
}
