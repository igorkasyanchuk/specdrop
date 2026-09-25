import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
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
const userCols = (db.prepare('pragma table_info(users)').all() as { name: string }[]).map((c) => c.name)
if (!userCols.includes('first_name')) db.exec(`alter table users add column first_name text not null default ''`)
if (!userCols.includes('last_name')) db.exec(`alter table users add column last_name text not null default ''`)
const projectCols = (db.prepare('pragma table_info(projects)').all() as { name: string }[]).map((c) => c.name)
if (!projectCols.includes('archived')) db.exec('alter table projects add column archived integer not null default 0')
// share_id: read-only link (/s/:id). The task id itself is a write key for agents, so it never goes into a share.
db.exec(`create index if not exists tasks_project on tasks(project_id); create index if not exists tasks_user on tasks(user_id);
  create unique index if not exists tasks_share on tasks(share_id);
  update tasks set share_id = lower(hex(randomblob(16))) where share_id is null and template = 0`)

export const now = () => new Date().toISOString()

// Signs session cookies unless SESSION_SECRET is set. Random and kept in DATA_DIR so restarts keep sessions.
export function sessionSecret() {
  const file = path.join(DATA_DIR, 'session.secret')
  if (!fs.existsSync(file)) fs.writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
  return fs.readFileSync(file, 'utf8').trim()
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
    console.log(`First boot: created admin "${email}" with password ${password} — log in and change it (account menu).`)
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
  return row ? ({ ...row, input: JSON.parse(row.input) } as Task & { user_id: string | null; project_id: string | null; share_id: string | null }) : null
}

export const getRuns = (taskId: string): Run[] => {
  const runs = db.prepare('select * from runs where task_id = ? order by created_at').all(taskId) as any[]
  const items = db.prepare(`select items.* from items join runs on runs.id = items.run_id
    where runs.task_id = ? order by items.id`).all(taskId) as any[]
  return runs.map((r) => ({
    ...r,
    items: items.filter((i) => i.run_id === r.id).map(({ run_id, ...i }) => ({ ...i, data: JSON.parse(i.data) })),
  }))
}

export const removeUploads = (taskIds: string[]) =>
  taskIds.forEach((id) => fs.rmSync(path.join(UPLOADS, path.basename(id)), { recursive: true, force: true }))

// Boot: upload dirs whose task is gone (deleted before deletes removed files, or a crash in between).
// Dirs are listed before tasks: rows are inserted before their dirs, so a task created meanwhile (deploy overlap) is known.
const dirs = fs.readdirSync(UPLOADS)
const known = new Set((db.prepare('select id from tasks').all() as { id: string }[]).map((t) => t.id))
removeUploads(dirs.filter((d) => !known.has(d)))
