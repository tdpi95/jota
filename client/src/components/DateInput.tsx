import { useEffect, useRef, useState } from 'react';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;

function isValid(text: string, withTime: boolean): boolean {
  const m = (withTime ? DATE_TIME_RE : DATE_RE).exec(text);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return false;
  return !withTime || (Number(m[4]) <= 23 && Number(m[5]) <= 59);
}

// Stored value <-> displayed text: only the date/time separator differs
// (`YYYY-MM-DDTHH:MM` in the file, `yyyy-mm-dd hh:mm` on screen).
const toText = (value: string | null) => (value ?? '').replace('T', ' ');
const toValue = (text: string) => text.replace(' ', 'T');

/**
 * A date (or, with `withTime`, date + 24h time) field that always reads and
 * writes `yyyy-mm-dd` / `yyyy-mm-dd hh:mm`. A native `<input type="date">` or
 * `datetime-local` displays in the OS/Electron locale and that can't be
 * overridden from the page, so this is a plain text input instead, with a
 * calendar button that opens the native picker (via a hidden input) for
 * point-and-click entry. `onChange` only fires with a complete, real value or
 * `null` (cleared) — a half-typed value never reaches the form's state, and
 * on blur the text snaps back to the last valid value. The value passed in
 * and out is the stored form: `YYYY-MM-DD`, or `YYYY-MM-DDTHH:MM` with time.
 */
export default function DateInput({
  value,
  onChange,
  pickerLabel,
  withTime = false,
}: {
  value: string | null;
  onChange: (next: string | null) => void;
  pickerLabel: string;
  withTime?: boolean;
}) {
  const [text, setText] = useState(toText(value));
  const pickerRef = useRef<HTMLInputElement>(null);

  // Follow changes made from outside (e.g. the reminder's "Clear" button).
  // Runs only when `value` changes, so a half-typed value isn't clobbered.
  useEffect(() => {
    const typed = text === '' ? null : isValid(text, withTime) ? toValue(text) : undefined;
    if (typed !== value) setText(toText(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  function handleText(next: string) {
    setText(next);
    if (next === '') onChange(null);
    else if (isValid(next, withTime)) onChange(toValue(next));
  }

  function handlePicked(next: string) {
    setText(toText(next));
    onChange(next || null);
  }

  return (
    <div className="date-input">
      <input
        type="text"
        inputMode="numeric"
        placeholder={withTime ? 'yyyy-mm-dd hh:mm' : 'yyyy-mm-dd'}
        maxLength={withTime ? 16 : 10}
        value={text}
        onChange={(e) => handleText(e.target.value)}
        onBlur={() => setText(toText(value))}
      />
      <button
        type="button"
        className="date-input-picker-btn"
        title={pickerLabel}
        aria-label={pickerLabel}
        onClick={() => pickerRef.current?.showPicker()}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <path d="M16 2v4M8 2v4M3 10h18" />
        </svg>
      </button>
      <input
        ref={pickerRef}
        type={withTime ? 'datetime-local' : 'date'}
        className="date-input-native"
        tabIndex={-1}
        aria-hidden="true"
        value={value ?? ''}
        onChange={(e) => handlePicked(e.target.value)}
      />
    </div>
  );
}
