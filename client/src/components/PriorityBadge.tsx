import { useTranslation } from 'react-i18next';

import type { TaskPriority } from '../types';

/** Read-only badge showing a task's priority (high/medium/low), colored per
 * level. Renders nothing for a task with no priority, same as `DueDateBadge`
 * with no due date. */
export default function PriorityBadge({ priority }: { priority: TaskPriority | null }) {
  const { t } = useTranslation();
  if (!priority) return null;
  return <span className={`priority-badge ${priority}`}>{t(`priority.${priority}`)}</span>;
}
