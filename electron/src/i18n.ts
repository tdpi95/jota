// Small, hand-rolled dictionary for the handful of native-OS strings the
// Electron main process itself renders (tray menu, tray tooltip, the daily-
// reminder, task-reminder and sync-conflict notifications) — PLAN.md "Localization": these aren't part of the
// React client bundle (which uses react-i18next, `client/src/i18n/`) and
// don't need a full i18n library for four strings.
//
// The app-wide language preference lives in `~/.jota/config.json`
// (`services/workspaces.ts`'s `getLanguagePreference`/`setLanguagePreference`,
// exposed over HTTP as `GET/PUT /api/preferences/language`) and is polled
// from here the same way `reminder.ts` already polls the active workspace's
// reminder fields — no preload/IPC bridge needed, since nothing here touches
// an OS-level API the way launch-at-login does.

export type Lang = 'en' | 'vi';

export interface TrayStrings {
  tooltip: string;
  open: string;
  settings: string;
  quit: string;
}

export interface ReminderStrings {
  title: string;
  body: string;
}

export interface TaskReminderStrings {
  /** Notification action button (macOS/Windows only). */
  snooze: string;
  /** Title of the single summary notification shown when many task
   * reminders come due at once (e.g. after waking from sleep). */
  manyTitle: string;
  manyBody: (count: number) => string;
}

/** Auto sync (PLAN.md "Auto sync"): shown when a run finds new conflicts. */
export interface SyncConflictStrings {
  title: string;
  oneBody: (path: string) => string;
  manyBody: (count: number) => string;
}

interface SyncConflictDict {
  syncConflictTitle: string;
  syncConflictOneBody: (path: string) => string;
  syncConflictManyBody: (count: number) => string;
}

const DICT: Record<Lang, TrayStrings & ReminderStrings & TaskReminderStrings & SyncConflictDict> = {
  en: {
    tooltip: 'Jota',
    open: 'Open Jota',
    settings: 'Settings',
    quit: 'Quit',
    title: 'Time to journal',
    body: "You haven't written today's entry yet",
    snooze: 'Snooze 10 min',
    manyTitle: 'Task reminders',
    manyBody: (count) => `${count} tasks are due for a reminder`,
    syncConflictTitle: 'Sync conflict',
    syncConflictOneBody: (path) => `${path} changed on both this device and the server. Open Settings to resolve it.`,
    syncConflictManyBody: (count) => `${count} files changed on both this device and the server. Open Settings to resolve them.`,
  },
  vi: {
    tooltip: 'Jota',
    open: 'Mở Jota',
    settings: 'Cài đặt',
    quit: 'Thoát',
    title: 'Đến giờ viết nhật ký',
    body: 'Bạn chưa viết nhật ký cho hôm nay',
    snooze: 'Nhắc lại sau 10 phút',
    manyTitle: 'Nhắc việc',
    manyBody: (count) => `Có ${count} việc cần nhắc`,
    syncConflictTitle: 'Xung đột đồng bộ',
    syncConflictOneBody: (path) => `${path} đã bị sửa cả trên máy này và trên máy chủ. Mở Cài đặt để xử lý.`,
    syncConflictManyBody: (count) => `${count} tệp đã bị sửa cả trên máy này và trên máy chủ. Mở Cài đặt để xử lý.`,
  },
};

export function trayStrings(lang: Lang): TrayStrings {
  return DICT[lang];
}

export function reminderStrings(lang: Lang): ReminderStrings {
  return DICT[lang];
}

export function taskReminderStrings(lang: Lang): TaskReminderStrings {
  return DICT[lang];
}

export function syncConflictStrings(lang: Lang): SyncConflictStrings {
  const d = DICT[lang];
  return { title: d.syncConflictTitle, oneBody: d.syncConflictOneBody, manyBody: d.syncConflictManyBody };
}

/** Normalizes anything unexpected (a fetch failure, an older/foreign value)
 * to 'en' rather than letting an invalid language wedge the tray/notifier. */
export function asLang(value: unknown): Lang {
  return value === 'vi' ? 'vi' : 'en';
}
