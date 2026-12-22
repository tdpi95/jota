import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { EVERY_PRESETS, everyLabel, isValidEvery, splitEvery } from '../lib/every';

/**
 * The task form's "Repeats" field (milestone 48): named rules, a custom one
 * typed in the same spelling the file uses, and whether the next date counts
 * from the due date or from the day it's done.
 */
export default function EveryField({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
  const { t, i18n } = useTranslation();
  const { base, fromDone } = splitEvery(value ?? '');
  const isPreset = (EVERY_PRESETS as readonly string[]).includes(base);
  const [custom, setCustom] = useState(value !== null && !isPreset);
  const emit = (rule: string, done: boolean) => onChange(rule.trim() ? `${rule}${done ? '!' : ''}` : done ? '!' : '');
  const invalid = custom && value !== null && value !== '' && !isValidEvery(value);

  return (
    <div className="form-field">
      <label htmlFor="task-every">{t('taskForm.everyLabel')}</label>
      <div className="every-field">
        <select
          id="task-every"
          className="quick-add-select"
          value={custom ? 'custom' : value === null ? '' : base}
          onChange={(e) => {
            const next = e.target.value;
            setCustom(next === 'custom');
            if (next === '') onChange(null);
            else if (next === 'custom') emit(base, fromDone);
            else emit(next, fromDone);
          }}
        >
          <option value="">{t('every.never')}</option>
          {EVERY_PRESETS.map((rule) => (
            <option key={rule} value={rule}>
              {everyLabel(rule, t, i18n.language)}
            </option>
          ))}
          <option value="custom">{t('every.custom')}</option>
        </select>
        {custom && (
          <input
            type="text"
            className="every-custom"
            aria-label={t('every.custom')}
            aria-invalid={invalid}
            placeholder="mon,thu"
            value={base}
            onChange={(e) => {
              // Not normalized while typing: "3 " must keep its space.
              const typed = e.target.value.replace(/!/g, '');
              onChange(`${typed}${fromDone ? '!' : ''}`);
            }}
          />
        )}
      </div>
      {value !== null && (
        <label className="every-from-done">
          <input type="checkbox" checked={fromDone} onChange={(e) => emit(base, e.target.checked)} />
          {t('taskForm.everyFromDone')}
        </label>
      )}
      {custom && <div className={invalid ? 'field-error' : 'reminder-field-hint'}>{t('taskForm.everyCustomHint')}</div>}
      {value !== null && !custom && <div className="reminder-field-hint">{t('taskForm.everyHint')}</div>}
    </div>
  );
}
