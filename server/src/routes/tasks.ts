// Task REST routes (PLAN.md "Routes" — Tasks). Mounted at
// /api/projects/:slug/tasks with mergeParams so :slug from the parent mount
// path is visible here. Thin: all logic lives in services/tasks.ts.

import { Router } from 'express';

import * as taskService from '../services/tasks.js';
import * as workspaceService from '../services/workspaces.js';

const router = Router({ mergeParams: true });

router.post<{ slug: string }>('/', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    const { text, due, priority, remind, tags, description, checklist } = req.body ?? {};
    const task = taskService.createTask(
      workspace.path,
      req.params.slug,
      { text, due, priority, remind, tags, description, checklist },
      'api',
    );
    res.status(201).json({ task });
  } catch (err) {
    next(err);
  }
});

router.patch<{ slug: string; taskId: string }>('/:taskId', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    const { text, description, due, priority, remind, tags, checklist, status, afterTaskId } = req.body ?? {};
    const task = taskService.updateTask(
      workspace.path,
      req.params.slug,
      req.params.taskId,
      { text, description, due, priority, remind, tags, checklist, status, afterTaskId },
      'api',
    );
    res.json({ task });
  } catch (err) {
    next(err);
  }
});

// Task reminders (PLAN.md "Task reminders") — called only by the Electron
// scheduler, committed as `[reminder]` rather than `[api]` so the vault
// history shows which writes were the scheduler's own.
router.post<{ slug: string; taskId: string }>('/:taskId/reminder/fired', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    const { remind } = req.body ?? {};
    if (typeof remind !== 'string') throw new taskService.TaskServiceError('remind is required', 400);
    const cleared = taskService.markTaskReminderFired(workspace.path, req.params.slug, req.params.taskId, remind, 'reminder');
    res.json({ cleared });
  } catch (err) {
    next(err);
  }
});

router.post<{ slug: string; taskId: string }>('/:taskId/reminder/snooze', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    const { remind } = req.body ?? {};
    if (typeof remind !== 'string') throw new taskService.TaskServiceError('remind is required', 400);
    const task = taskService.updateTask(workspace.path, req.params.slug, req.params.taskId, { remind }, 'reminder');
    res.json({ task });
  } catch (err) {
    next(err);
  }
});

router.delete<{ slug: string; taskId: string }>('/:taskId', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    taskService.deleteTask(workspace.path, req.params.slug, req.params.taskId, 'api');
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
