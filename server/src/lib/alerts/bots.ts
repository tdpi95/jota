// Bot API clients for alerts (milestone 42, PLAN.md "Alerts"). Plain HTTP,
// no SDK. Both APIs put the token in the URL path, so every error message
// that leaves this file has the token cut out.
//
// `JOTA_TELEGRAM_API` / `JOTA_ZALO_API` override the API origin, for tests
// against a fake server.

import type { AlertChannelName } from '../workspaces.js';

export class BotApiError extends Error {
  constructor(
    message: string,
    /** The API's `error_code` or HTTP status; 0 for a network failure. */
    public readonly code: number,
  ) {
    super(message);
  }

  /** A network failure or a server-side error: worth retrying later. A
   * 4xx (bad token, blocked bot, bad request) won't fix itself. */
  get retryable(): boolean {
    return this.code === 0 || this.code === 429 || this.code >= 500;
  }
}

const REQUEST_TIMEOUT_MS = 15_000;

function apiBase(channel: AlertChannelName, env: NodeJS.ProcessEnv = process.env): string {
  if (channel === 'telegram') return (env.JOTA_TELEGRAM_API || 'https://api.telegram.org').replace(/\/+$/, '');
  return (env.JOTA_ZALO_API || 'https://bot-api.zaloplatforms.com').replace(/\/+$/, '');
}

/** Cuts the token out of anything about to be logged or shown. */
export function redactToken(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join('<token>').split(encodeURIComponent(token)).join('<token>');
}

/**
 * Calls one bot API method. `timeoutMs` must exceed a long poll's own
 * `timeout`. Resolves with `result`; rejects with a `BotApiError` whose
 * message never contains the token.
 */
export async function callBot<T>(
  channel: AlertChannelName,
  token: string,
  method: string,
  body: Record<string, unknown> = {},
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const url = `${apiBase(channel)}/bot${token}/${method}`;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    const detail = e.name === 'TimeoutError' ? 'timed out' : e.name === 'AbortError' ? 'aborted' : (e.cause?.code ?? e.cause?.message ?? e.message);
    throw new BotApiError(redactToken(`${channel} ${method}: ${detail}`, token), 0);
  }
  type Envelope = { ok?: boolean; result?: T; description?: string; error_code?: number };
  const payload = (await res.json().catch(() => null)) as Envelope | null;
  if (!res.ok || !payload?.ok) {
    const code = payload?.error_code ?? res.status;
    const description = payload?.description ?? `HTTP ${res.status}`;
    throw new BotApiError(redactToken(`${channel} ${method}: ${description}`, token), code);
  }
  return payload.result as T;
}

/**
 * Downloads a file a Telegram user sent the bot (milestone 47, capture):
 * `getFile`, then the file URL. Bots can fetch files up to 20 MB. Errors
 * never contain the token.
 */
export async function downloadTelegramFile(token: string, fileId: string): Promise<{ data: Buffer; filePath: string }> {
  const file = await callBot<{ file_path?: string }>('telegram', token, 'getFile', { file_id: fileId });
  if (!file.file_path) throw new BotApiError('telegram getFile: no file path (the file may be over 20 MB)', 400);
  let res: Response;
  try {
    res = await fetch(`${apiBase('telegram')}/file/bot${token}/${file.file_path}`, { signal: AbortSignal.timeout(60_000) });
  } catch (err) {
    throw new BotApiError(redactToken(`telegram file download: ${(err as Error).message}`, token), 0);
  }
  if (!res.ok) throw new BotApiError(`telegram file download: HTTP ${res.status}`, res.status);
  return { data: Buffer.from(await res.arrayBuffer()), filePath: file.file_path };
}

// --- Messages ---

/** A button under a message. Only Telegram draws them. */
export type AlertButton = { text: string; callback: string } | { text: string; url: string };

export interface BotMessage {
  title: string;
  lines: string[];
  /** Full URL that opens jota on this alert. */
  link: string | null;
  buttons: AlertButton[];
}

/** Telegram refuses URL buttons that point at localhost or a private
 * address, so such a link goes in the text instead. */
export function isPublicHttpsUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return false;
    if (/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Zalo's markdown: backslash-escape what would otherwise format. */
function escapeZaloMarkdown(text: string): string {
  return text.replace(/([\\*_~`#>{}\[\]])/g, '\\$1');
}

const ZALO_MAX_CHARS = 2000;

/** Splits on line breaks where it can, hard-splits a line that alone is too long. */
export function splitForZalo(text: string, max = ZALO_MAX_CHARS): string[] {
  const parts: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    let rest = line;
    while (rest.length > max) {
      if (current) {
        parts.push(current);
        current = '';
      }
      parts.push(rest.slice(0, max));
      rest = rest.slice(max);
    }
    const candidate = current ? `${current}\n${rest}` : rest;
    if (candidate.length > max) {
      parts.push(current);
      current = rest;
    } else {
      current = candidate;
    }
  }
  if (current) parts.push(current);
  return parts;
}

export interface TelegramPayload {
  text: string;
  parse_mode: 'HTML';
  reply_markup?: { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> };
  link_preview_options: { is_disabled: true };
}

export function renderTelegram(message: BotMessage): TelegramPayload {
  const linkAsButton = message.link !== null && isPublicHttpsUrl(message.link);
  const textLines = [`<b>${escapeHtml(message.title)}</b>`, ...message.lines.map(escapeHtml)];
  if (message.link && !linkAsButton) textLines.push(escapeHtml(message.link));
  const row: Array<{ text: string; callback_data?: string; url?: string }> = [];
  for (const b of message.buttons) {
    if ('callback' in b) row.push({ text: b.text, callback_data: b.callback });
    else if (isPublicHttpsUrl(b.url)) row.push({ text: b.text, url: b.url });
  }
  return {
    text: textLines.join('\n'),
    parse_mode: 'HTML',
    ...(row.length > 0 ? { reply_markup: { inline_keyboard: [row] } } : {}),
    link_preview_options: { is_disabled: true },
  };
}

/** Zalo has no buttons: the link in the text opens the alert bar instead. */
export function renderZalo(message: BotMessage): string[] {
  const lines = [`**${escapeZaloMarkdown(message.title)}**`, ...message.lines.map(escapeZaloMarkdown)];
  if (message.link) lines.push(message.link);
  return splitForZalo(lines.join('\n'));
}

/** Sends one message to the paired chat. Returns Telegram's message id
 * (for editing its buttons later), or null for Zalo. */
export async function sendBotMessage(
  channel: AlertChannelName,
  token: string,
  chatId: string,
  message: BotMessage,
): Promise<number | null> {
  if (channel === 'telegram') {
    const sent = await callBot<{ message_id: number }>('telegram', token, 'sendMessage', {
      chat_id: chatId,
      ...renderTelegram(message),
    });
    return sent.message_id;
  }
  for (const part of renderZalo(message)) {
    await callBot('zalo', token, 'sendMessage', { chat_id: chatId, text: part, parse_mode: 'markdown' });
  }
  return null;
}

/** Plain text, no formatting: the pairing confirmation. */
export async function sendBotText(channel: AlertChannelName, token: string, chatId: string, text: string): Promise<void> {
  if (channel === 'telegram') {
    await callBot('telegram', token, 'sendMessage', { chat_id: chatId, text });
    return;
  }
  for (const part of splitForZalo(text)) await callBot('zalo', token, 'sendMessage', { chat_id: chatId, text: part });
}
