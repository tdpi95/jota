import { useEffect, useState } from 'react';

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Completes an unambiguous shorthand: "2030" -> "20:30", "9:30" -> "09:30".
 * `final` (on blur) also resolves three digits: "930" -> "09:30" — not while
 * typing, where "203" is just on its way to "2030". Anything else is left as
 * typed. */
function complete(text: string, final: boolean): string {
  const m = (final ? /^(\d{1,2})(\d{2})$/ : /^(\d{2})(\d{2})$/).exec(text) ?? /^(\d):(\d{2})$/.exec(text);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : text;
}

/**
 * A 24-hour `hh:mm` field. A native `<input type="time">` shows 12-hour AM/PM
 * or 24-hour depending on the OS/Electron locale and can't be forced either
 * way, so this is a plain text input: typing `2030` becomes `20:30`, and
 * `onChange` only fires with a complete, valid time — a half-typed value never
 * reaches the caller, and on blur an invalid text snaps back to the last valid
 * one.
 */
export default function TimeInput({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  const [text, setText] = useState(value);

  // Follow changes made from outside; runs only when `value` changes, so a
  // half-typed value isn't clobbered.
  useEffect(() => {
    if (text !== value) setText(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  function handleText(raw: string) {
    const next = complete(raw.replace(/[^\d:]/g, ''), false);
    setText(next);
    if (TIME_RE.test(next)) onChange(next);
  }

  function handleBlur() {
    const next = complete(text, true);
    if (TIME_RE.test(next)) {
      setText(next);
      if (next !== value) onChange(next);
    } else {
      setText(value);
    }
  }

  return (
    <input
      type="text"
      inputMode="numeric"
      placeholder="hh:mm"
      maxLength={5}
      value={text}
      disabled={disabled}
      onChange={(e) => handleText(e.target.value)}
      onBlur={handleBlur}
    />
  );
}
