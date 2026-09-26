import { test, expect, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// A DB from before users/projects/templates existed: tasks has none of the later columns.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'specdrop-legacy-'))
const legacy = new DatabaseSync(path.join(DATA_DIR, 'specdrop.db'))
legacy.exec(`create table tasks (id text primary key, title text not null default '', status text not null default 'draft',
  input text not null default '[]', created_at text not null, updated_at text not null);
  insert into tasks (id, title, created_at, updated_at) values ('old-1', 'Old', '2025-01-01', '2025-01-01');`)
legacy.close()
// files of a task that no longer exists, and of one that does
for (const id of ['gone', 'old-1']) fs.mkdirSync(path.join(DATA_DIR, 'uploads', id, 'f'), { recursive: true })
Object.assign(process.env, { DATA_DIR, ADMIN_EMAIL: 'boss@x.dev', ADMIN_PASSWORD: 'bosspass1' })
delete process.env.SESSION_SECRET
const { db, bootstrap, sessionSecret, verifyPassword } = await import('./db.ts')

test('migrations add the later columns', () => {
  const cols = (db.prepare('pragma table_info(tasks)').all() as { name: string }[]).map((c) => c.name)
  expect(cols).toEqual(expect.arrayContaining(['template', 'user_id', 'project_id']))
})

test('boot removes upload dirs of deleted tasks', () => {
  expect(fs.readdirSync(path.join(DATA_DIR, 'uploads'))).toEqual(['old-1'])
})

test('reopening a migrated DB is a no-op; tasks without a share id get one, templates never; the old single token moves to tokens', async () => {
  db.exec(`insert into tasks (id, template, created_at, updated_at) values ('noshare', 0, '', ''), ('tplshare', 1, '', '')`)
  db.exec(`insert into users (id, email, password, created_at, api_token) values ('u-old', 'old@x.dev', 'x', '', 'oldhash')`)
  vi.resetModules()
  const again = await import('./db.ts')
  expect(again.getTask('noshare')!.share_id).toMatch(/^[0-9a-f]{32}$/)
  expect(again.getTask('tplshare')!.share_id).toBeNull()
  expect(again.db.prepare('select user_id, name, hash from tokens').all()).toEqual([{ user_id: 'u-old', name: 'agent token', hash: 'oldhash' }])
  expect(again.db.prepare(`select api_token from users where id = 'u-old'`).get()).toEqual({ api_token: null })
  again.db.exec(`delete from tasks where id in ('noshare', 'tplshare'); delete from users where id = 'u-old'`)
  expect((again.db.prepare('pragma table_info(tasks)').all() as unknown[]).length).toBe(14)
  again.db.close()
  vi.resetModules()
})

test('bootstrap without a password generates one and prints it once', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  db.exec('savepoint fresh')
  bootstrap('x', '')
  const password = String(log.mock.calls[0][0]).match(/password (\S+) /)![1]
  const row = db.prepare('select password, admin from users').get() as any
  expect(row.admin).toBe(1)
  expect(verifyPassword(password, row.password)).toBe(true)
  db.exec('rollback to fresh; release fresh')
  log.mockRestore()
})

test('first boot adopts legacy tasks into an Inbox; later boots are no-ops', () => {
  bootstrap('Boss@X.dev', 'bosspass1')
  const admin = db.prepare('select * from users').get() as any
  expect(admin).toMatchObject({ email: 'boss@x.dev', admin: 1 })
  const inbox = db.prepare('select * from projects').get() as any
  expect(inbox).toMatchObject({ user_id: admin.id, title: 'Inbox' })
  expect(db.prepare(`select user_id, project_id from tasks where id = 'old-1'`).get()).toEqual({ user_id: admin.id, project_id: inbox.id })
  bootstrap('other@x.dev', 'otherpass1')
  expect(db.prepare('select count(*) as n from users').get()).toEqual({ n: 1 })
})

test('session secret is generated once, private, and reused', async () => {
  const file = path.join(DATA_DIR, 'session.secret')
  const { app } = await import('./app.ts')
  expect(fs.existsSync(file)).toBe(true)
  expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  const secret = fs.readFileSync(file, 'utf8')
  expect(secret).toMatch(/^[0-9a-f]{64}$/)
  expect(sessionSecret()).toBe(secret)
  expect(fs.readFileSync(file, 'utf8')).toBe(secret)

  const res = await app.request('/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'boss@x.dev', password: 'bosspass1' }),
  })
  const cookie = res.headers.get('set-cookie')!.split(';')[0]
  const me = await (await app.request('/api/me', { headers: { cookie } })).json() as any
  expect(me.user.email).toBe('boss@x.dev')
  expect(me.user).not.toHaveProperty('password')
})
