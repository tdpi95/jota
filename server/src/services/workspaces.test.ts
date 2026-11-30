import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getIndexStatus } from '../lib/index/reindex.js';
import { readRegistry, writeRegistry } from '../lib/workspaces.js';
import {
  addWorkspace,
  clearSyncProvider,
  getAccentPalettePreference,
  getActiveWorkspace,
  getAutosaveIntervalPreference,
  getCalendarGranularityPreference,
  getCalendarModePreference,
  getDashboardGroupFilterPreference,
  getDailyQuotePreference,
  getDashboardPinnedOpenPreference,
  getProjectSortByPriorityPreference,
  getLanguagePreference,
  getLaunchAtLoginPreference,
  getNoteViewModePreference,
  getPinnedNotesPreference,
  getTabsPreference,
  getPinnedProjectsPreference,
  getReminderSettings,
  getThemePreference,
  listWorkspaces,
  markReminderFired,
  openWorkspace,
  removeWorkspace,
  renameWorkspace,
  setAccentPalettePreference,
  setAutosaveIntervalPreference,
  setCalendarGranularityPreference,
  setCalendarModePreference,
  setDashboardGroupFilterPreference,
  setDailyQuotePreference,
  setDashboardPinnedOpenPreference,
  setProjectSortByPriorityPreference,
  setLanguagePreference,
  setNoteViewModePreference,
  setPinnedNotesPreference,
  setTabsPreference,
  setPinnedProjectsPreference,
  setLaunchAtLoginPreference,
  setReminderSettings,
  setThemePreference,
} from './workspaces.js';

// Every test gets its own scratch $HOME so ~/.jota/config.json never touches
// the real one, mirroring PLAN.md milestone 2's verify step: register two
// scratch folders, switch between them, confirm isolation and that removing
// a workspace never touches its folder.
function scratchDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('add registers a workspace, scaffolds its dirs, and activates it', () => {
  const homeDir = scratchDir('jota-home-');
  const vaultA = scratchDir('jota-vault-a-');

  const entry = addWorkspace({ path: vaultA, name: 'Vault A' }, homeDir);

  assert.equal(entry.path, path.resolve(vaultA));
  assert.equal(entry.name, 'Vault A');
  assert.equal(getActiveWorkspace(homeDir)?.id, entry.id);
  assert.deepEqual(listWorkspaces(homeDir).map((w) => w.id), [entry.id]);

  for (const dir of ['projects', 'journal', path.join('.jota', 'cache'), path.join('.jota', 'backups'), '.git']) {
    assert.ok(fs.existsSync(path.join(vaultA, dir)), `expected ${dir} to be scaffolded`);
  }
  const gitignore = fs.readFileSync(path.join(vaultA, '.gitignore'), 'utf8');
  assert.match(gitignore, /^\.jota\/$/m);
});

test('switching between two workspaces keeps each scoped to its own folder', () => {
  const homeDir = scratchDir('jota-home-');
  const vaultA = scratchDir('jota-vault-a-');
  const vaultB = scratchDir('jota-vault-b-');

  const a = addWorkspace({ path: vaultA }, homeDir);
  const b = addWorkspace({ path: vaultB }, homeDir);

  // Adding B made it active; opening A should switch back.
  assert.equal(getActiveWorkspace(homeDir)?.id, b.id);
  openWorkspace(a.id, homeDir);
  assert.equal(getActiveWorkspace(homeDir)?.id, a.id);

  const registered = listWorkspaces(homeDir);
  assert.equal(registered.length, 2);
  assert.notEqual(registered[0]?.path, registered[1]?.path);
});

test('re-adding an already-registered path adopts it instead of duplicating', () => {
  const homeDir = scratchDir('jota-home-');
  const vaultA = scratchDir('jota-vault-a-');

  const first = addWorkspace({ path: vaultA }, homeDir);
  const second = addWorkspace({ path: vaultA }, homeDir);

  assert.equal(first.id, second.id);
  assert.equal(listWorkspaces(homeDir).length, 1);
});

test('removing a workspace un-registers it without touching its folder', () => {
  const homeDir = scratchDir('jota-home-');
  const vaultA = scratchDir('jota-vault-a-');

  const entry = addWorkspace({ path: vaultA }, homeDir);
  fs.writeFileSync(path.join(vaultA, 'projects', 'keep-me.md'), '# still here\n', 'utf8');
  removeWorkspace(entry.id, homeDir);

  assert.deepEqual(listWorkspaces(homeDir), []);
  assert.equal(getActiveWorkspace(homeDir), null);
  assert.ok(fs.existsSync(path.join(vaultA, 'projects', 'keep-me.md')), 'folder/content must survive removal');
});

test('opening a workspace whose .jota dir was deleted self-heals it', () => {
  const homeDir = scratchDir('jota-home-');
  const vaultA = scratchDir('jota-vault-a-');

  const entry = addWorkspace({ path: vaultA }, homeDir);
  fs.rmSync(path.join(vaultA, '.jota'), { recursive: true, force: true });
  assert.ok(!fs.existsSync(path.join(vaultA, '.jota')));

  openWorkspace(entry.id, homeDir);
  assert.ok(fs.existsSync(path.join(vaultA, '.jota', 'cache')));
});

const EXTERNAL_PROJECT_MD = `---
name: External
created: '2026-01-01'
archived: false
description: ''
color: '#4f86f7'
---
`;

// Regression coverage for a real bug: search returned nothing for content
// that genuinely existed, because a workspace already open (or a folder
// with existing, never-yet-indexed content) had nothing trigger
// `reconcileWorkspace` for it — that used to only ever run from a mutating
// write (create/update/delete a task/note/journal entry), never from
// opening/adding a workspace, despite PLAN.md documenting reconciliation as
// running "whenever a workspace is opened, not just process boot".

test('adding a brand-new workspace over an existing folder with content indexes it immediately, not just on the next write', () => {
  const homeDir = scratchDir('jota-home-');
  const vaultA = scratchDir('jota-vault-a-');
  fs.mkdirSync(path.join(vaultA, 'projects'), { recursive: true });
  // Written directly to disk — never through any service write path, same
  // as a folder of pre-existing notes someone points jota at, or a hand
  // edit made before the workspace was ever registered.
  fs.writeFileSync(path.join(vaultA, 'projects', 'external.md'), EXTERNAL_PROJECT_MD, 'utf8');

  addWorkspace({ path: vaultA }, homeDir);

  assert.equal(getIndexStatus(vaultA).projectCount, 1);
});

test('opening an already-registered workspace picks up a file dropped onto disk since it was last indexed', () => {
  const homeDir = scratchDir('jota-home-');
  const vaultA = scratchDir('jota-vault-a-');
  const vaultB = scratchDir('jota-vault-b-');

  const a = addWorkspace({ path: vaultA }, homeDir);
  addWorkspace({ path: vaultB }, homeDir); // switches active away from A

  // Simulate a file that appeared on disk while A wasn't the active
  // workspace (an external sync tool, a hand edit, or — the actual case
  // that surfaced this — an index-schema upgrade that needs existing
  // content reparsed) — nothing yet has re-reconciled A for it.
  fs.writeFileSync(path.join(vaultA, 'projects', 'external.md'), EXTERNAL_PROJECT_MD, 'utf8');
  assert.equal(getIndexStatus(vaultA).projectCount, 0);

  openWorkspace(a.id, homeDir);

  assert.equal(getIndexStatus(vaultA).projectCount, 1);
});

test('opening an unknown id throws a structured 404 error', () => {
  const homeDir = scratchDir('jota-home-');
  assert.throws(() => openWorkspace('does-not-exist', homeDir), /no workspace with id/);
});

test('a newly-added workspace defaults its reminder to 20:00 enabled', () => {
  const homeDir = scratchDir('jota-home-');
  const vaultA = scratchDir('jota-vault-a-');
  addWorkspace({ path: vaultA }, homeDir);

  assert.deepEqual(getReminderSettings(homeDir), { enabled: true, time: '20:00' });
});

test('an entry written before the reminder field existed still defaults to 20:00, not disabled', () => {
  const homeDir = scratchDir('jota-home-');
  const vaultA = scratchDir('jota-vault-a-');
  const entry = addWorkspace({ path: vaultA }, homeDir);

  // Simulate a pre-milestone-17 registry entry: strip the field entirely
  // rather than just setting it to the default, so this actually exercises
  // the `undefined` branch and not a coincidentally-equal value.
  const registry = readRegistry(homeDir);
  const found = registry.workspaces.find((w) => w.id === entry.id)!;
  delete found.reminderTime;
  writeRegistry(registry, homeDir);

  assert.deepEqual(getReminderSettings(homeDir), { enabled: true, time: '20:00' });
});

test('setReminderSettings persists a custom time and disabling clears it to null, not just enabled:false', () => {
  const homeDir = scratchDir('jota-home-');
  const vaultA = scratchDir('jota-vault-a-');
  addWorkspace({ path: vaultA }, homeDir);

  assert.deepEqual(setReminderSettings({ enabled: true, time: '07:30' }, homeDir), { enabled: true, time: '07:30' });
  assert.deepEqual(getReminderSettings(homeDir), { enabled: true, time: '07:30' });

  assert.deepEqual(setReminderSettings({ enabled: false, time: null }, homeDir), { enabled: false, time: null });
  assert.deepEqual(getReminderSettings(homeDir), { enabled: false, time: null });
});

test('markReminderFired records the given local date on the active workspace only', () => {
  const homeDir = scratchDir('jota-home-');
  const vaultA = scratchDir('jota-vault-a-');
  const vaultB = scratchDir('jota-vault-b-');
  const a = addWorkspace({ path: vaultA }, homeDir);
  addWorkspace({ path: vaultB }, homeDir); // B is now active

  markReminderFired('2026-09-11', homeDir);

  const registry = readRegistry(homeDir);
  assert.equal(registry.workspaces.find((w) => w.id === a.id)?.lastReminderFiredDate, null);
  assert.equal(getActiveWorkspace(homeDir)?.lastReminderFiredDate, '2026-09-11');
});

test('launch-at-login preference is null until explicitly set, then persists the exact value', () => {
  const homeDir = scratchDir('jota-home-');
  assert.equal(getLaunchAtLoginPreference(homeDir), null);

  setLaunchAtLoginPreference(true, homeDir);
  assert.equal(getLaunchAtLoginPreference(homeDir), true);

  setLaunchAtLoginPreference(false, homeDir);
  assert.equal(getLaunchAtLoginPreference(homeDir), false);
});

test('language preference defaults to en and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.equal(getLanguagePreference(homeDir), 'en');

  setLanguagePreference('vi', homeDir);
  assert.equal(getLanguagePreference(homeDir), 'vi');

  setLanguagePreference('en', homeDir);
  assert.equal(getLanguagePreference(homeDir), 'en');
});

test('theme preference defaults to light and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.equal(getThemePreference(homeDir), 'light');

  setThemePreference('dark', homeDir);
  assert.equal(getThemePreference(homeDir), 'dark');

  setThemePreference('light', homeDir);
  assert.equal(getThemePreference(homeDir), 'light');
});

test('accent palette preference defaults to default and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.equal(getAccentPalettePreference(homeDir), 'default');

  for (const palette of ['green', 'blue', 'violet', 'default'] as const) {
    setAccentPalettePreference(palette, homeDir);
    assert.equal(getAccentPalettePreference(homeDir), palette);
  }
});

test('calendar mode preference defaults to due and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.equal(getCalendarModePreference(homeDir), 'due');

  setCalendarModePreference('journal', homeDir);
  assert.equal(getCalendarModePreference(homeDir), 'journal');

  setCalendarModePreference('due', homeDir);
  assert.equal(getCalendarModePreference(homeDir), 'due');
});

test('calendar granularity preference defaults to month and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.equal(getCalendarGranularityPreference(homeDir), 'month');

  setCalendarGranularityPreference('year', homeDir);
  assert.equal(getCalendarGranularityPreference(homeDir), 'year');

  setCalendarGranularityPreference('month', homeDir);
  assert.equal(getCalendarGranularityPreference(homeDir), 'month');
});

test('autosave interval preference defaults to 30 seconds and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.equal(getAutosaveIntervalPreference(homeDir), 30);

  setAutosaveIntervalPreference(60, homeDir);
  assert.equal(getAutosaveIntervalPreference(homeDir), 60);

  setAutosaveIntervalPreference(5, homeDir);
  assert.equal(getAutosaveIntervalPreference(homeDir), 5);
});

test('dashboard pinned-open preference defaults to true and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.equal(getDashboardPinnedOpenPreference(homeDir), true);

  setDashboardPinnedOpenPreference(false, homeDir);
  assert.equal(getDashboardPinnedOpenPreference(homeDir), false);

  setDashboardPinnedOpenPreference(true, homeDir);
  assert.equal(getDashboardPinnedOpenPreference(homeDir), true);
});

test('project sort-by-priority preference defaults to false and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.equal(getProjectSortByPriorityPreference(homeDir), false);

  setProjectSortByPriorityPreference(true, homeDir);
  assert.equal(getProjectSortByPriorityPreference(homeDir), true);

  setProjectSortByPriorityPreference(false, homeDir);
  assert.equal(getProjectSortByPriorityPreference(homeDir), false);
});

test('dashboard group-filter preference defaults to empty and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.deepEqual(getDashboardGroupFilterPreference(homeDir), []);

  setDashboardGroupFilterPreference(['Work', 'Personal'], homeDir);
  assert.deepEqual(getDashboardGroupFilterPreference(homeDir), ['Work', 'Personal']);

  setDashboardGroupFilterPreference([], homeDir);
  assert.deepEqual(getDashboardGroupFilterPreference(homeDir), []);
});

test('pinned-projects preference defaults to empty and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.deepEqual(getPinnedProjectsPreference(homeDir), []);

  setPinnedProjectsPreference(['website-redesign', 'mobile-app'], homeDir);
  assert.deepEqual(getPinnedProjectsPreference(homeDir), ['website-redesign', 'mobile-app']);

  setPinnedProjectsPreference([], homeDir);
  assert.deepEqual(getPinnedProjectsPreference(homeDir), []);
});

test('pinned-notes preference defaults to empty and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.deepEqual(getPinnedNotesPreference(homeDir), []);

  setPinnedNotesPreference(['reading-list', 'meeting-notes'], homeDir);
  assert.deepEqual(getPinnedNotesPreference(homeDir), ['reading-list', 'meeting-notes']);

  setPinnedNotesPreference([], homeDir);
  assert.deepEqual(getPinnedNotesPreference(homeDir), []);
});

test('tabs preference is saved per workspace and dropped with the workspace', () => {
  const homeDir = scratchDir('jota-home-');
  const a = addWorkspace({ path: scratchDir('jota-vault-a-') }, homeDir);
  assert.deepEqual(getTabsPreference(homeDir), { workspaceId: a.id, tabs: null });

  const tabsA = {
    tabs: [
      { id: 'tab-1', path: '/notes/reading-list', scrollY: 120, editor: { mode: 'edit' as const, anchor: { line: 4, col: 2 }, head: { line: 6, col: 9 }, scrollTop: 0, focused: true } },
      { id: 'tab-2', path: '/projects/website', scrollY: 0 },
    ],
    activeId: 'tab-2',
  };
  setTabsPreference(a.id, tabsA, homeDir);
  assert.deepEqual(getTabsPreference(homeDir).tabs, tabsA);

  // Another workspace starts with none, and a late write for the first one
  // doesn't touch it.
  const b = addWorkspace({ path: scratchDir('jota-vault-b-') }, homeDir);
  assert.deepEqual(getTabsPreference(homeDir), { workspaceId: b.id, tabs: null });
  setTabsPreference(a.id, { tabs: [{ id: 'tab-3', path: '/', scrollY: 0 }], activeId: 'tab-3' }, homeDir);
  assert.deepEqual(getTabsPreference(homeDir).tabs, null);

  removeWorkspace(a.id, homeDir);
  assert.equal(readRegistry(homeDir).tabsByWorkspace?.[a.id], undefined);
});

test('note view mode preference defaults to edit and persists an explicit choice', () => {
  const homeDir = scratchDir('jota-home-');
  assert.equal(getNoteViewModePreference(homeDir), 'edit');

  setNoteViewModePreference('preview', homeDir);
  assert.equal(getNoteViewModePreference(homeDir), 'preview');

  setNoteViewModePreference('edit', homeDir);
  assert.equal(getNoteViewModePreference(homeDir), 'edit');
});

test('clearSyncProvider resets an active provider back to none, regardless of which one it was', () => {
  const homeDir = scratchDir('jota-home-');
  const vault = scratchDir('jota-vault-');
  const ws = addWorkspace({ path: vault }, homeDir);

  const registry = readRegistry(homeDir);
  const entry = registry.workspaces.find((w) => w.id === ws.id)!;
  entry.sync = { provider: 'webdav', url: 'https://example.com/dav', username: 'alice', password: 'secret', lastSyncedAt: null };
  writeRegistry(registry, homeDir);

  const cleared = clearSyncProvider(homeDir);
  assert.deepEqual(cleared, { provider: 'none' });
  assert.deepEqual(readRegistry(homeDir).workspaces.find((w) => w.id === ws.id)?.sync, { provider: 'none' });
});

test('daily-quote preference defaults to null and persists a pick', () => {
  const homeDir = scratchDir('jota-home-');
  assert.equal(getDailyQuotePreference(homeDir), null);

  setDailyQuotePreference({ date: '2026-10-05', language: 'vi', index: 42 }, homeDir);
  assert.deepEqual(getDailyQuotePreference(homeDir), { date: '2026-10-05', language: 'vi', index: 42 });

  setDailyQuotePreference(null, homeDir);
  assert.equal(getDailyQuotePreference(homeDir), null);
});

test('rename changes the display name only, leaving the folder alone', async () => {
  const homeDir = scratchDir('jota-home-');
  const vault = scratchDir('jota-vault-');
  const entry = addWorkspace({ path: vault, name: 'Old' }, homeDir);

  const renamed = await renameWorkspace(entry.id, { name: '  New name  ' }, homeDir);

  assert.equal(renamed.name, 'New name');
  assert.equal(renamed.path, path.resolve(vault));
  assert.ok(fs.existsSync(vault));
  assert.equal(listWorkspaces(homeDir)[0].name, 'New name');
});

test('rename moves the folder in place and keeps id, active pointer, and content', async () => {
  const homeDir = scratchDir('jota-home-');
  const parent = scratchDir('jota-parent-');
  const vault = path.join(parent, 'before');
  const entry = addWorkspace({ path: vault, name: 'Before' }, homeDir);
  fs.writeFileSync(path.join(vault, 'projects', 'p.md'), '# hi\n');
  setReminderSettings({ enabled: true, time: '07:30' }, homeDir);

  const renamed = await renameWorkspace(entry.id, { name: 'After', folderName: 'after' }, homeDir);

  const newPath = path.join(parent, 'after');
  assert.equal(renamed.id, entry.id);
  assert.equal(renamed.path, newPath);
  assert.ok(!fs.existsSync(vault));
  assert.equal(fs.readFileSync(path.join(newPath, 'projects', 'p.md'), 'utf8'), '# hi\n');
  assert.ok(fs.existsSync(path.join(newPath, '.git')));
  assert.equal(getActiveWorkspace(homeDir)?.path, newPath);
  assert.equal(getReminderSettings(homeDir).time, '07:30');
  // Reopening the renamed workspace works against the new path.
  assert.equal(openWorkspace(entry.id, homeDir).path, newPath);
});

test('rename rejects an invalid, existing, or already-registered folder name', async () => {
  const homeDir = scratchDir('jota-home-');
  const parent = scratchDir('jota-parent-');
  const a = addWorkspace({ path: path.join(parent, 'a') }, homeDir);
  addWorkspace({ path: path.join(parent, 'b') }, homeDir);
  fs.mkdirSync(path.join(parent, 'taken'));

  for (const folderName of ['x/y', '..', 'bad:name', 'trailing.', 'CON']) {
    await assert.rejects(renameWorkspace(a.id, { folderName }, homeDir), { statusCode: 400 }, folderName);
  }
  await assert.rejects(renameWorkspace(a.id, { folderName: 'b' }, homeDir), { statusCode: 409 });
  await assert.rejects(renameWorkspace(a.id, { folderName: 'taken' }, homeDir), { statusCode: 409 });
  await assert.rejects(renameWorkspace('nope', { name: 'x' }, homeDir), { statusCode: 404 });

  // Nothing moved after the failures.
  assert.ok(fs.existsSync(path.join(parent, 'a')));
  assert.equal(listWorkspaces(homeDir).find((w) => w.id === a.id)?.path, path.join(parent, 'a'));
});
