// The alert bot connection (milestone 42, PLAN.md "Alerts"): connecting a
// Telegram or Zalo bot, pairing it with your own chat, and receiving what
// comes back — Telegram's Snooze/Done presses (long polling, or a webhook
// behind the reverse proxy) and the pairing code. Zalo is send-only: it
// polls just long enough to learn the chat id, then stops.
//
// The token and chat id live in JOTA_HOME's config (`alertBot`), are never
// returned to the browser, and are cut out of every logged message.

import crypto from 'node:crypto';
import path from 'node:path';

import { BotApiError, callBot, downloadTelegramFile, isPublicHttpsUrl, redactToken, sendBotText } from '../lib/alerts/bots.js';
import { alertStrings } from '../lib/alerts/strings.js';
import { currentContext, runAsUser, userKey } from '../lib/context.js';
import { getJotaMode, getPublicUrl } from '../lib/jotaHome.js';
import { forEachUser, listActiveUserIds } from '../lib/users.js';
import { readRegistry, writeRegistry, type AlertBotConfig, type AlertChannelName } from '../lib/workspaces.js';
import { someOtherAccount } from './accounts.js';
import { AlertServiceError, completeAlert, snoozeAlert } from './alerts.js';
import { saveAttachment } from './attachments.js';
import { captureToInbox, captureToTask } from './inbox.js';
import { getActiveWorkspace, getLanguagePreference } from './workspaces.js';

/** Commit origin of a capture from the bot: it's the user writing, so the
 * activity feed shows it as "You". */
const CAPTURE_ORIGIN = 'telegram';

const PAIRING_MINUTES = 30;
const LONG_POLL_SECONDS = 25;
const TELEGRAM_UPDATES = ['message', 'callback_query'];
export const TELEGRAM_WEBHOOK_PATH = '/bot/telegram';

function readBot(homeDir?: string): AlertBotConfig | null {
  return readRegistry(homeDir).alertBot ?? null;
}

function writeBot(bot: AlertBotConfig | null, homeDir?: string): void {
  const registry = readRegistry(homeDir);
  if (bot) registry.alertBot = bot;
  else delete registry.alertBot;
  writeRegistry(registry, homeDir);
}

function pairingActive(bot: AlertBotConfig, nowMs = Date.now()): boolean {
  return !bot.chatId && bot.pairingCode !== null && bot.pairingExpiresAt !== null && Date.parse(bot.pairingExpiresAt) > nowMs;
}

function newPairingCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

/** `JOTA_PUBLIC_URL` when it's a public HTTPS URL Telegram will call. On a
 * server with accounts each has its own path, so an update finds its user. */
function webhookUrl(): string | null {
  const base = getPublicUrl();
  const { userId } = currentContext();
  return base && isPublicHttpsUrl(base) ? `${base}${TELEGRAM_WEBHOOK_PATH}${userId ? `/${userId}` : ''}` : null;
}

// --- Status ---

export interface AlertBotStatus {
  channel: AlertChannelName | null;
  botName: string | null;
  paired: boolean;
  /** While pairing: the code to send, and for Telegram a link that sends it. */
  pairing: { code: string; expiresAt: string; link: string | null } | null;
  telegramMode: 'polling' | 'webhook';
  /** Webhook mode can be turned on: `JOTA_PUBLIC_URL` is a public HTTPS URL. */
  webhookAvailable: boolean;
  webhookUrl: string | null;
  /** Webhook mode: Telegram's own view (`getWebhookInfo`). */
  webhookInfo: { pendingUpdates: number; lastError: string | null; lastErrorAt: string | null } | null;
  /** Polling: the last error talking to the bot API, if the last try failed. */
  lastError: string | null;
}

/** What receiving keeps in memory, per user: each has their own bot. */
interface ReceiverState {
  /** Bumped to retire the running loop. */
  generation: number;
  inFlight: AbortController | null;
  telegramOffset: number;
  lastError: string | null;
  /** Telegram update ids already handled, so a press that arrives twice
   * (once by polling, again by webhook while switching) acts once. */
  handled: Set<number>;
}

const receivers = new Map<string, ReceiverState>();

function receiver(homeDir?: string): ReceiverState {
  const key = userKey(homeDir);
  let state = receivers.get(key);
  if (!state) {
    state = { generation: 0, inFlight: null, telegramOffset: 0, lastError: null, handled: new Set() };
    receivers.set(key, state);
  }
  return state;
}

/** `GET /api/alerts/bot`. */
export async function getAlertBotStatus(homeDir?: string): Promise<AlertBotStatus> {
  const bot = readBot(homeDir);
  const status: AlertBotStatus = {
    channel: bot?.channel ?? null,
    botName: bot?.botName ?? null,
    paired: Boolean(bot?.chatId),
    pairing: null,
    telegramMode: bot?.telegramMode ?? 'polling',
    webhookAvailable: webhookUrl() !== null,
    webhookUrl: webhookUrl(),
    webhookInfo: null,
    lastError: receiver(homeDir).lastError,
  };
  if (bot && pairingActive(bot)) {
    status.pairing = {
      code: bot.pairingCode!,
      expiresAt: bot.pairingExpiresAt!,
      link: bot.channel === 'telegram' && bot.botName ? `https://t.me/${bot.botName}?start=${bot.pairingCode}` : null,
    };
  }
  if (bot?.channel === 'telegram' && bot.telegramMode === 'webhook') {
    try {
      const info = await callBot<{ pending_update_count?: number; last_error_message?: string; last_error_date?: number }>(
        'telegram',
        bot.token,
        'getWebhookInfo',
        {},
        { timeoutMs: 5000 },
      );
      status.webhookInfo = {
        pendingUpdates: info.pending_update_count ?? 0,
        lastError: info.last_error_message ?? null,
        lastErrorAt: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null,
      };
    } catch (err) {
      status.lastError = (err as Error).message;
    }
  }
  return status;
}

// --- Connecting and pairing ---

/** Server mode: one account per bot. Only one reader gets a bot's messages,
 * so a second one could receive the first's. Compared by the bot's number,
 * which stays the same when its token is renewed. */
function assertBotUnused(channel: AlertChannelName, token: string): void {
  if (getJotaMode() !== 'server') return;
  const number = token.split(':')[0];
  const taken = someOtherAccount(() => {
    const other = readBot();
    return other?.channel === channel && other.token.split(':')[0] === number;
  });
  if (taken) throw new AlertServiceError('this bot is already connected to another account; create your own bot', 409);
}

/** `PUT /api/alerts/bot`: checks the token with `getMe`, saves it, and
 * starts pairing. Replaces any bot connected before. */
export async function connectAlertBot(channel: unknown, token: unknown, homeDir?: string): Promise<AlertBotStatus> {
  if (channel !== 'telegram' && channel !== 'zalo') throw new AlertServiceError('channel must be telegram or zalo', 400);
  if (typeof token !== 'string' || !/^\d+:[\w-]+$/.test(token.trim())) {
    throw new AlertServiceError('that doesn\'t look like a bot token (it has the form 123456:abc-XYZ)', 400);
  }
  const cleanToken = token.trim();
  let botName: string | null;
  try {
    const me = await callBot<{ username?: string; account_name?: string; display_name?: string }>(channel, cleanToken, 'getMe');
    botName = me.username ?? me.account_name ?? me.display_name ?? null;
  } catch (err) {
    const e = err as BotApiError;
    if (e instanceof BotApiError && (e.code === 401 || e.code === 404)) throw new AlertServiceError('the bot API refused this token', 400);
    throw new AlertServiceError(`couldn't reach the bot API: ${e.message}`, 502);
  }

  assertBotUnused(channel, cleanToken);
  await disconnectAlertBot(homeDir);
  // A bot with a webhook set elsewhere refuses getUpdates: clear it. Keep
  // its pending updates; the pairing message may be among them.
  try {
    await callBot(channel, cleanToken, 'deleteWebhook');
  } catch {
    /* best effort */
  }
  assertBotUnused(channel, cleanToken); // again: the calls above took a while
  writeBot(
    {
      channel,
      token: cleanToken,
      botName,
      chatId: null,
      pairingCode: newPairingCode(),
      pairingExpiresAt: new Date(Date.now() + PAIRING_MINUTES * 60_000).toISOString(),
      telegramMode: 'polling',
      webhookSecret: null,
    },
    homeDir,
  );
  restartReceiver(homeDir);
  return getAlertBotStatus(homeDir);
}

/** `POST /api/alerts/bot/pairing`: a fresh code, e.g. after the old one
 * expired, or to move alerts to another chat. */
export async function restartPairing(homeDir?: string): Promise<AlertBotStatus> {
  const bot = readBot(homeDir);
  if (!bot) throw new AlertServiceError('no bot is connected', 409);
  bot.chatId = null;
  bot.pairingCode = newPairingCode();
  bot.pairingExpiresAt = new Date(Date.now() + PAIRING_MINUTES * 60_000).toISOString();
  writeBot(bot, homeDir);
  restartReceiver(homeDir);
  return getAlertBotStatus(homeDir);
}

/** `DELETE /api/alerts/bot`. */
export async function disconnectAlertBot(homeDir?: string): Promise<void> {
  const bot = readBot(homeDir);
  const state = receiver(homeDir);
  stopReceiver(state);
  if (!bot) return;
  if (bot.channel === 'telegram' && bot.telegramMode === 'webhook') {
    try {
      await callBot('telegram', bot.token, 'deleteWebhook');
    } catch (err) {
      console.error(`[alert-bot] deleteWebhook failed: ${(err as Error).message}`);
    }
  }
  writeBot(null, homeDir);
  state.lastError = null;
  // Another bot numbers its updates separately.
  state.telegramOffset = 0;
  state.handled.clear();
}

/** The text a pairing message carries: the bare code, or Telegram's
 * `/start <code>` from the t.me link. */
function codeIn(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const match = text.trim().match(/^(?:\/start\s+)?(\d{6})$/);
  return match ? match[1] : null;
}

async function tryPair(chatId: string, text: unknown, homeDir?: string): Promise<boolean> {
  const bot = readBot(homeDir);
  if (!bot || !pairingActive(bot)) return false;
  const code = codeIn(text);
  if (!code || !crypto.timingSafeEqual(Buffer.from(code), Buffer.from(bot.pairingCode!))) return false;
  bot.chatId = chatId;
  bot.pairingCode = null;
  bot.pairingExpiresAt = null;
  writeBot(bot, homeDir);
  console.log(`[alert-bot] paired with a ${bot.channel} chat`);
  try {
    await sendBotText(bot.channel, bot.token, chatId, alertStrings(getLanguagePreference(homeDir)).paired);
  } catch (err) {
    console.error(`[alert-bot] pairing confirmation failed: ${(err as Error).message}`);
  }
  return true;
}

// --- Handling updates ---

function firstTime({ handled }: ReceiverState, updateId: number): boolean {
  if (handled.has(updateId)) return false;
  handled.add(updateId);
  if (handled.size > 500) handled.delete(handled.values().next().value!);
  return true;
}

interface TelegramPhotoSize {
  file_id: string;
  file_size?: number;
  width?: number;
  height?: number;
}

interface TelegramMessage {
  chat?: { id?: number | string };
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: { file_id: string; file_name?: string; mime_type?: string };
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: { id: string; data?: string; message?: { chat?: { id?: number | string } } };
}

export async function handleTelegramUpdate(update: TelegramUpdate, homeDir?: string): Promise<void> {
  if (typeof update?.update_id !== 'number' || !firstTime(receiver(homeDir), update.update_id)) return;
  const bot = readBot(homeDir);
  if (!bot || bot.channel !== 'telegram') return;

  if (update.message?.chat?.id !== undefined) {
    const chatId = String(update.message.chat.id);
    if (!bot.chatId) await tryPair(chatId, update.message.text, homeDir);
    // Only the paired chat can capture; any other chat is ignored.
    else if (chatId === bot.chatId) await captureMessage(bot, update.message, homeDir);
    return;
  }

  const query = update.callback_query;
  if (!query) return;
  const fromChat = query.message?.chat?.id !== undefined ? String(query.message.chat.id) : null;
  if (!bot.chatId || fromChat !== bot.chatId) return; // not our chat: ignore
  const strings = alertStrings(getLanguagePreference(homeDir));
  let answer: string;
  const match = typeof query.data === 'string' ? query.data.match(/^([sd]):([\w-]+)$/) : null;
  try {
    if (!match) return;
    if (match[1] === 's') answer = strings.snoozedUntil((await snoozeAlert(match[2], homeDir)).until);
    else {
      await completeAlert(match[2], homeDir);
      answer = strings.markedDone;
    }
  } catch (err) {
    answer = (err as Error).message;
  }
  try {
    await callBot('telegram', bot.token, 'answerCallbackQuery', { callback_query_id: query.id, text: answer });
  } catch (err) {
    console.error(`[alert-bot] answerCallbackQuery failed: ${(err as Error).message}`);
  }
}

/**
 * A message from the paired Telegram chat becomes an inbox task in the
 * workspace jota has open (milestone 47): the first line is the task, the
 * rest its description; a photo or file is saved as a task attachment and
 * embedded in the description. Commands (`/start` …) are ignored. The bot
 * replies with what it added, or why it couldn't.
 */
async function captureMessage(bot: AlertBotConfig, message: TelegramMessage, homeDir?: string): Promise<void> {
  const strings = alertStrings(getLanguagePreference(homeDir));
  const text = message.text ?? message.caption ?? '';
  if (message.text?.trim().startsWith('/')) return;
  const photo = message.photo?.length ? [...message.photo].sort((a, b) => (b.file_size ?? 0) - (a.file_size ?? 0))[0] : null;
  const document = message.document ?? null;

  let reply: string;
  const workspace = getActiveWorkspace(homeDir);
  if (!text.trim() && !photo && !document) reply = strings.captureUnsupported;
  else if (!workspace) reply = strings.captureNoWorkspace;
  else {
    try {
      const embeds: string[] = [];
      let fallback = strings.capturePhoto;
      if (photo || document) {
        const fileId = (photo ?? document)!.file_id;
        const { data, filePath } = await downloadTelegramFile(bot.token, fileId);
        const original = document?.file_name || path.basename(filePath) || 'telegram-file';
        const saved = saveAttachment(workspace.path, 'tasks', original, data, CAPTURE_ORIGIN);
        const isImage = Boolean(photo) || /^image\//.test(document?.mime_type ?? '');
        const dest = `<../attachments/tasks/${saved.filename}>`;
        embeds.push(isImage ? `![${saved.filename}](${dest})` : `[${saved.filename}](${dest})`);
        if (!photo) fallback = strings.captureFile(original);
      }
      const task = captureToInbox(workspace.path, captureToTask(text, embeds, fallback), CAPTURE_ORIGIN);
      reply = strings.captured(task.text);
    } catch (err) {
      reply = strings.captureFailed(redactToken((err as Error).message, bot.token));
      console.error(`[alert-bot] capture failed: ${redactToken((err as Error).message, bot.token)}`);
    }
  }
  try {
    await sendBotText(bot.channel, bot.token, bot.chatId!, reply);
  } catch (err) {
    console.error(`[alert-bot] capture reply failed: ${(err as Error).message}`);
  }
}

interface ZaloUpdate {
  event_name?: string;
  message?: { chat?: { id?: string }; text?: string };
}

export async function handleZaloUpdate(update: ZaloUpdate, homeDir?: string): Promise<void> {
  const bot = readBot(homeDir);
  if (!bot || bot.channel !== 'zalo' || bot.chatId) return;
  if (update?.event_name !== 'message.text.received' || !update.message?.chat?.id) return;
  await tryPair(String(update.message.chat.id), update.message.text, homeDir);
}

// --- Receiving: long polling ---

function stopReceiver(state: ReceiverState): void {
  state.generation += 1;
  state.inFlight?.abort();
  state.inFlight = null;
}

/** (Re)starts the receive loop for the current config. Polls only while
 * there's something to receive: Telegram in polling mode, paired or
 * pairing; Zalo only while pairing. */
export function restartReceiver(homeDir?: string): void {
  const state = receiver(homeDir);
  stopReceiver(state);
  // A clean context: this is often called from a request, and the loop must
  // not stay tied to the workspace that request's window was on.
  runAsUser(currentContext().userId, () => void receiveLoop(state, state.generation, homeDir));
}

/** A stopped loop may still be asleep; it exits when it wakes. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}

async function receiveLoop(state: ReceiverState, gen: number, homeDir?: string): Promise<void> {
  let backoff = 5_000;
  while (gen === state.generation) {
    // Disabled meanwhile, perhaps by `jota users` in another process.
    if (homeDir === undefined && !listActiveUserIds().includes(currentContext().userId)) return;
    const bot = readBot(homeDir);
    if (!bot) return;
    const wanted =
      bot.channel === 'telegram' ? bot.telegramMode === 'polling' && (Boolean(bot.chatId) || pairingActive(bot)) : pairingActive(bot);
    if (!wanted) return;

    const controller = new AbortController();
    state.inFlight = controller;
    try {
      if (bot.channel === 'telegram') {
        const updates = await callBot<TelegramUpdate[]>(
          'telegram',
          bot.token,
          'getUpdates',
          { offset: state.telegramOffset || undefined, timeout: LONG_POLL_SECONDS, allowed_updates: TELEGRAM_UPDATES },
          { timeoutMs: (LONG_POLL_SECONDS + 10) * 1000, signal: controller.signal },
        );
        if (gen !== state.generation) return; // switched mode meanwhile: the next owner re-reads them
        for (const update of updates) {
          await handleTelegramUpdate(update, homeDir);
          state.telegramOffset = Math.max(state.telegramOffset, update.update_id + 1);
        }
      } else {
        // Zalo's sample returns one update object; accept an array too.
        const result = await callBot<ZaloUpdate | ZaloUpdate[] | null>(
          'zalo',
          bot.token,
          'getUpdates',
          { timeout: LONG_POLL_SECONDS },
          { timeoutMs: (LONG_POLL_SECONDS + 10) * 1000, signal: controller.signal },
        );
        if (gen !== state.generation) return;
        for (const update of Array.isArray(result) ? result : result ? [result] : []) await handleZaloUpdate(update, homeDir);
      }
      state.lastError = null;
      backoff = 5_000;
    } catch (err) {
      if (gen !== state.generation) return;
      const e = err as BotApiError;
      // Zalo answers an empty long poll with 408: that's just "nothing yet".
      if (bot.channel === 'zalo' && e instanceof BotApiError && e.code === 408) {
        await sleep(1_000);
        continue;
      }
      state.lastError = redactToken(e.message, bot.token);
      console.error(`[alert-bot] receiving failed: ${state.lastError}`);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 60_000);
    } finally {
      if (state.inFlight === controller) state.inFlight = null;
    }
  }
}

// --- Receiving: Telegram webhook ---

/**
 * `PUT /api/alerts/bot/telegram-mode`. Switching never loses a press:
 * Telegram keeps updates until they're confirmed, polling confirms only
 * what it handled before switching to the webhook, and `deleteWebhook`
 * keeps what's pending so polling picks it up.
 */
export async function setTelegramMode(mode: unknown, homeDir?: string): Promise<AlertBotStatus> {
  if (mode !== 'polling' && mode !== 'webhook') throw new AlertServiceError('mode must be polling or webhook', 400);
  const bot = readBot(homeDir);
  if (!bot || bot.channel !== 'telegram') throw new AlertServiceError('no Telegram bot is connected', 409);
  if (bot.telegramMode === mode) return getAlertBotStatus(homeDir);

  if (mode === 'webhook') {
    const url = webhookUrl();
    if (!url) throw new AlertServiceError('webhook mode needs JOTA_PUBLIC_URL set to this server\'s public https:// address', 409);
    const state = receiver(homeDir);
    stopReceiver(state);
    // Confirm what polling already handled, and handle anything that came
    // in since, so the webhook doesn't get it again.
    for (let i = 0; i < 5; i++) {
      const updates = await callBot<TelegramUpdate[]>('telegram', bot.token, 'getUpdates', {
        offset: state.telegramOffset || undefined,
        timeout: 0,
        allowed_updates: TELEGRAM_UPDATES,
      });
      if (updates.length === 0) break;
      for (const update of updates) {
        await handleTelegramUpdate(update, homeDir);
        state.telegramOffset = Math.max(state.telegramOffset, update.update_id + 1);
      }
    }
    if (state.telegramOffset) await callBot('telegram', bot.token, 'getUpdates', { offset: state.telegramOffset, timeout: 0, limit: 1 });
    const secret = crypto.randomBytes(24).toString('base64url');
    try {
      await callBot('telegram', bot.token, 'setWebhook', { url, secret_token: secret, allowed_updates: TELEGRAM_UPDATES });
    } catch (err) {
      restartReceiver(homeDir); // stay on polling
      throw new AlertServiceError(`Telegram refused the webhook: ${(err as Error).message}`, 502);
    }
    bot.telegramMode = 'webhook';
    bot.webhookSecret = secret;
    writeBot(bot, homeDir);
    return getAlertBotStatus(homeDir);
  }

  try {
    await callBot('telegram', bot.token, 'deleteWebhook', { drop_pending_updates: false });
  } catch (err) {
    throw new AlertServiceError(`Telegram refused to remove the webhook: ${(err as Error).message}`, 502);
  }
  bot.telegramMode = 'polling';
  bot.webhookSecret = null;
  writeBot(bot, homeDir);
  restartReceiver(homeDir);
  return getAlertBotStatus(homeDir);
}

/**
 * `POST /bot/telegram`: skips the login check and the local-request guard,
 * and is authenticated by Telegram's secret header instead (constant-time
 * compare). Returns the status code to answer with right away; the update
 * itself is handled after the response.
 */
export function acceptTelegramWebhook(secretHeader: unknown, body: unknown, homeDir?: string): number {
  const bot = readBot(homeDir);
  if (!bot || bot.channel !== 'telegram' || bot.telegramMode !== 'webhook' || !bot.webhookSecret) return 403;
  if (typeof secretHeader !== 'string') return 403;
  const given = Buffer.from(secretHeader);
  const expected = Buffer.from(bot.webhookSecret);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return 403;
  setImmediate(() => {
    handleTelegramUpdate(body as TelegramUpdate, homeDir).catch((err) =>
      console.error(`[alert-bot] webhook update failed: ${(err as Error).message}`),
    );
  });
  return 200;
}

/** The webhook of one account (`/bot/telegram/<user id>`), or of local mode
 * (`/bot/telegram`). An unknown account answers like a wrong secret. */
export function acceptTelegramWebhookFor(userId: string | null, secretHeader: unknown, body: unknown): number {
  if ((getJotaMode() === 'server') !== (userId !== null) || !listActiveUserIds().includes(userId)) return 403;
  return runAsUser(userId, () => acceptTelegramWebhook(secretHeader, body));
}

/** Starts receiving for every bot configured; returns a function that stops
 * them all. */
export function startAlertBot(homeDir?: string): () => void {
  void forEachUser('alert-bot', homeDir, () => restartReceiver(homeDir));
  return stopAllReceivers;
}

/** Stops the current user's bot (their account was disabled or deleted). */
export function stopAlertBot(): void {
  stopReceiver(receiver());
}

function stopAllReceivers(): void {
  for (const state of receivers.values()) stopReceiver(state);
}

/** Test-only. */
export function resetAlertBotState(): void {
  stopAllReceivers();
  receivers.clear();
}
