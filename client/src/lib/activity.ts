import type { ActivityItem } from '../types';

// Display helpers for the activity feed (milestone 46).

const KNOWN_CLIENTS: Record<string, string> = {
  'claude-code': 'Claude Code',
  'claude-ai': 'Claude',
  claude: 'Claude',
  'claude-desktop': 'Claude Desktop',
  chatgpt: 'ChatGPT',
  openai: 'ChatGPT',
  codex: 'Codex',
  'codex-mcp-client': 'Codex',
  cursor: 'Cursor',
  'cursor-vscode': 'Cursor',
};

/** `claude-code` → "Claude Code"; an unknown name is title-cased. */
export function clientLabel(client: string): string {
  return KNOWN_CLIENTS[client] ?? client.replace(/[-_.]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Local midnight of a YYYY-MM-DD day, as an ISO time for `since`. */
export function startOfDayIso(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toISOString();
}

/** What's left of a commit message once the action word, the target id and
 * a trailing `(project)` are taken out: `status todo→done`, `-> new-slug`. */
export function activityDetail(item: ActivityItem): string {
  let rest = item.summary.replace(/^\S+\s*/, '');
  if (item.target) rest = rest.replace(item.target.id, '');
  return rest
    .replace(/\(([a-z0-9][a-z0-9-]*)\)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Where a feed row's target opens in the app, or null (attachments). */
export function activityHref(item: ActivityItem): { to: string; state?: { highlightTaskId: string } } | null {
  const target = item.target;
  if (!target) return null;
  switch (target.kind) {
    case 'task':
      return target.projectSlug ? { to: `/projects/${encodeURIComponent(target.projectSlug)}`, state: { highlightTaskId: target.id } } : null;
    case 'project':
      return { to: `/projects/${encodeURIComponent(target.id)}` };
    case 'note':
      return { to: `/notes/${encodeURIComponent(target.id)}` };
    case 'journal':
      return { to: `/journal/${target.id.slice(0, 4)}/${target.id}` };
    case 'memory':
      return { to: `/memory?m=${encodeURIComponent(target.id)}` };
    default:
      return null;
  }
}

/** Whether Undo makes sense: not for undos themselves, sync merges, jota's
 * own initial commit, or something already undone. */
export function canUndo(item: ActivityItem): boolean {
  return !item.undoneBy && item.action !== 'revert' && item.actor !== 'sync' && item.origin !== 'system';
}
