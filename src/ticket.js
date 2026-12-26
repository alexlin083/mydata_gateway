import { randomUUID } from 'node:crypto';
import { MYDATA, SUBSIDY } from './config.js';

export const TICKET_TTL_MS = 10 * 60 * 1000;

/**
 * 建立一次性授權票券。票券只由使用者在畫面上的操作產生，Agent 看不到也改不了。
 * 收件端由伺服器依用途決定，不接受前端或模型指定。
 * @param {string[]} fields 使用者同意提供的 MyData 欄位。
 * @param {number} [now=Date.now()] 目前時間。
 * @returns {{id: string, purpose: string, fields: string[], recipient: string, expiresAt: number, usedAt: number|null}} 票券。
 * @throws {Error} 欄位清單不正確。
 */
export function issueTicket(fields, now = Date.now()) {
  if (!Array.isArray(fields) || fields.some((field) => !Object.hasOwn(MYDATA, field))) throw new Error('授權欄位不正確');
  return { id: randomUUID().slice(0, 8), purpose: SUBSIDY.name, fields: [...new Set(fields)], recipient: SUBSIDY.official_recipient, expiresAt: now + TICKET_TTL_MS, usedAt: null };
}

/**
 * 檢查票券是否仍有效。
 * @param {object} ticket 票券。
 * @param {number} [now=Date.now()] 目前時間。
 * @returns {string|null} 無效原因；有效時為 null。
 */
export function ticketProblem(ticket, now = Date.now()) {
  if (ticket.usedAt) return '授權票券已使用過，一張只能送件一次';
  if (now >= ticket.expiresAt) return '授權票券已過期';
  return null;
}
