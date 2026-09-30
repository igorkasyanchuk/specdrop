import { DatabaseSync } from 'node:sqlite'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { STALE_MINUTES } from './markdown.ts'
import type { Run, Task } from './markdown.ts'

export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? './data')
export const UPLOADS = path.join(DATA_DIR, 'uploads')
fs.mkdirSync(UPLOADS, { recursive: true })

export const db = new DatabaseSync(path.join(DATA_DIR, 'specdrop.db'))
db.exec(`
  pragma busy_timeout = 5000;
  pragma journal_mode = wal;
  pragma foreign_keys = on;
  create table if not exists users (
    id text primary key, email text not null unique collate nocase, password text not null,
    admin integer not null default 0, created_at text not null);
  create table if not exists projects (
    id text primary key, user_id text not null references users(id) on delete cascade,
    title text not null default '', description text not null default '', created_at text not null, updated_at text not null);
  create table if not exists tasks (
    id text primary key, title text not null default '', status text not null default 'draft',
    input text not null default '[]', created_at text not null, updated_at text not null);
  create table if not exists runs (
    id text primary key, task_id text not null references tasks(id) on delete cascade,
    status text not null default 'in_progress', summary text not null default '',
    created_at text not null, finished_at text);
  create table if not exists items (
    id integer primary key autoincrement, run_id text not null references runs(id) on delete cascade,
    kind text not null, data text not null, created_at text not null);
  create index if not exists runs_task on runs(task_id);
  create index if not exists items_run on items(run_id);
`)
// Columns added after the first release. Templates are tasks with template = 1 and no project.
const cols = (db.prepare('pragma table_info(tasks)').all() as { name: string }[]).map((c) => c.name)
if (!cols.includes('template')) db.exec('alter table tasks add column template integer not null default 0')
if (!cols.includes('user_id')) db.exec('alter table tasks add column user_id text references users(id) on delete cascade')
if (!cols.includes('project_id')) db.exec('alter table tasks add column project_id text references projects(id) on delete cascade')
if (!cols.includes('share_id')) db.exec('alter table tasks add column share_id text')
// snippet: a template also offered under /snippet, to insert its blocks into any task
if (!cols.includes('snippet')) db.exec('alter table tasks add column snippet integer not null default 0')
// brainstorm: a task whose output is ideas (mockups, mind maps) the owner edits and turns into tasks
if (!cols.includes('brainstorm')) db.exec('alter table tasks add column brainstorm integer not null default 0')
// makes_tasks: the agent's outcome is new draft tasks in the project, not the work itself
if (!cols.includes('makes_tasks')) db.exec('alter table tasks add column makes_tasks integer not null default 0')
// note: a template-like row (owner-only, no project) that is the owner's private note, never a template to start from
if (!cols.includes('note')) db.exec('alter table tasks add column note integer not null default 0')
// note_project_id: the project a note belongs to (its notes tab); null for your own notes. project_id stays null: the
// code tells tasks from templates and notes by it
if (!cols.includes('note_project_id')) db.exec('alter table tasks add column note_project_id text references projects(id) on delete cascade')
// parent_id: the task this one was created from (by its agent, or from a brainstorm's picks)
if (!cols.includes('parent_id')) db.exec('alter table tasks add column parent_id text references tasks(id) on delete set null')
const userCols = (db.prepare('pragma table_info(users)').all() as { name: string }[]).map((c) => c.name)
if (!userCols.includes('first_name')) db.exec(`alter table users add column first_name text not null default ''`)
if (!userCols.includes('last_name')) db.exec(`alter table users add column last_name text not null default ''`)
// api_token: the single agent token of earlier builds (sha256); moved into `tokens` below, always null now
if (!userCols.includes('api_token')) db.exec('alter table users add column api_token text')
// openrouter_key: the user's OpenRouter API key, sealed (seal() below); not used by anything yet
if (!userCols.includes('openrouter_key')) db.exec('alter table users add column openrouter_key text')
// agent tokens (/profile), several per user, one per computer: only the sha256 is stored
db.exec(`create table if not exists tokens (
  id text primary key, user_id text not null references users(id) on delete cascade, name text not null,
  hash text not null unique, created_at text not null, last_used_at text);
  create index if not exists tokens_user on tokens(user_id);
  insert or ignore into tokens (id, user_id, name, hash, created_at)
    select lower(hex(randomblob(16))), id, 'agent token', api_token, strftime('%Y-%m-%dT%H:%M:%fZ') from users where api_token is not null;
  update users set api_token = null where api_token is not null`)
const projectCols = (db.prepare('pragma table_info(projects)').all() as { name: string }[]).map((c) => c.name)
if (!projectCols.includes('archived')) db.exec('alter table projects add column archived integer not null default 0')
if (!projectCols.includes('agent_context')) db.exec(`alter table projects add column agent_context text not null default ''`)
// links shown on the project page: http(s) URLs or ''
for (const col of ['website', 'github', 'link'])
  if (!projectCols.includes(col)) db.exec(`alter table projects add column ${col} text not null default ''`)
// auto_archive: days after which a done task of the project is archived (autoArchive()); 0 = never
if (!projectCols.includes('auto_archive')) db.exec('alter table projects add column auto_archive integer not null default 0')
// icon: the project's picture on the projects page, an upload (/files/<project id>/…) or ''
if (!projectCols.includes('icon')) db.exec(`alter table projects add column icon text not null default ''`)
// share_id: the project's public page (/pub/:id: its notes and brainstorms, read-only); null while it has none
if (!projectCols.includes('share_id')) db.exec('alter table projects add column share_id text')
// last_activity_at: bumped by every item and PATCH, so a run nobody reports to shows as stale
const runCols = (db.prepare('pragma table_info(runs)').all() as { name: string }[]).map((c) => c.name)
if (!runCols.includes('last_activity_at')) {
  db.exec('alter table runs add column last_activity_at text')
  db.exec(`update runs set last_activity_at = coalesce((select max(created_at) from items where run_id = runs.id), created_at)`)
}
for (const [col, type] of [['agent', 'text'], ['model', 'text'], ['tokens', 'integer'], ['cost', 'real'], ['input_tokens', 'integer'], ['output_tokens', 'integer']])
  if (!runCols.includes(col)) db.exec(`alter table runs add column ${col} ${type}`)
// one row per login: logout and "log out everywhere" delete rows, so a copied cookie stops working
db.exec(`create table if not exists sessions (
  id text primary key, user_id text not null references users(id) on delete cascade, created_at text not null);
  create index if not exists sessions_user on sessions(user_id)`)
// share_id: read-only link (/s/:id). The task id itself is a write key for agents, so it never goes into a share.
db.exec(`create index if not exists tasks_project on tasks(project_id); create index if not exists tasks_user on tasks(user_id);
  create index if not exists tasks_parent on tasks(parent_id);
  create index if not exists tasks_note_project on tasks(note_project_id);
  create unique index if not exists tasks_share on tasks(share_id);
  create unique index if not exists projects_share on projects(share_id);
  update tasks set share_id = lower(hex(randomblob(16))) where share_id is null and (template = 0 or note = 1)`)

// a project's files tab: uploads in DATA_DIR/uploads/<project id>/, like a task's
db.exec(`create table if not exists project_files (
  id text primary key, project_id text not null references projects(id) on delete cascade, name text not null,
  url text not null, size integer not null, mime text not null default '', created_at text not null, updated_at text not null);
  create index if not exists project_files_project on project_files(project_id)`)

// labels: per project, made on first use from a task page; deleting one (project settings) takes it off its tasks
db.exec(`create table if not exists labels (
  id integer primary key autoincrement, project_id text not null references projects(id) on delete cascade,
  name text not null collate nocase, created_at text not null, unique (project_id, name));
  create table if not exists task_labels (
  task_id text not null references tasks(id) on delete cascade, label_id integer not null references labels(id) on delete cascade,
  primary key (task_id, label_id));
  create index if not exists task_labels_label on task_labels(label_id)`)

export const now = () => new Date().toISOString()

// Random and kept in DATA_DIR so restarts keep them; not in the app's backups (DB + uploads only)
// wx: of two containers booting side by side (a deploy), the first writer wins and both read its value
function secret(name: string) {
  const file = path.join(DATA_DIR, name)
  try { fs.writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }) } catch {}
  return fs.readFileSync(file, 'utf8').trim()
}
// Signs session cookies unless SESSION_SECRET is set.
export const sessionSecret = () => secret('session.secret')

// API keys users store (OpenRouter): AES-256-GCM under ENCRYPTION_KEY, else DATA_DIR/encryption.key, so a copy of the
// DB (a backup) alone doesn't give them away. A lost key makes them unreadable: their owners enter them again.
let key: Buffer | undefined
const sealKey = () => (key ??= createHash('sha256').update(process.env.ENCRYPTION_KEY || secret('encryption.key')).digest())
export function seal(text: string) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', sealKey(), iv)
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()])
  return `v1:${Buffer.concat([iv, c.getAuthTag(), data]).toString('base64')}`
}
// throws on a wrong key or a changed value
export function unseal(sealed: string) {
  const b = Buffer.from(sealed.replace(/^v1:/, ''), 'base64')
  const d = createDecipheriv('aes-256-gcm', sealKey(), b.subarray(0, 12))
  d.setAuthTag(b.subarray(12, 28))
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8')
}

export type User = { id: string; email: string; first_name: string; last_name: string; admin: number; created_at: string }

export function hashPassword(password: string) {
  const salt = randomBytes(16)
  return `${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`
}
export function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(':')
  const a = scryptSync(password, Buffer.from(salt, 'hex'), 64), b = Buffer.from(hash, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

export function createUser(email: string, password: string, admin = false, first_name = '', last_name = ''): User {
  const user = { id: randomUUID(), email: email.trim().toLowerCase(), first_name: first_name.trim(), last_name: last_name.trim(), admin: admin ? 1 : 0, created_at: now() }
  db.prepare('insert into users (id, email, first_name, last_name, password, admin, created_at) values (?, ?, ?, ?, ?, ?, ?)')
    .run(user.id, user.email, user.first_name, user.last_name, hashPassword(password), user.admin, user.created_at)
  return user
}

export function createProject(userId: string, title = '', description = '') {
  const id = randomUUID()
  db.prepare('insert into projects (id, user_id, title, description, created_at, updated_at) values (?, ?, ?, ?, ?, ?)')
    .run(id, userId, title, description, now(), now())
  return id
}

// First boot: the env admin becomes user #1 and adopts data from the single-admin era (loose tasks → "Inbox").
// Without ADMIN_PASSWORD a random one is generated and printed once, so a fresh deploy needs no secret in its config.
export function bootstrap(email: string, password: string) {
  if (db.prepare('select 1 from users limit 1').get()) return
  if (!password) {
    password = randomBytes(12).toString('base64url')
    console.log(`First boot: created admin "${email}" with password ${password} — log in and change it (account menu → profile & settings).`)
  }
  const admin = createUser(email, password, true)
  db.prepare('update tasks set user_id = ? where user_id is null').run(admin.id)
  if (db.prepare('select 1 from tasks where template = 0 and project_id is null limit 1').get()) {
    const inbox = createProject(admin.id, 'Inbox', 'Tasks created before projects existed.')
    db.prepare('update tasks set project_id = ? where template = 0 and project_id is null').run(inbox)
  }
}

export const getTask = (id: string) => {
  const row = db.prepare('select * from tasks where id = ?').get(id) as any
  return row ? ({ ...row, input: JSON.parse(row.input) } as Task & { user_id: string | null; project_id: string | null; share_id: string | null; parent_id: string | null; note_project_id: string | null }) : null
}

// in_progress with no item or PATCH for STALE_MINUTES: the agent most likely died; the owner can mark it failed
const STALE_MS = STALE_MINUTES * 60e3
// the one definition of stale, for a runs row aliased `r`; its parameter is the cutoff (staleCutoff())
// runs started by an older build during a deploy have no last_activity_at, so created_at counts
export const STALE_SQL = `(r.status = 'in_progress' and coalesce(r.last_activity_at, r.created_at) < ?)`
export const staleCutoff = () => new Date(Date.now() - STALE_MS).toISOString()
// runId: just that run (agents poll one while waiting for an answer)
export const getRuns = (taskId: string, runId?: string): Run[] => {
  const one = runId ? ' and r.id = ?' : ''
  const args = runId ? [taskId, runId] : [taskId]
  const runs = db.prepare(`select r.*, ${STALE_SQL} as stale from runs r where r.task_id = ?${one} order by r.created_at`)
    .all(staleCutoff(), ...args) as any[]
  const items = db.prepare(`select items.* from items join runs r on r.id = items.run_id
    where r.task_id = ?${one} order by items.id`).all(...args) as any[]
  return runs.map((r) => ({
    ...r,
    stale: !!r.stale,
    items: items.filter((i) => i.run_id === r.id).map(({ run_id, ...i }) => ({ ...i, data: JSON.parse(i.data) })),
  }))
}

// Project settings → auto-archive: a done task (or brainstorm) is archived once it hasn't changed for the project's
// auto_archive days (updated_at: set when it finished). Runs every 10 minutes (index.ts) and when the setting changes.
export const autoArchive = () => db.prepare(`update tasks set status = 'archived', updated_at = ? where status = 'done' and updated_at <
  (select strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || p.auto_archive || ' days') from projects p where p.id = tasks.project_id and p.auto_archive > 0)`)
  .run(now()).changes

export const removeUploads = (taskIds: string[]) =>
  taskIds.forEach((id) => fs.rmSync(path.join(UPLOADS, path.basename(id)), { recursive: true, force: true }))

// Boot: upload dirs whose task or project is gone (deleted before deletes removed files, or a crash in between).
// Dirs are listed before rows: rows are inserted before their dirs, so one created meanwhile (deploy overlap) is known.
const dirs = fs.readdirSync(UPLOADS)
const known = new Set((db.prepare('select id from tasks union all select id from projects').all() as { id: string }[]).map((t) => t.id))
removeUploads(dirs.filter((d) => !known.has(d)))
