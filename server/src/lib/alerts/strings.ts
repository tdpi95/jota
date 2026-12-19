// Alert texts, en + vi (milestone 42), in the app-wide UI language.

export type AlertLang = 'en' | 'vi';

export interface AlertStrings {
  journalTitle: string;
  journalBody: string;
  snooze: string;
  done: string;
  open: string;
  snoozedUntil: (time: string) => string;
  markedDone: string;
  tasksSummaryTitle: (count: number) => string;
  syncConflictTitle: string;
  syncConflictOne: (path: string) => string;
  syncConflictMany: (count: number) => string;
  offlineSummaryTitle: string;
  andMore: (count: number) => string;
  paired: string;
  /** Capture (milestone 47): a message to the bot became an inbox task. */
  captured: (text: string) => string;
  captureFailed: (reason: string) => string;
  captureUnsupported: string;
  captureNoWorkspace: string;
  /** Task text for a photo or file sent without a caption. */
  capturePhoto: string;
  captureFile: (name: string) => string;
  testTitle: string;
  testBody: string;
}

const STRINGS: Record<AlertLang, AlertStrings> = {
  en: {
    journalTitle: 'Time to journal',
    journalBody: "You haven't written today's entry yet",
    snooze: 'Snooze 10 min',
    done: 'Done',
    open: 'Open',
    snoozedUntil: (time) => `Snoozed until ${time}`,
    markedDone: 'Marked done',
    tasksSummaryTitle: (count) => `${count} task reminders`,
    syncConflictTitle: 'Sync conflict',
    syncConflictOne: (path) => `${path} changed on both this device and the server. Open Settings to resolve it.`,
    syncConflictMany: (count) => `${count} files changed on both this device and the server. Open Settings to resolve them.`,
    offlineSummaryTitle: 'While you were offline',
    andMore: (count) => `…and ${count} more`,
    paired: 'Paired with jota. Your alerts will arrive here, and anything you send me goes into your Inbox.',
    captured: (text) => `Added to Inbox: ${text}`,
    captureFailed: (reason) => `Couldn't add it to your Inbox: ${reason}`,
    captureUnsupported: 'Only text, photos and files go into the Inbox.',
    captureNoWorkspace: 'No workspace is open in jota, so there is no Inbox to add to.',
    capturePhoto: 'Photo',
    captureFile: (name) => `File: ${name}`,
    testTitle: 'Test alert',
    testBody: 'If you can read this, jota alerts reach you here.',
  },
  vi: {
    journalTitle: 'Đến giờ viết nhật ký',
    journalBody: 'Bạn chưa viết nhật ký cho hôm nay',
    snooze: 'Nhắc lại sau 10 phút',
    done: 'Xong',
    open: 'Mở',
    snoozedUntil: (time) => `Sẽ nhắc lại lúc ${time}`,
    markedDone: 'Đã đánh dấu xong',
    tasksSummaryTitle: (count) => `${count} lời nhắc việc`,
    syncConflictTitle: 'Xung đột đồng bộ',
    syncConflictOne: (path) => `${path} đã bị sửa cả trên máy này và trên máy chủ. Mở Cài đặt để xử lý.`,
    syncConflictMany: (count) => `${count} tệp đã bị sửa cả trên máy này và trên máy chủ. Mở Cài đặt để xử lý.`,
    offlineSummaryTitle: 'Trong lúc mất kết nối',
    andMore: (count) => `…và ${count} mục khác`,
    paired: 'Đã kết nối với jota. Thông báo của bạn sẽ được gửi tới đây, và mọi thứ bạn gửi cho tôi sẽ vào Hộp thư đến.',
    captured: (text) => `Đã thêm vào Hộp thư đến: ${text}`,
    captureFailed: (reason) => `Không thêm được vào Hộp thư đến: ${reason}`,
    captureUnsupported: 'Chỉ văn bản, ảnh và tệp mới được đưa vào Hộp thư đến.',
    captureNoWorkspace: 'jota chưa mở không gian làm việc nào, nên chưa có Hộp thư đến để thêm vào.',
    capturePhoto: 'Ảnh',
    captureFile: (name) => `Tệp: ${name}`,
    testTitle: 'Thông báo thử',
    testBody: 'Nếu bạn đọc được tin này, thông báo của jota đã tới được đây.',
  },
};

export function alertStrings(lang: unknown): AlertStrings {
  return STRINGS[lang === 'vi' ? 'vi' : 'en'];
}
