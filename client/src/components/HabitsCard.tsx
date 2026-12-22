import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import * as api from '../api/client';
import type { Habit } from '../types';

/**
 * The Dashboard's Habits card (milestone 48): recurring tasks tagged
 * `#habit` that are due today or done today, each with its streak and its
 * last scheduled days. Hidden when there are none. Unticking reopens the
 * task, which also takes back the next occurrence it had created.
 */
export default function HabitsCard({ date }: { date: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: ['habits', date], queryFn: () => api.getHabits(date) });

  const toggle = useMutation({
    mutationFn: (habit: Habit) => api.updateTask(habit.projectSlug, habit.taskId, { status: habit.state === 'done' ? 'todo' : 'done' }),
    onSuccess: (_result, habit) => {
      for (const key of [['habits'], ['today'], ['tasks', 'open'], ['projects'], ['project', habit.projectSlug], ['calendar'], ['wikilinks'], ['inbox']]) {
        queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });

  const habits = (data?.habits ?? []).filter((h) => h.state !== 'upcoming');
  if (habits.length === 0) return null;
  const doneCount = habits.filter((h) => h.state === 'done').length;

  return (
    <section className="dashboard-section daily-plan-card habits-card" aria-labelledby="habits-card-title">
      <div className="daily-plan-header">
        <h2 className="bucket-title daily-plan-title" id="habits-card-title">
          {t('habits.title')} <span className="inbox-card-count">{t('habits.done', { done: doneCount, total: habits.length })}</span>
        </h2>
      </div>
      <ul className="inbox-list">
        {habits.map((habit) => {
          const done = habit.state === 'done';
          const label = done ? t('links.markNotDone') : t('links.markDone');
          return (
            <li className="inbox-row" key={habit.taskId}>
              <button
                type="button"
                className={`wikilink-check st-${done ? 'done' : 'todo'}`}
                role="checkbox"
                aria-checked={done}
                aria-label={`${label}: ${habit.text}`}
                title={label}
                disabled={toggle.isPending}
                onClick={() => toggle.mutate(habit)}
              />
              <Link className="inbox-row-text" to={`/projects/${habit.projectSlug}`} state={{ highlightTaskId: habit.taskId }}>
                {habit.text}
              </Link>
              <span className="habit-days" role="img" aria-label={t('habits.recent', { done: habit.recent.filter((d) => d.state === 'done').length, total: habit.recent.length })}>
                {habit.recent.map((day) => (
                  <span key={day.date} className={`habit-day is-${day.state}`} title={`${day.date}: ${t(`habits.state.${day.state}`)}`} />
                ))}
              </span>
              <span className="habit-streak">{t('habits.streak', { count: habit.streak })}</span>
            </li>
          );
        })}
      </ul>
      {toggle.error && <p className="field-error">{toggle.error.message}</p>}
    </section>
  );
}
