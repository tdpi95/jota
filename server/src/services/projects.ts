// Project CRUD service (PLAN.md "Backend" + milestone 7) — the one
// implementation both routes/projects.ts and (later) the MCP server call.
// Write path always follows PLAN.md's order: read -> parse -> mutate ->
// serialize -> write file (authoritative) -> upsert index (best-effort) ->
// git commit (best-effort) -> return the in-memory structured form.

import fs from 'node:fs';
import path from 'node:path';

import { markdownFile } from '../lib/vaultPaths.js';
import { didYouMean } from '../lib/didYouMean.js';
import { HttpError } from '../lib/httpError.js';
import { reconcileWorkspace } from '../lib/index/reindex.js';
import { FrontmatterParseError } from '../lib/markdown/frontmatter.js';
import { DEFAULT_GROUP, parseProjectFile, serializeProjectFile, tasksOfProject, type ParsedProjectFile } from '../lib/markdown/project.js';
import { slugify } from '../lib/slug.js';
import { commitChange } from '../lib/vaultGit.js';
import type { ProjectFrontmatter, Task } from '../types.js';
import { locked } from '../lib/vaultLock.js';
import { guardEdit, type EditGuard } from '../lib/editGuard.js';

export { DEFAULT_GROUP };

export class ProjectServiceError extends HttpError {
  constructor(message: string, statusCode: number) {
    super(message, statusCode);
    this.name = 'ProjectServiceError';
  }
}

/** Fixed 12-color palette (PLAN.md "Color"): server auto-assigns from this,
 * cycled by creation order, and always writes it to frontmatter — never left
 * to client-side hashing, so every consumer (calendar marks, badges) reads
 * one authoritative field. */
export const COLOR_PALETTE = [
  '#4f86f7',
  '#f7674f',
  '#42c186',
  '#f7a94f',
  '#9b6ff7',
  '#4fc7f7',
  '#f74f9b',
  '#8ac24f',
  '#f7d24f',
  '#6f7bf7',
  '#4ff7d2',
  '#c1424f',
];

export interface ProjectSummary {
  slug: string;
  frontmatter: ProjectFrontmatter;
  tasks: Task[];
}

export interface CreateProjectInput {
  name: string;
  description?: string;
  /** Left out or blank falls back to `DEFAULT_GROUP` ("Default"). */
  group?: string;
  color?: string;
}

export interface UpdateProjectInput extends EditGuard {
  name?: string;
  description?: string;
  /** Blank (not just left out) resets to `DEFAULT_GROUP`, same as create. */
  group?: string;
  color?: string;
  archived?: boolean;
  /** Same `undefined` = leave alone / `null` = clear convention as
   * `UpdateTaskInput.due` — a string sets a new image, `null` removes it. */
  profileImage?: string | null;
}

/** The inbox (milestone 47): an ordinary project with a reserved slug,
 * `projects/inbox.md`, created the first time something is captured into it
 * (the quick-add, the Telegram bot, an assistant's `create_task`). */
export const INBOX_SLUG = 'inbox';
export const INBOX_NAME = 'Inbox';

function projectsDir(workspacePath: string): string {
  return path.join(workspacePath, 'projects');
}

function projectFilePath(workspacePath: string, slug: string): string {
  return markdownFile(projectsDir(workspacePath), slug);
}

function projectRelPath(slug: string): string {
  return path.join('projects', `${slug}.md`);
}

function listSlugs(workspacePath: string): string[] {
  const dir = projectsDir(workspacePath);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md') && fs.statSync(path.join(dir, f)).isFile())
    .map((f) => f.slice(0, -'.md'.length));
}

function toSummary(slug: string, parsed: ParsedProjectFile): ProjectSummary {
  return { slug, frontmatter: parsed.frontmatter, tasks: tasksOfProject(parsed) };
}

/** A structured 404 with a "did you mean: ..." hint when a close-enough slug
 * exists (PLAN.md's MCP error example, verbatim) — equally useful from the
 * REST API, so it lives here rather than only in the MCP tool layer. */
function projectNotFoundError(workspacePath: string, slug: string): ProjectServiceError {
  const suggestions = didYouMean(slug, listSlugs(workspacePath));
  const hint = suggestions.length > 0 ? ` — did you mean: ${suggestions.join(', ')}?` : '';
  return new ProjectServiceError(`no project with slug "${slug}"${hint}`, 404);
}

/** Reads and parses a project file directly from disk — never from the
 * index, per PLAN.md's "which reads go where" (single-project reads are
 * never stale). Exported so services/tasks.ts (a task always lives inside
 * its project's file) reuses the exact same load path rather than
 * duplicating it. */
export function loadProjectFile(workspacePath: string, slug: string): ParsedProjectFile {
  const filePath = projectFilePath(workspacePath, slug);
  if (!fs.existsSync(filePath)) throw projectNotFoundError(workspacePath, slug);
  return parseProjectFile(fs.readFileSync(filePath, 'utf8'), slug);
}

/** A new, not yet written inbox project file. */
function newInboxFile(workspacePath: string): ParsedProjectFile {
  const count = listSlugs(workspacePath).length;
  return {
    frontmatter: {
      name: INBOX_NAME,
      created: new Date().toISOString().slice(0, 10),
      archived: false,
      description: '',
      group: DEFAULT_GROUP,
      color: COLOR_PALETTE[count % COLOR_PALETTE.length],
    },
    blocks: [],
  };
}

/** `loadProjectFile` for a write into a project: the inbox is created on
 * first use, in the same commit as whatever goes into it; any other missing
 * project is still a 404. */
export function loadProjectFileForWrite(workspacePath: string, slug: string): ParsedProjectFile {
  if (slug === INBOX_SLUG && !fs.existsSync(projectFilePath(workspacePath, slug))) {
    fs.mkdirSync(projectsDir(workspacePath), { recursive: true });
    return newInboxFile(workspacePath);
  }
  return loadProjectFile(workspacePath, slug);
}

/** Serializes and writes a project file, then best-effort re-indexes and
 * git-commits it. Exported for services/tasks.ts to reuse for task
 * create/update/delete, which mutate the same file. */
export function saveProjectFile(
  workspacePath: string,
  slug: string,
  parsed: ParsedProjectFile,
  origin: string,
  message: string,
): void {
  saveProjectFiles(workspacePath, [{ slug, parsed }], origin, message);
}

/** Several project files written, indexed and committed as one change
 * (`move_task`: a task leaves one file and joins another in one commit). */
export const saveProjectFiles = locked(function saveProjectFiles(
  workspacePath: string,
  files: { slug: string; parsed: ParsedProjectFile }[],
  origin: string,
  message: string,
): void {
  for (const { slug, parsed } of files) {
    fs.writeFileSync(projectFilePath(workspacePath, slug), serializeProjectFile(parsed), 'utf8');
  }
  try {
    reconcileWorkspace(workspacePath);
  } catch (err) {
    console.error(`[projects] index reconcile failed for ${workspacePath}:`, (err as Error).message);
  }
  commitChange(workspacePath, { origin, message, paths: files.map((f) => projectRelPath(f.slug)) });
});

/** Every project, read straight off disk. A project file whose frontmatter
 * can't be parsed is left out (with a warning) rather than failing the whole
 * list — and with it the Dashboard, the journal's task picker, and every
 * other page that loads projects. Opening that project still reports why. */
export function listProjects(workspacePath: string): ProjectSummary[] {
  const summaries: ProjectSummary[] = [];
  for (const slug of listSlugs(workspacePath).sort()) {
    try {
      summaries.push(toSummary(slug, loadProjectFile(workspacePath, slug)));
    } catch (err) {
      if (!(err instanceof FrontmatterParseError)) throw err;
      console.warn(`[projects] skipping unparsable project file ${projectRelPath(slug)}: ${err.message}`);
    }
  }
  return summaries;
}

/** The inbox reads as an empty project before its first capture, so "what's
 * in my inbox" never answers 404. */
export function getProject(workspacePath: string, slug: string): ProjectSummary {
  if (slug === INBOX_SLUG && !fs.existsSync(projectFilePath(workspacePath, slug))) return toSummary(slug, newInboxFile(workspacePath));
  return toSummary(slug, loadProjectFile(workspacePath, slug));
}

export const createProject = locked(function createProject(workspacePath: string, input: CreateProjectInput, origin = 'api'): ProjectSummary {
  const name = input.name?.trim();
  if (!name) throw new ProjectServiceError('name is required', 400);

  const slug = slugify(name);
  if (!slug) throw new ProjectServiceError(`"${input.name}" does not produce a usable slug`, 400);

  const existingSlugs = listSlugs(workspacePath);
  if (existingSlugs.includes(slug)) throw new ProjectServiceError(`a project with slug "${slug}" already exists`, 409);

  const color = input.color ?? COLOR_PALETTE[existingSlugs.length % COLOR_PALETTE.length];
  const frontmatter: ProjectFrontmatter = {
    name,
    created: new Date().toISOString().slice(0, 10),
    archived: false,
    description: input.description ?? '',
    group: input.group?.trim() || DEFAULT_GROUP,
    color,
  };
  const parsed: ParsedProjectFile = { frontmatter, blocks: [] };

  saveProjectFile(workspacePath, slug, parsed, origin, `create_project ${slug}`);
  return toSummary(slug, parsed);
});

export const updateProject = locked(function updateProject(workspacePath: string, slug: string, edit: UpdateProjectInput, origin = 'api'): ProjectSummary {
  const parsed = loadProjectFile(workspacePath, slug);
  const { name, description, group, color, archived, profileImage = null } = parsed.frontmatter;
  const input = guardEdit('This project', edit, { name, description, group, color, archived, profileImage }, parsed.frontmatter);
  if (input.name !== undefined) parsed.frontmatter.name = input.name;
  if (input.description !== undefined) parsed.frontmatter.description = input.description;
  if (input.group !== undefined) parsed.frontmatter.group = input.group.trim() || DEFAULT_GROUP;
  if (input.color !== undefined) parsed.frontmatter.color = input.color;
  if (input.archived !== undefined) parsed.frontmatter.archived = input.archived;
  if (input.profileImage !== undefined) {
    if (input.profileImage === null) delete parsed.frontmatter.profileImage;
    else parsed.frontmatter.profileImage = input.profileImage;
  }

  saveProjectFile(workspacePath, slug, parsed, origin, `update_project ${slug}`);
  return toSummary(slug, parsed);
});

export const deleteProject = locked(function deleteProject(workspacePath: string, slug: string, origin = 'api'): void {
  const filePath = projectFilePath(workspacePath, slug);
  if (!fs.existsSync(filePath)) throw projectNotFoundError(workspacePath, slug);

  fs.rmSync(filePath);
  try {
    reconcileWorkspace(workspacePath);
  } catch (err) {
    console.error(`[projects] index reconcile failed for ${workspacePath}:`, (err as Error).message);
  }
  commitChange(workspacePath, { origin, message: `delete_project ${slug}`, paths: [projectRelPath(slug)] });
});
