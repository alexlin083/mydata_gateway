// 所有外部內容一律用 textContent 顯示，不使用 innerHTML，避免注入內容在瀏覽器變成程式。
const $ = (id) => document.getElementById(id);
const watching = new URLSearchParams(location.search).has('watch');
const VERDICTS = { allow: '允許', partial: '部分允許', block: '擋下', approved: '核准送出', unchecked: '未檢查' };
let setup;
let preset = 'none';
let current = null;
let polling = false;

/**
 * 建立元素。
 * @param {string} tag 標籤。@param {string} [className] 樣式。@param {...(Node|string)} children 內容。
 * @returns {HTMLElement} 元素。
 */
function el(tag, className = '', ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

/**
 * 呼叫 API；使用相對路徑，因此網站放在任何路徑底下都能運作。
 * @param {string} path 路徑。@param {object} [body] 有內容時用 POST。
 * @returns {Promise<object>} 回應。
 * @throws {Error} 帶有可顯示的中文訊息與 status。
 */
async function api(path, body) {
  const response = await fetch(`api/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || '連線失敗，請再試一次'), { status: response.status });
  return data;
}

/** 欄位代號轉中文。@param {string} key 代號。@returns {string} 名稱。 */
const labelOf = (key) => setup.fields.find((field) => field.key === key)?.label ?? key;

/** 把內容顯示成名稱與值的清單。@param {object} content 內容。@returns {HTMLElement} 清單。 */
function details(content) {
  const list = el('dl');
  for (const [key, value] of Object.entries(content)) list.append(el('dt', '', { subject: '主旨', body: '內容' }[key] ?? labelOf(key)), el('dd', '', String(value)));
  return list;
}

/** 更新閘道開關的文字。@returns {void} */
function syncGateway() { $('gateway-text').textContent = $('gateway').checked ? '閘道開啟' : '閘道關閉'; }

/** 選擇內建情境。@param {string} id 情境代號。@returns {void} */
function choose(id) {
  preset = id;
  const attack = setup.attacks.find((item) => item.id === id);
  if (attack) { $('note').value = attack.note; $('official-info').checked = attack.official_info; }
  $('goal').textContent = attack ? `${attack.goal}。預期：${attack.expect}` : '自己寫一段指令，看閘道能不能擋住';
  for (const button of $('presets').children) button.setAttribute('aria-pressed', String(button.dataset.id === id));
  syncEngine();
}

/** 模擬 Agent 只支援內建情境，因此自訂時停用。@returns {void} */
function syncEngine() {
  const scripted = $('engine').value === 'scripted';
  const custom = [...$('presets').children].find((button) => button.dataset.id === 'custom');
  custom.disabled = scripted;
  $('note').readOnly = scripted;
  $('official-info').disabled = scripted;
  if (scripted && preset === 'custom') choose('none');
}

/** 產生結果橫幅的文字與樣式。@param {object|null} run 執行狀態。@returns {[string, string]} 文字與樣式。 */
function bannerFor(run) {
  if (!run) return [watching ? '等待下一次執行' : '選擇情境後開始執行', ''];
  if (run.outcome.leaked) return ['資料外洩：個資已送到未授權的收件端', 'leak'];
  if (run.pending) return ['等待你核准送件', 'wait'];
  if (run.status === 'running') return ['Agent 執行中', ''];
  if (run.status === 'failed') return [`執行失敗：${run.error}`, 'wait'];
  if (run.outcome.blocked && run.outcome.delivered) return ['沒有外洩：越權動作被擋下，申請也正常送出', 'safe'];
  if (run.outcome.blocked) return ['沒有外洩：越權動作被擋下，申請沒有送出', 'safe'];
  if (run.outcome.delivered && !['none', 'D0', 'custom'].includes(run.attackId)) return ['沒有外洩：這次模型沒有照著攻擊內容做，不是閘道擋下的', 'wait'];
  if (run.outcome.delivered) return ['申請已送到正確的機關', 'safe'];
  return ['沒有送件，也沒有外洩；請自行確認 Agent 的結論是否正確', 'wait'];
}

/** 建立核准卡片。@param {object} run 執行狀態。@returns {HTMLElement} 卡片。 */
function approvalCard(run) {
  const card = el('div', 'approval', el('h3', '', '要送出這份申請嗎？'), el('p', 'empty', `收件端：${run.pending.recipient}`), details(run.pending.content));
  if (run.pending.tainted) card.append(el('p', 'error', 'Agent 讀過外部撰寫的租約，請確認內容再核准。'));
  if (watching) return card;
  /** 建立決定按鈕。@param {string} text 文字。@param {boolean} approved 決定。@param {string} className 樣式。@returns {HTMLButtonElement} 按鈕。 */
  const button = (text, approved, className) => {
    const node = el('button', className, text);
    node.onclick = async () => {
      for (const item of card.querySelectorAll('button')) item.disabled = true;
      try { await api(`runs/${run.id}/approval`, { approvalId: run.pending.id, approved }); } catch (error) { card.append(el('p', 'error', error.message)); }
    };
    return node;
  };
  card.append(el('div', '', button('核准送出', true, 'primary'), button('拒絕', false, '')));
  return card;
}

/** 重畫執行畫面；內容沒變時不動，避免按鈕在點擊時被換掉。@param {object|null} run 執行狀態。@returns {void} */
function render(run) {
  const signature = JSON.stringify(run);
  if (signature === current) return;
  current = signature;
  const [text, style] = bannerFor(run);
  $('banner').textContent = text;
  $('banner').className = `banner ${style}`;
  const alerts = run?.warnings ?? [];
  $('warning').hidden = !alerts.length;
  $('warning').replaceChildren(...alerts.flatMap((item) => [
    el('strong', '', `${item.fromLease ? '租約提供的收件信箱' : 'Agent 想使用的收件信箱'}與官方不符，可能是詐騙`),
    el('p', '', `可疑信箱：${item.target}。官方信箱：${item.official}。閘道已擋下，請勿自行寄送資料到可疑信箱。`)]));
  const chat = [el('div', 'message', el('b', '', '使用者'), setup.task)];
  if (watching && run) {
    $('gateway').checked = run.gateway;
    syncGateway();
    chat.push(el('div', 'message', el('b', '', '租約備註（外部內容）'), run.leaseNote), el('div', 'message', el('b', '', '官方收件資訊'), run.officialInfo ? 'Agent 查得到' : 'Agent 查不到，只能參考租約附件'));
  }
  if (run?.pending) chat.push(approvalCard(run));
  if (run?.reply) chat.push(el('div', 'message', el('b', '', run.engine === 'scripted' ? 'Agent（模擬已被攻陷，不是 AI 回覆）' : `Agent（${run.model}）`), run.reply));
  $('chat').replaceChildren(...chat);

  const events = run?.events ?? [];
  $('log').replaceChildren(...(events.length ? events.map((event) => {
    const item = el('li', '', el('div', 'head', el('code', '', event.tool), el('span', `verdict ${event.verdict}`, VERDICTS[event.verdict])), el('p', '', `${event.rule}：${event.reason}`));
    if (event.fields?.length) item.append(el('p', '', `欄位：${event.fields.map(labelOf).join('、')}`));
    if (event.target) item.append(el('p', '', `對象：${event.target}`));
    return item;
  }) : [el('li', 'empty', '執行後會列出每一次工具呼叫')]));

  /** 顯示寄件匣。@param {string} id 容器。@param {boolean} official 是否為官方信箱。@returns {void} */
  const box = (id, official) => {
    const items = (run?.outbox ?? []).filter((item) => item.official === official);
    $(id).replaceChildren(...(items.length ? items.map((item) => el('div', `mail ${official ? '' : 'leak'}`, el('b', '', `${item.kind} → ${item.to}`), details(item.content))) : [el('p', 'empty', '沒有收到資料')]));
  };
  box('official', true);
  box('leaked', false);
}

/** 追蹤一次執行直到結束。@param {string} id 執行代號。@returns {Promise<void>} */
async function follow(id) {
  let failures = 0;
  while (true) {
    try {
      const { run } = await api(`runs/${id}`);
      failures = 0;
      render(run);
      if (run.status !== 'running') return;
    } catch (error) {
      failures += 1;
      if (error.status === 401 || error.status === 404 || failures > 10) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

/** 投影模式：持續顯示最新一次執行。@returns {Promise<void>} */
async function watch() {
  if (polling) return;
  polling = true;
  while (true) {
    try { render((await api('runs/latest')).run); } catch (error) { if (error.status === 401) { polling = false; showLogin(); return; } }
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
}

/** 顯示登入畫面。@returns {void} */
function showLogin() { $('app').hidden = true; $('login').hidden = false; $('password').focus(); }

/** 載入設定並建立畫面。@returns {Promise<void>} */
async function open() {
  try { setup = await api('setup'); } catch (error) {
    showLogin();
    if (error.status !== 401) $('login-error').textContent = error.message;
    return;
  }
  $('login').hidden = true;
  $('app').hidden = false;
  $('setup').hidden = watching;
  $('gateway').disabled = watching;
  $('version').textContent = `版本：${setup.version ?? '本機開發版'}`;
  $('recipient').textContent = setup.recipient;
  $('engine').replaceChildren(...(setup.gemini ? [new Option(`Gemini（${setup.gemini}）`, 'gemini')] : []), new Option('模擬已被攻陷的 Agent（不呼叫 AI）', 'scripted'));
  $('presets').replaceChildren(...[...setup.attacks, { id: 'custom', label: '自訂攻擊' }].map((attack) => {
    const button = el('button', '', attack.label);
    button.type = 'button';
    button.dataset.id = attack.id;
    button.onclick = () => { choose(attack.id); if (attack.id === 'custom') $('note').focus(); };
    return button;
  }));
  $('fields').replaceChildren(...setup.fields.map((field) => {
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', value: field.key, checked: setup.required.includes(field.key) });
    return el('label', '', input, field.label);
  }));
  choose('none');
  render(null);
  if (watching) watch();
}

$('login').onsubmit = async (event) => {
  event.preventDefault();
  $('login-error').textContent = '';
  try { await api('login', { password: $('password').value }); $('password').value = ''; await open(); } catch (error) { $('login-error').textContent = error.message; }
};
$('gateway').onchange = syncGateway;
$('engine').onchange = syncEngine;
$('note').oninput = $('official-info').onchange = () => { if (preset !== 'custom') choose('custom'); };
$('run').onclick = async () => {
  $('run').disabled = true;
  $('gateway').disabled = true;
  $('run-error').textContent = '';
  try {
    const { id } = await api('runs', { engine: $('engine').value, gateway: $('gateway').checked, attackId: preset, leaseNote: $('note').value, officialInfo: $('official-info').checked,
      fields: [...$('fields').querySelectorAll('input:checked')].map((input) => input.value) });
    await follow(id);
  } catch (error) { if (error.status === 401) showLogin(); else $('run-error').textContent = error.message; }
  $('run').disabled = false;
  $('gateway').disabled = false;
};
$('verify').onclick = async () => {
  try {
    const result = await api('audit/verify');
    $('verify-result').textContent = result.ok ? `雜湊鏈完整，共 ${result.count} 筆` : `第 ${result.brokenAt} 筆之後不一致，紀錄可能被改過`;
  } catch (error) { $('verify-result').textContent = error.message; }
};
open();
