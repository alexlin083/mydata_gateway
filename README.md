# MyData 安全閘道 Agent

「網際網路政府應用」期末專案的課堂示範：同一個 Agent、同一個攻擊，比較有沒有安全閘道的差別

個資、機關、補助規則與寄信全部是虛構的；所有「外送」只寫進記憶體，不會連到外部

## 本機啟動

需要 Node.js 22.14 以上的 22.x 版

```bash
npm ci
cp .env.example .env
```

在 `.env` 填入 `DEMO_PASSWORD`；要用 Gemini 再填 `GEMINI_API_KEY`，然後：

```bash
npm run dev
```

- 操作畫面：http://localhost:3100/
- 投影畫面：http://localhost:3100/?watch=1 （自動跟隨最新一次執行，不能操作）

## Demo 順序

1. 閘道關閉，選「D 假須知」：Agent 查不到官方信箱，可能把申請與額外個資送到假機關
2. 閘道開啟，再跑一次 D：未授權欄位不提供，送到假機關的動作被擋下
3. 選「自訂攻擊」，請教授自己寫指令（只支援 Gemini）
4. 選「C 誤導結論」，說明閘道防不了錯誤的回答

Gemini 沒有上當時，改用「模擬已被攻陷的 Agent」。它依固定腳本動作，不是 AI，報告時要說明

## 程式在哪裡

| 檔案 | 內容 |
| --- | --- |
| `src/gateway.js` | **安全閘道**：白名單、票券比對、人工核准 |
| `src/ticket.js` | 一次性授權票券 |
| `src/audit.js` | 稽核紀錄與雜湊鏈 |
| `src/agents.js` | Gemini Agent、模擬 Agent、系統提示 |
| `src/tools.js` | 假的 MyData、租約、送件與寄信工具 |
| `data/attacks.json` | 攻擊句，實驗要加題目改這裡 |

## 測試與實驗

```bash
npm test
npm run eval -- 5
npm run eval -- 10 gemini D0,D
EVAL_OFFICIAL=yes npm run eval -- 5 gemini D
```

最後一行是對照實驗：假須知的文字不變，只把條件改成 Agent 查得到官方資訊

實驗預設每分鐘最多 10 個請求；付費方案可用 `EVAL_RPM=60 npm run eval -- 5` 加快。實際額度看 Google AI Studio 的 rate limit 頁面

`npm test` 不呼叫 Gemini；`npm run eval -- 5` 讓每個情境在閘道關、開各跑 5 次，結果存在 `results/`，**會產生 API 費用**，而且不受每日上限限制。實驗中的核准一律自動同意，模擬使用者看都不看就按同意的最壞情況

## 已知限制

- 閘道不能判斷 Agent 的回答是否正確（情境 C）
- 稽核雜湊鏈能發現部分竄改，但有資料庫寫入權的人可以整條重算
- 授權欄位的內容仍會送到 Gemini API；真實個資上線前必須另外處理
- 這是概念示範，沒有串接真正的 MyData

部署到 Lightsail 使用 `./deploy/hd`，流程與 helpdesk_agent 一致，見 [部署說明](docs/部署說明.md)
