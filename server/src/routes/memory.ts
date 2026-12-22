// Memory REST routes (milestone 44, PLAN.md "Memory"). Thin: all logic lives
// in services/memory.ts. The app writes as `source: user`; privacy filters
// are MCP-only, so the Memory page sees everything, private included.

import { Router } from 'express';

import * as memoryService from '../services/memory.js';
import * as workspaceService from '../services/workspaces.js';

const router = Router();
const APP_WRITER: memoryService.MemoryWriter = { source: 'user', origin: 'api' };

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

router.get('/', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    const status = req.query.status === 'pending' || req.query.status === 'active' ? req.query.status : undefined;
    const memories = memoryService.listMemories(workspace.path, {
      type: str(req.query.type),
      source: str(req.query.source),
      tag: str(req.query.tag),
      status,
    });
    res.json({ memories });
  } catch (err) {
    next(err);
  }
});

router.post('/', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    const { type, description, body, tags, supersedes, validUntil, force } = req.body ?? {};
    const result = memoryService.createMemory(
      workspace.path,
      { type, description, body, tags, supersedes, validUntil },
      APP_WRITER,
      { force: force === true },
    );
    if (result.created) res.status(201).json({ memory: result.memory });
    else res.status(409).json({ error: result.message, related: result.related });
  } catch (err) {
    next(err);
  }
});

router.get('/:slug', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    res.json({ memory: memoryService.getMemory(workspace.path, req.params.slug) });
  } catch (err) {
    next(err);
  }
});

router.patch('/:slug', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    const { type, description, body, tags, supersedes, validUntil, newSlug, base } = req.body ?? {};
    const memory = memoryService.updateMemory(
      workspace.path,
      req.params.slug,
      { type, description, body, tags, supersedes, validUntil, newSlug, base },
      APP_WRITER,
    );
    res.json({ memory });
  } catch (err) {
    next(err);
  }
});

router.delete('/:slug', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    memoryService.deleteMemory(workspace.path, req.params.slug, APP_WRITER);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

router.post('/:slug/approve', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    res.json({ memory: memoryService.approveMemory(workspace.path, req.params.slug) });
  } catch (err) {
    next(err);
  }
});

router.post('/:slug/reject', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    memoryService.rejectMemory(workspace.path, req.params.slug);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
