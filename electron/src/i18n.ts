// Small, hand-rolled dictionary for the handful of native-OS strings the
// Electron main process itself renders (tray menu, tray tooltip, the Snooze
// button on alert notifications) — PLAN.md "Localization": these aren't part
// of the React client bundle (which uses react-i18next, `client/src/i18n/`).
// The alert texts themselves come from the server (milestone 42).
//
// The app-wide language preference lives in `~/.jota/config.json` and is
// polled over HTTP (`GET /api/preferences/language`) by alertNotifier.ts.

export type Lang = 'en' | 'vi';

export interface TrayStrings {
  tooltip: string;
  open: string;
  settings: string;
  quit: string;
}

/** Native alert notifications (milestone 42): the action button, macOS/Windows only. */
export interface AlertActionStrings {
  snooze: string;
}

const DICT: Record<Lang, TrayStrings & AlertActionStrings> = {
  en: {
    tooltip: 'Jota',
    open: 'Open Jota',
    settings: 'Settings',
    quit: 'Quit',
    snooze: 'Snooze 10 min',
  },
  vi: {
    tooltip: 'Jota',
    open: 'Mở Jota',
    settings: 'Cài đặt',
    quit: 'Thoát',
    snooze: 'Nhắc lại sau 10 phút',
  },
};

export function trayStrings(lang: Lang): TrayStrings {
  return DICT[lang];
}

export function alertActionStrings(lang: Lang): AlertActionStrings {
  return DICT[lang];
}

/** Normalizes anything unexpected (a fetch failure, an older/foreign value)
 * to 'en' rather than letting an invalid language wedge the tray/notifier. */
export function asLang(value: unknown): Lang {
  return value === 'vi' ? 'vi' : 'en';
}
