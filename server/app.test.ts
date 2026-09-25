import { test, expect, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'specdrop-'))
Object.assign(process.env, {
  DATA_DIR, ADMIN_EMAIL: 'Root@x.dev', ADMIN_PASSWORD: 'rootpass1', SESSION_SECRET: 'test-secret',
  MAX_FILE_MB: '0.001', MAX_TASK_MB: '0.002', MAX_BODY_KB: '4', MAX_RUNS: '3', MAX_ITEMS: '11', MAX_PROJECT_TASKS: '3', MAX_TASK_BLOCKS: '5',
})
delete process.env.PUBLIC_URL
// assets of earlier builds on the shared volume: a fresh one is served, one older than a week is pruned on boot
fs.mkdirSync(path.join(DATA_DIR, 'assets'))
fs.writeFileSync(path.join(DATA_DIR, 'assets', 'old-build.css'), 'body{}')
fs.writeFileSync(path.join(DATA_DIR, 'assets', 'stale.css'), 'body{}')
fs.utimesSync(path.join(DATA_DIR, 'assets', 'stale.css'), new Date(0), new Date(0))
const { app } = await import('./app.ts')
const { db } = await import('./db.ts')

type Opts = { cookie?: string; body?: unknown; headers?: Record<string, string> }
async function call(method: string, url: string, { cookie, body, headers = {} }: Opts = {}) {
  const h: Record<string, string> = { ...headers }
  if (cookie) h.cookie = cookie
  let b: BodyInit | undefined
  if (body instanceof FormData || typeof body === 'string') b = body
  else if (body !== undefined) b = JSON.stringify(body)
  if (b !== undefined && !(body instanceof FormData)) h['content-type'] ??= 'application/json'
  return app.request(url, { method, headers: h, body: b })
}
async function j(method: string, url: string, opts?: Opts) {
  const res = await call(method, url, opts)
  return { status: res.status, body: await res.json() as any }
}
async function login(email: string, password: string) {
  const res = await call('POST', '/api/login', { body: { email, password } })
  expect(res.status).toBe(200)
  return res.headers.get('set-cookie')!.split(';')[0]
}
const form = (name: string, size: number, type = 'application/octet-stream', caption?: string) => {
  const f = new FormData()
  f.append('file', new File(['x'.repeat(size)], name, { type }))
  if (caption) f.append('caption', caption)
  return f
}

let root = '', bob = '', bobId = '', project = '', taskId = '', tplId = '', runId = ''

test('login throttle, bad credentials, logout, me', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(0)
  expect((await j('POST', '/api/login', { body: { email: 'root@x.dev', password: 'nope' } })).status).toBe(401)
  expect((await j('POST', '/api/login', { body: { email: 'root@x.dev', password: 'rootpass1' } })).status).toBe(429)
  vi.setSystemTime(1000)
  expect((await j('POST', '/api/login', { body: { email: 'ghost', password: 'x' } })).status).toBe(401)
  vi.setSystemTime(2000)
  expect((await j('POST', '/api/login', { body: '[1]' })).status).toBe(400)
  expect((await j('POST', '/api/login', { body: {} })).status).toBe(401)
  vi.useRealTimers()

  root = await login(' ROOT@x.dev ', 'rootpass1')
  const me = await j('GET', '/api/me', { cookie: root })
  expect(me.body.user).toMatchObject({ email: 'root@x.dev', admin: 1 })
  expect((await j('GET', '/api/me')).body.user).toBeNull()
  expect((await j('GET', '/api/me', { cookie: 'sid=forged' })).body.user).toBeNull()
  const out = await call('POST', '/api/logout', { cookie: root })
  expect(out.headers.get('set-cookie')).toMatch(/sid=;/)
  expect((await j('GET', '/api/projects')).status).toBe(401)
})

test('secure cookie behind https PUBLIC_URL', async () => {
  process.env.PUBLIC_URL = 'https://s.dev/'
  const res = await call('POST', '/api/login', { body: { email: 'root@x.dev', password: 'rootpass1' } })
  expect(res.headers.get('set-cookie')).toMatch(/Secure/)
  delete process.env.PUBLIC_URL
})

test('users: create, validate, roles', async () => {
  const bad = [
    [{ email: 'a b', password: 'longenough' }, 400],
    [{ password: 'longenough' }, 400],
    [{ email: 'bob@x.dev', password: 'short' }, 400],
    [{ email: 'bob@x.dev' }, 400],
  ] as const
  for (const [body, status] of bad) expect((await j('POST', '/api/users', { cookie: root, body })).status).toBe(status)
  expect((await j('POST', '/api/users', { cookie: root, body: 'null' })).status).toBe(400)

  const created = await j('POST', '/api/users', { cookie: root, body: { email: ' Bob@x.dev ', password: 'bobpass12' } })
  expect(created.body).toMatchObject({ email: 'bob@x.dev', first_name: '', last_name: '', admin: 0 })
  bobId = created.body.id
  expect((await j('POST', '/api/users', { cookie: root, body: { email: 'BOB@x.dev', password: 'bobpass12' } })).status).toBe(409)
  const eve = await j('POST', '/api/users', { cookie: root, body: { email: 'eve@x.dev', password: 'evepass12', admin: true } })
  expect(eve.body.admin).toBe(1)

  bob = await login('bob@x.dev', 'bobpass12')
  expect((await j('GET', '/api/users', { cookie: bob })).status).toBe(403)
  expect((await j('POST', '/api/users', { cookie: bob, body: { email: 'z', password: 'zzzzzzzz' } })).status).toBe(403)
  expect((await j('GET', '/api/admin/stats', { cookie: bob })).status).toBe(403)
  expect((await j('DELETE', `/api/users/${eve.body.id}`, { cookie: bob })).status).toBe(403)
  expect((await j('PATCH', `/api/users/${eve.body.id}`, { cookie: bob, body: { password: 'hijacked1' } })).status).toBe(403)
  expect((await j('PATCH', `/api/users/${bobId}`, { cookie: bob, body: { password: 'short' } })).status).toBe(400)
  expect((await j('PATCH', `/api/users/${bobId}`, { cookie: bob, body: { admin: true } })).status).toBe(400)
  expect((await j('PATCH', `/api/users/${bobId}`, { cookie: bob, body: [] })).status).toBe(400)
  const other = await login('bob@x.dev', 'bobpass12')
  const changed = await call('PATCH', `/api/users/${bobId}`, { cookie: bob, body: { password: 'bobpass34' } })
  expect(await changed.json()).toEqual({ ok: true })
  expect((await j('GET', '/api/me', { cookie: other })).body.user).toBeNull()
  expect((await j('GET', '/api/me', { cookie: bob })).body.user).toBeNull()
  bob = changed.headers.get('set-cookie')!.split(';')[0]
  expect((await j('GET', '/api/me', { cookie: bob })).body.user).toEqual({ id: bobId, email: 'bob@x.dev', first_name: '', last_name: '', admin: 0, created_at: expect.any(String) })
  // profile: names and email, own or by an admin; the session survives an email change
  expect((await j('PATCH', `/api/users/${bobId}`, { cookie: bob, body: { email: 'EVE@x.dev' } })).status).toBe(409)
  expect((await j('PATCH', `/api/users/${bobId}`, { cookie: bob, body: { email: ' ' } })).status).toBe(400)
  expect((await j('PATCH', `/api/users/${bobId}`, { cookie: bob, body: { first_name: 'x'.repeat(101) } })).status).toBe(400)
  expect((await j('PATCH', `/api/users/${bobId}`, { cookie: bob, body: { first_name: ' Bob ', last_name: 'Stone', email: 'Bobby@x.dev' } })).status).toBe(200)
  expect((await j('GET', '/api/me', { cookie: bob })).body.user).toMatchObject({ first_name: 'Bob', last_name: 'Stone', email: 'bobby@x.dev' })
  expect((await j('PATCH', `/api/users/${bobId}`, { cookie: root, body: { email: 'bob@x.dev', last_name: '' } })).status).toBe(200)
  expect((await j('PATCH', `/api/users/${bobId}`, { cookie: bob, body: { first_name: null, email: null } })).status).toBe(200) // null: unchanged
  expect((await j('GET', '/api/me', { cookie: bob })).body.user).toMatchObject({ first_name: 'Bob', last_name: '', email: 'bob@x.dev' })
  expect((await j('POST', '/api/users', { cookie: root, body: { email: 'n@x.dev', password: 'longenough', last_name: 'y'.repeat(101) } })).status).toBe(400)
  const [name, value] = bob.split('=')
  expect((await j('GET', '/api/projects', { cookie: `${name}=${value.replace(/^./, (ch) => ch === 'a' ? 'b' : 'a')}` })).status).toBe(401)
  await login('bob@x.dev', 'bobpass34')

  const meId = (await j('GET', '/api/me', { cookie: root })).body.user.id
  expect((await j('PATCH', `/api/users/${meId}`, { cookie: root, body: { admin: false } })).status).toBe(400)
  expect((await j('DELETE', `/api/users/${meId}`, { cookie: root })).status).toBe(400)
  expect((await j('PATCH', '/api/users/nope', { cookie: root, body: {} })).status).toBe(404)
  const eveOld = await login('eve@x.dev', 'evepass12')
  const byAdmin = await call('PATCH', `/api/users/${eve.body.id}`, { cookie: root, body: { admin: false, password: 'evepass34' } })
  expect(byAdmin.headers.get('set-cookie')).toBeNull()
  expect((await j('GET', '/api/me', { cookie: eveOld })).body.user).toBeNull()
  expect((await j('GET', '/api/me', { cookie: root })).body.user.email).toBe('root@x.dev')
  const eveCookie = await login('eve@x.dev', 'evepass34')
  expect((await j('GET', '/api/me', { cookie: eveCookie })).body.user.admin).toBe(0)
  expect((await j('DELETE', `/api/users/${eve.body.id}`, { cookie: root })).body).toEqual({ ok: true })
  // a signed cookie for a deleted user is no session
  expect((await j('GET', '/api/projects', { cookie: eveCookie })).status).toBe(401)

  const list = await j('GET', '/api/users', { cookie: root })
  expect(list.body.map((u: any) => u.email)).toEqual(['root@x.dev', 'bob@x.dev'])
  expect(list.body[1]).toMatchObject({ projects: 0, tasks: 0, last_active: null })
})

test('projects CRUD and ownership', async () => {
  project = (await j('POST', '/api/projects', { cookie: root, body: { title: 'Alpha', description: 'first' } })).body.id
  const blank = (await j('POST', '/api/projects', { cookie: root, body: 'garbage' })).body.id
  expect((await j('GET', `/api/projects/${blank}`, { cookie: root })).body.project).toMatchObject({ title: '', description: '' })

  expect((await j('PUT', `/api/projects/${project}`, { cookie: root, body: { title: 'Alpha 2' } })).body).toEqual({ ok: true })
  expect((await j('PUT', `/api/projects/${project}`, { cookie: root, body: '"x"' })).status).toBe(400)
  const got = await j('GET', `/api/projects/${project}`, { cookie: root })
  expect(got.body.project).toMatchObject({ title: 'Alpha 2', description: 'first' })

  for (const [m, body] of [['GET'], ['PUT', {}], ['DELETE'], ['POST', {}]] as const) {
    const url = m === 'POST' ? `/api/projects/${project}/tasks` : `/api/projects/${project}`
    expect((await j(m, url, { cookie: bob, body })).status).toBe(404)
  }
  expect((await j('GET', '/api/projects/missing', { cookie: root })).status).toBe(404)
  expect((await j('GET', '/api/projects', { cookie: bob })).body).toEqual([])

  taskId = (await j('POST', `/api/projects/${project}/tasks`, { cookie: root })).body.id
  await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: { title: 'Fix login' } })
  await j('POST', `/api/projects/${project}/tasks`, { cookie: root, body: {} })
  const list = await j('GET', '/api/projects', { cookie: root })
  expect(list.body.find((p: any) => p.id === project).tasks).toBe(2)
  const filtered = await j('GET', `/api/projects/${project}?q=login`, { cookie: root })
  expect(filtered.body.tasks.map((t: any) => t.id)).toEqual([taskId])

  expect((await j('DELETE', `/api/projects/${blank}`, { cookie: root })).body).toEqual({ ok: true })
  expect((await j('GET', `/api/projects/${blank}`, { cookie: root })).status).toBe(404)
})

test('task edits validate and are owner-only', async () => {
  expect((await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: { status: 'weird' } })).status).toBe(400)
  expect((await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: { input: 'nope' } })).status).toBe(400)
  expect((await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: 5 })).status).toBe(400)
  expect((await j('PUT', `/api/tasks/${taskId}`, { cookie: bob, body: {} })).status).toBe(404)
  expect((await j('DELETE', `/api/tasks/${taskId}`, { cookie: bob })).status).toBe(404)
  const input = [{ type: 'paragraph', content: [{ type: 'text', text: 'Do it', styles: {} }] }]
  expect((await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: { status: 'ready', input } })).body).toEqual({ ok: true })
  const t = (await j('GET', `/api/tasks/${taskId}`)).body.task
  expect(t).toMatchObject({ title: 'Fix login', status: 'ready', input })
})

test('templates: create, list, copy into a task with files', async () => {
  tplId = (await j('POST', '/api/templates', { cookie: root })).body.id
  const up = await j('POST', `/api/tasks/${tplId}/files`, { cookie: root, body: form('../.hidden notes.txt', 10) })
  expect(up.status).toBe(200)
  expect(up.body).toMatchObject({ name: '../.hidden notes.txt', size: 10 })
  expect(up.body.url).toMatch(new RegExp(`^/files/${tplId}/[\\w-]+/__\\.hidden_notes\\.txt$`))
  const input = [{ type: 'file', props: { url: up.body.url, name: 'notes' } }]
  await j('PUT', `/api/tasks/${tplId}`, { cookie: root, body: { title: 'Bug report', input } })

  expect((await j('GET', '/api/templates', { cookie: root })).body.map((t: any) => t.id)).toEqual([tplId])
  expect((await j('GET', '/api/templates?q=zzz', { cookie: root })).body).toEqual([])
  expect((await j('GET', '/api/templates', { cookie: bob })).body).toEqual([])

  const copy = (await j('POST', `/api/projects/${project}/tasks`, { cookie: root, body: { template: tplId, suffix: 'Sep 23' } })).body.id
  const t = (await j('GET', `/api/tasks/${copy}`, { cookie: root })).body.task
  expect(t.title).toBe('Bug report · Sep 23')
  expect(t.input[0].props.url).toBe(up.body.url.replace(tplId, copy))
  expect((await call('GET', t.input[0].props.url)).status).toBe(200)

  const dated = (await j('POST', `/api/projects/${project}/tasks`, { cookie: root, body: { template: tplId } })).body.id
  expect((await j('GET', `/api/tasks/${dated}`)).body.task.title).toMatch(/^Bug report · \d{4}-\d\d-\d\d$/)

  const bare = (await j('POST', '/api/templates', { cookie: root })).body.id
  const fromBare = (await j('POST', `/api/projects/${project}/tasks`, { cookie: root, body: { template: bare } })).body.id
  expect((await j('GET', `/api/tasks/${fromBare}`)).body.task).toMatchObject({ title: '', input: [] })

  expect((await j('POST', `/api/projects/${project}/tasks`, { cookie: root, body: { template: taskId } })).status).toBe(404)
  expect((await j('POST', `/api/projects/${project}/tasks`, { cookie: root, body: { template: 'nope' } })).status).toBe(404)
  const bobProject = (await j('POST', '/api/projects', { cookie: bob, body: {} })).body.id
  expect((await j('POST', `/api/projects/${bobProject}/tasks`, { cookie: bob, body: { template: tplId } })).status).toBe(404)
})

test('public task view: owner flag, templates hidden', async () => {
  const anon = await j('GET', `/api/tasks/${taskId}`)
  expect(anon.body).toMatchObject({ owner: false, project: null, runs: [] })
  expect(anon.body.task).not.toHaveProperty('user_id')
  expect(anon.body.task).not.toHaveProperty('project_id')
  const own = await j('GET', `/api/tasks/${taskId}`, { cookie: root })
  expect(own.body).toMatchObject({ owner: true, project: { id: project, title: 'Alpha 2' } })
  expect((await j('GET', `/api/tasks/${taskId}`, { cookie: bob })).body.owner).toBe(false)

  expect((await j('GET', `/api/tasks/${tplId}`)).status).toBe(404)
  expect((await j('GET', `/api/tasks/${tplId}`, { cookie: bob })).status).toBe(404)
  expect((await j('GET', `/api/tasks/${tplId}`, { cookie: root })).body).toMatchObject({ owner: true, project: null })
  expect((await j('GET', '/api/tasks/missing')).status).toBe(404)

  db.prepare(`insert into tasks (id, title, input, created_at, updated_at) values ('orphan', 'O', '[]', '', '')`).run()
  expect((await j('GET', '/api/tasks/orphan')).body.owner).toBe(false)
})

test('search', async () => {
  const all = (await j('GET', '/api/search', { cookie: root })).body
  expect(all.find((r: any) => r.id === project)).toMatchObject({ type: 'project', sub: 'first' })
  expect(all.find((r: any) => r.id === tplId)).toMatchObject({ type: 'template', sub: null })
  expect(all.find((r: any) => r.id === taskId)).toMatchObject({ type: 'task', sub: 'Alpha 2' })
  const hit = (await j('GET', '/api/search?q=%20login%20', { cookie: root })).body
  expect(hit.map((r: any) => r.id)).toEqual([taskId])
  expect((await j('GET', '/api/search', { cookie: bob })).body.map((r: any) => r.type)).toEqual(['project'])
  expect(all.find((r: any) => r.id === taskId).status).toBe('ready')
  expect(all.find((r: any) => r.id === tplId).status).toBeNull()
  expect(all.find((r: any) => r.id === project).status).toBeNull()

  // recent: last visited tasks first, in order; templates, unknown and other people's ids dropped; no duplicates
  const recent = (await j('GET', `/api/search?recent=${tplId},missing,${taskId}`, { cookie: root })).body
  expect(recent[0]).toMatchObject({ id: taskId, type: 'task', recent: 1, sub: 'Alpha 2' })
  expect(recent.filter((r: any) => r.id === taskId)).toHaveLength(1)
  expect(recent.find((r: any) => r.id === tplId).recent).toBeUndefined()
  expect((await j('GET', `/api/search?q=zzz&recent=${taskId}`, { cookie: root })).body).toEqual([])
  expect((await j('GET', `/api/search?recent=${taskId}`, { cookie: bob })).body.map((r: any) => r.id)).not.toContain(taskId)
})

test('active: in-progress tasks of the signed-in user', async () => {
  expect((await j('GET', '/api/active')).status).toBe(401)
  expect((await j('GET', '/api/active', { cookie: root })).body).toEqual([])
  await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: { status: 'in_progress' } })
  expect((await j('GET', '/api/active', { cookie: root })).body).toEqual([{ id: taskId, title: 'Fix login' }])
  expect((await j('GET', '/api/active', { cookie: bob })).body).toEqual([])
  await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: { status: 'ready' } })
})

test('archive: tasks by status, projects by flag; nothing is deleted', async () => {
  const count = async () => (await j('GET', '/api/projects', { cookie: root })).body.find((p: any) => p.id === project)
  const before = await count()
  expect(before).toMatchObject({ archived: 0 })
  expect((await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: { status: 'archived' } })).body).toEqual({ ok: true })
  expect(await count()).toMatchObject({ tasks: before.tasks - 1 })
  expect((await j('GET', `/api/projects/${project}`, { cookie: root })).body.tasks.find((t: any) => t.id === taskId).status).toBe('archived')
  expect((await j('PUT', `/api/projects/${project}`, { cookie: root, body: { archived: true } })).body).toEqual({ ok: true })
  expect(await count()).toMatchObject({ archived: 1, title: 'Alpha 2' })
  await j('PUT', `/api/projects/${project}`, { cookie: root, body: { archived: 'false' } }) // only true archives
  expect(await count()).toMatchObject({ archived: 0 })
  await j('PUT', `/api/projects/${project}`, { cookie: root, body: { archived: true } })
  expect((await j('GET', '/api/search?q=alpha', { cookie: root })).body[0]).toMatchObject({ id: project, status: 'archived' })
  await j('PUT', `/api/projects/${project}`, { cookie: root, body: { archived: false, title: 'Alpha 2' } })
  await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: { status: 'ready' } })
  expect(await count()).toMatchObject({ archived: 0, tasks: before.tasks })
})

test('markdown endpoint and /t/:id content negotiation', async () => {
  const md = await call('GET', `/api/tasks/${taskId}/md`, { headers: { host: 'h.dev', 'x-forwarded-proto': 'https' } })
  expect(md.headers.get('content-type')).toMatch(/text\/markdown/)
  const text = await md.text()
  expect(text).toMatch(/^# Fix login\n/)
  expect(text).toContain(`https://h.dev/api/tasks/${taskId}/runs`)
  expect(await (await call('GET', `/api/tasks/${taskId}/md`, { headers: { 'x-forwarded-host': 'f.dev' } })).text())
    .toContain('Page: http://f.dev/t/')
  process.env.PUBLIC_URL = 'https://pub.dev/'
  expect(await (await call('GET', `/t/${taskId}`)).text()).toContain(`Page: https://pub.dev/t/${taskId}`)
  delete process.env.PUBLIC_URL

  for (const accept of ['text/markdown', 'text/html, text/markdown', '*/*']) {
    const res = await call('GET', `/t/${taskId}`, { headers: { accept } })
    expect(res.headers.get('content-type')).toMatch(/text\/markdown/)
  }
  const html = await call('GET', `/t/${taskId}`, { headers: { accept: 'text/html' } })
  expect(html.status).toBe(200)
  expect(html.headers.get('content-type')).toMatch(/text\/html/)
  expect((await call('GET', '/t/missing')).status).toBe(404)
  expect(await (await call('GET', `/t/${tplId}`)).text()).toMatch(/Task not found/)
  expect((await call('GET', `/t/${tplId}`, { headers: { accept: 'text/html' } })).status).toBe(404)
})

test('runs: start, patch, validate', async () => {
  runId = (await j('POST', `/api/tasks/${taskId}/runs`, { body: 'not json' })).body.id
  expect((await j('GET', `/api/tasks/${taskId}`)).body.task.status).toBe('in_progress')
  const r2 = (await j('POST', `/api/tasks/${taskId}/runs`, { body: { summary: 'second' } })).body.id
  expect((await j('POST', '/api/tasks/missing/runs', { body: {} })).status).toBe(404)
  expect((await j('POST', `/api/tasks/${tplId}/runs`, { body: {} })).status).toBe(404)

  expect((await j('PATCH', `/api/tasks/${taskId}/runs/${r2}`, { body: { status: 'draft' } })).status).toBe(400)
  expect((await j('PATCH', `/api/tasks/${taskId}/runs/${r2}`, { body: [] })).status).toBe(400)
  expect((await j('PATCH', `/api/tasks/${taskId}/runs/nope`, { body: {} })).status).toBe(404)
  expect((await j('PATCH', `/api/tasks/${tplId}/runs/${r2}`, { body: {}, cookie: root })).status).toBe(404)
  expect((await j('PATCH', `/api/tasks/${taskId}/runs/${r2}`, { body: { summary: 'renamed' } })).body).toEqual({ ok: true })
  expect((await j('PATCH', `/api/tasks/${taskId}/runs/${r2}`, { body: { status: 'in_progress' } })).body).toEqual({ ok: true })
  expect((await j('PATCH', `/api/tasks/${taskId}/runs/${r2}`, { body: { status: 'failed' } })).body).toEqual({ ok: true })
  const { task, runs } = (await j('GET', `/api/tasks/${taskId}`)).body
  expect(task.status).toBe('failed')
  expect(runs[1]).toMatchObject({ id: r2, status: 'failed', summary: 'renamed' })
  expect(runs[1].finished_at).toBeTruthy()
  expect(runs[0]).toMatchObject({ summary: '', status: 'in_progress', finished_at: null })
})

test('agents create follow-up tasks in the task’s project', async () => {
  const p = (await j('POST', '/api/projects', { cookie: bob, body: { title: 'agent-made' } })).body.id
  const src = (await j('POST', `/api/projects/${p}/tasks`, { cookie: bob })).body.id
  const made = await j('POST', `/api/tasks/${src}/tasks`, { body: { title: ' Follow up ', text: '## Why\n- [ ] do it' }, headers: { host: 'a.dev' } })
  expect(made.status).toBe(200)
  expect(made.body.url).toBe(`http://a.dev/t/${made.body.id}`)
  const t = db.prepare('select * from tasks where id = ?').get(made.body.id) as any
  expect(t).toMatchObject({ project_id: p, user_id: bobId, title: 'Follow up', status: 'draft', template: 0 })
  expect(JSON.parse(t.input).map((b: any) => b.type)).toEqual(['heading', 'checkListItem'])
  expect(t.share_id).toMatch(/^[0-9a-f]{32}$/)
  expect((await j('GET', `/api/projects/${p}`, { cookie: bob })).body.tasks).toHaveLength(2)
  expect((await j('POST', `/api/tasks/${src}/tasks`, { body: { title: 1 } })).status).toBe(400)
  expect((await j('POST', `/api/tasks/${src}/tasks`, { body: [] })).status).toBe(400)
  expect(await j('POST', `/api/tasks/${src}/tasks`, { body: { text: 'a\nb\nc\nd\ne\nf' } })).toEqual({ status: 413, body: { error: 'Spec too long (5 blocks max)' } })
  expect((await j('POST', `/api/tasks/${tplId}/tasks`, { body: {} })).status).toBe(404)
  expect((await j('POST', `/api/tasks/${tplId}/tasks`, { cookie: root, body: {} })).body).toEqual({ error: 'Templates have no project' })
  expect((await j('POST', '/api/tasks/missing/tasks', { body: {} })).status).toBe(404)
  expect((await j('POST', `/api/tasks/${src}/tasks`, { body: {} })).status).toBe(200)
  expect(await j('POST', `/api/tasks/${src}/tasks`, { body: {} })).toEqual({ status: 409, body: { error: 'Task limit reached (3 per project)' } })
})

test('run items: every kind, validation, multipart', async () => {
  const url = `/api/tasks/${taskId}/runs/${runId}/items`
  const ok = [
    { kind: 'log', text: 'cloned' },
    { kind: 'markdown', text: '# hi' },
    { kind: 'link', url: 'https://x.dev/pr/1', title: 'PR' },
    { kind: 'file', url: '/files/a/b/c.zip' },
    { kind: 'image', url: 'http://x.dev/a.png' },
    { kind: 'html', title: 'H', html: '<b>x</b>' },
  ]
  for (const body of ok) {
    const res = await j('POST', url, { body })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject(body)
    expect(typeof res.body.id).toBe('number')
  }
  const diagram = await j('POST', url, { body: { kind: 'diagram', diagram: { nodes: [{ id: 'a' }], edges: 'x', extra: 1 } } })
  expect(diagram.body.diagram).toEqual({ kind: 'flowchart', nodes: [{ id: 'a', shape: 'process', label: '' }], edges: [] })
  const er = await j('POST', url, { body: { kind: 'diagram', diagram: { kind: 'er', nodes: [], edges: [{ from: 'a', to: 'b' }] } } })
  expect(er.body.diagram).toEqual({ kind: 'er', nodes: [], edges: [{ from: 'a', to: 'b' }] })

  const bad = [
    { kind: 'video' },
    {},
    { kind: 'link', url: 'javascript:alert(1)' },
    { kind: 'image' },
    { kind: 'file', url: 'files/x' },
    { kind: 'diagram' },
    { kind: 'diagram', diagram: { nodes: 'a' } },
  ]
  for (const body of bad) expect((await j('POST', url, { body })).status).toBe(400)
  expect((await j('POST', url, { body: 'null' })).status).toBe(400)

  const img = await j('POST', url, { body: form('shot.png', 20, 'image/png', 'Home page') })
  expect(img.body).toMatchObject({ kind: 'image', name: 'shot.png', mime: 'image/png', caption: 'Home page', size: 20 })
  const file = await j('POST', url, { body: form('log.txt', 5, 'text/plain') })
  expect(file.body.kind).toBe('file')
  expect(file.body).not.toHaveProperty('caption')
  const empty = new FormData()
  empty.append('file', 'not a file')
  expect((await j('POST', url, { body: empty })).status).toBe(400)
  expect((await j('POST', `/api/tasks/${taskId}/runs/nope/items`, { body: { kind: 'log' } })).status).toBe(404)

  const runs = (await j('GET', `/api/tasks/${taskId}`)).body.runs
  const items = runs.find((r: any) => r.id === runId).items
  expect(items.map((i: any) => i.kind)).toEqual(['log', 'markdown', 'link', 'file', 'image', 'html', 'diagram', 'diagram', 'image', 'file'])
  expect(items[0]).not.toHaveProperty('run_id')
  expect(items[0].data).toEqual({ text: 'cloned' })

  const served = await call('GET', img.body.url)
  expect(served.status).toBe(200)
  expect(served.headers.get('content-security-policy')).toMatch(/^sandbox;/)
  expect(served.headers.get('x-content-type-options')).toBe('nosniff')
  expect(await served.text()).toBe('x'.repeat(20))
})

test('read-only share: no task id anywhere, mentions as text, files by share id', async () => {
  const other = (await j('POST', `/api/projects/${project}/tasks`, { cookie: root })).body.id
  const input = [{ type: 'paragraph', content: [{ type: 'text', text: 'see ' }, { type: 'mention', props: { id: other, title: 'Other' } }] }]
  await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: { input } })
  await j('POST', `/api/tasks/${taskId}/runs/${runId}/items`, { body: { kind: 'markdown', type: 'mention', text: `task /t/${taskId}, read /t/${other}, id ${other}, old /t/0a1b2c3d-0000-4000-8000-00000000abcd` } })
  const sid = (await j('GET', `/api/tasks/${taskId}`)).body.task.share_id
  expect(sid).toMatch(/^[0-9a-f]{32}$/)

  const res = await call('GET', `/api/share/${sid}`)
  const raw = await res.text()
  expect(raw).not.toContain(taskId)
  expect(raw).not.toContain(other)
  const shared = JSON.parse(raw)
  expect(shared).toMatchObject({ owner: false, project: null, task: { id: sid, title: 'Fix login' } })
  expect(shared.task).not.toHaveProperty('share_id')
  expect(shared.task.input[0].content[1]).toEqual({ type: 'text', text: '@Other', styles: {} })
  expect(raw).toContain(`task /s/${sid}, read /t/hidden, id hidden, old /t/hidden`)
  const echoed = shared.runs.flatMap((r: any) => r.items).find((i: any) => i.kind === 'markdown' && i.data.type)
  expect(echoed.data.text).toMatch(/^task /) // item data may carry any field: only input mentions become text
  const img = shared.runs.flatMap((r: any) => r.items).find((i: any) => i.data.name === 'shot.png')
  expect(img.data.url.startsWith(`/files/${sid}/`)).toBe(true)
  expect(await (await call('GET', img.data.url)).text()).toBe('x'.repeat(20))

  const md = await (await call('GET', `/api/tasks/${taskId}/md`, { headers: { host: 'h.dev' } })).text()
  expect(md).toContain(`see [@Other](http://h.dev/t/${other})`)
  expect(md).toContain('@links are other specdrop tasks')
  expect((await call('GET', `/s/${sid}`)).status).toBe(200)
  expect((await call('GET', '/s/nope')).status).toBe(404)
  expect((await j('GET', '/api/share/nope')).status).toBe(404)
  expect((await j('GET', `/api/share/${taskId}`)).status).toBe(404) // the task id is not a share id
  db.prepare('update tasks set share_id = ? where id = ?').run('tplshare', tplId)
  expect((await j('GET', '/api/share/tplshare')).status).toBe(404)
  await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: { input: [] } })
  await j('DELETE', `/api/tasks/${other}`, { cookie: root })
})

test('uploads: missing field, size limit, task quota', async () => {
  const t = (await j('POST', `/api/projects/${project}/tasks`, { cookie: root })).body.id
  const url = `/api/tasks/${t}/files`
  expect((await j('POST', url, { body: new FormData() })).status).toBe(400)
  const big = await j('POST', url, { body: form('big.bin', 1100) })
  expect(big).toEqual({ status: 413, body: { error: 'File larger than 0.001MB' } })
  expect((await j('POST', url, { body: form('a.bin', 900) })).status).toBe(200)
  expect((await j('POST', url, { body: form('b.bin', 900) })).status).toBe(200)
  expect((await j('POST', url, { body: form('c.bin', 900) })).body.error).toBe('Task storage quota exceeded')
  expect((await j('POST', '/api/tasks/missing/files', { body: form('a', 1) })).status).toBe(404)
})

test('videos: own size limit, type from the extension, video items', async () => {
  const t = (await j('POST', `/api/projects/${project}/tasks`, { cookie: root })).body.id
  const up = await j('POST', `/api/tasks/${t}/files`, { body: form('clip.MP4', 1100) }) // over MAX_FILE, under MAX_VIDEO
  expect(up).toMatchObject({ status: 200, body: { name: 'clip.MP4', mime: 'video/mp4' } })
  expect((await j('POST', `/api/tasks/${t}/files`, { body: form('x.bin', 1100) })).status).toBe(413)
  const run = (await j('POST', `/api/tasks/${t}/runs`)).body.id
  const url = `/api/tasks/${t}/runs/${run}/items`
  const vid = await j('POST', url, { body: form('rec.webm', 10, 'video/webm', 'Recording') })
  expect(vid.body).toMatchObject({ kind: 'video', mime: 'video/webm', caption: 'Recording' })
  expect((await j('POST', url, { body: { kind: 'video', url: up.body.url } })).body.kind).toBe('video')
  expect((await j('POST', url, { body: { kind: 'video', url: 'data:video/mp4,x' } })).status).toBe(400)
  const served = await call('GET', up.body.url, { headers: { range: 'bytes=0-9' } })
  expect(served.status).toBe(206) // seeking needs ranges
  expect(served.headers.get('content-type')).toBe('video/mp4')
  await j('DELETE', `/api/tasks/${t}`, { cookie: root })
})

test('/files 404, traversal and headers', async () => {
  const miss = await call('GET', '/files/nope/x.txt')
  expect(miss.status).toBe(404)
  expect(await miss.text()).toBe('File not found')
  expect(miss.headers.get('content-security-policy')).toMatch(/sandbox/)
  expect(miss.headers.get('x-content-type-options')).toBe('nosniff')
  expect((await call('GET', '/files/../specdrop.db')).status).toBe(404)
  expect((await call('GET', '/files/%2e%2e/specdrop.db')).status).not.toBe(200)
})

test('body, run and item limits', async () => {
  const big = { summary: 'x'.repeat(5000) }
  expect(await j('POST', `/api/tasks/${taskId}/runs`, { body: big })).toEqual({ status: 413, body: { error: 'Request body too large' } })
  expect((await j('POST', '/api/login', { body: { email: 'x'.repeat(5000) } })).status).toBe(413)
  const multipartElsewhere = await call('POST', '/api/login', { body: form('a', 5000) })
  expect(multipartElsewhere.status).toBe(413)
  const { body: t } = await j('POST', `/api/projects/${project}/tasks`, { cookie: root })
  for (const i of [1, 2, 3]) expect((await j('POST', `/api/tasks/${t.id}/runs`)).status).toBe(200)
  expect(await j('POST', `/api/tasks/${t.id}/runs`)).toEqual({ status: 409, body: { error: 'Run limit reached (3 per task)' } })
  const [r] = (await j('GET', `/api/tasks/${t.id}`)).body.runs
  const items = `/api/tasks/${t.id}/runs/${r.id}/items`
  const posts = await Promise.all(Array.from({ length: 15 }, () => j('POST', items, { body: { kind: 'log', text: 'x' } })))
  expect(posts.filter((p) => p.status === 200)).toHaveLength(11)
  expect(posts.filter((p) => p.status === 409)[0].body).toEqual({ error: 'Output limit reached (11 items per task)' })
  const uploads = () => fs.readdirSync(path.join(DATA_DIR, 'uploads', t.id))
  fs.mkdirSync(path.join(DATA_DIR, 'uploads', t.id), { recursive: true })
  expect((await j('POST', items, { body: form('late.txt', 10) })).status).toBe(409)
  expect(uploads()).toEqual([])
  expect((await j('DELETE', `/api/tasks/${t.id}`, { cookie: root })).status).toBe(200)
})

test('parallel wrong logins are throttled too', async () => {
  await new Promise((r) => setTimeout(r, 1000))
  const res = await Promise.all([1, 2, 3, 4].map(() => call('POST', '/api/login', { body: { email: 'root@x.dev', password: 'nope' } })))
  expect(res.map((r) => r.status).sort()).toEqual([401, 429, 429, 429])
})

test('security and cache headers', async () => {
  const page = await call('GET', '/login')
  expect(page.headers.get('x-frame-options')).toBe('DENY')
  expect(page.headers.get('referrer-policy')).toBe('no-referrer')
  expect(page.headers.get('cache-control')).toBe('no-cache')
  expect(page.headers.get('cross-origin-resource-policy')).toBeNull()
  expect((await call('GET', '/api/me')).headers.get('referrer-policy')).toBe('no-referrer')
  expect((await call('GET', '/files/nope/x.txt')).headers.get('content-security-policy')).toMatch(/sandbox/)
})

test('admin stats shape', async () => {
  const s = (await j('GET', '/api/admin/stats', { cookie: root })).body
  expect(s).toMatchObject({ users: 2, admins: 1, templates: 2, runs: 2 })
  expect(s.projects).toBeGreaterThanOrEqual(2)
  expect(s.items).toBe(11)
  expect(s.storage).toBeGreaterThan(0)
  expect(s.content).toBeGreaterThan(0)
  fs.writeFileSync(path.join(DATA_DIR, 'uploads', '.DS_Store'), 'x') // a stray file isn't a task dir
  const users = (await j('GET', '/api/users', { cookie: root })).body
  expect(users[0].files).toBeGreaterThan(0)
  expect(users.reduce((n: number, u: any) => n + u.files, 0)).toBe(s.storage)
  expect(users.reduce((n: number, u: any) => n + u.content, 0)).toBe(s.content)
  expect(s.tasksByStatus.failed).toBe(1)
  expect(s.runsByStatus).toEqual({ in_progress: 1, failed: 1 })
  expect(s.activity).toHaveLength(14)
  expect(s.activity.at(-1)).toMatchObject({ day: new Date().toISOString().slice(0, 10) })
  expect(s.activity.at(-1).runs).toBe(2)
  expect(s.activity[0]).toMatchObject({ tasks: 0, runs: 0 })
})

test('deletes remove uploads', async () => {
  const dir = (id: string) => path.join(DATA_DIR, 'uploads', id)
  expect(fs.existsSync(dir(taskId))).toBe(true)
  expect((await j('DELETE', `/api/tasks/${taskId}`, { cookie: root })).body).toEqual({ ok: true })
  expect(fs.existsSync(dir(taskId))).toBe(false)
  expect((await j('GET', `/api/tasks/${taskId}`)).status).toBe(404)

  const tasks = (await j('GET', `/api/projects/${project}`, { cookie: root })).body.tasks.map((t: any) => t.id)
  expect(tasks.some((id: string) => fs.existsSync(dir(id)))).toBe(true)
  expect((await j('DELETE', `/api/projects/${project}`, { cookie: root })).body).toEqual({ ok: true })
  expect(tasks.some((id: string) => fs.existsSync(dir(id)))).toBe(false)
  expect((await j('GET', `/api/tasks/${tasks[0]}`)).status).toBe(404)

  const bp = (await j('POST', '/api/projects', { cookie: bob, body: {} })).body.id
  const bt = (await j('POST', `/api/projects/${bp}/tasks`, { cookie: bob })).body.id
  await j('POST', `/api/tasks/${bt}/files`, { body: form('a.txt', 3) })
  expect(fs.existsSync(dir(bt))).toBe(true)
  expect((await j('DELETE', `/api/users/${bobId}`, { cookie: root })).body).toEqual({ ok: true })
  expect(fs.existsSync(dir(bt))).toBe(false)
  expect((await j('GET', `/api/projects/${bp}`, { cookie: root })).status).toBe(404)
  expect((await j('GET', `/api/tasks/${bt}`)).status).toBe(404)
})

test('hashed assets of another build come from the shared volume; missing ones are a plain 404', async () => {
  const old = await call('GET', '/assets/old-build.css')
  expect(old.status).toBe(200)
  expect(await old.text()).toBe('body{}')
  expect(fs.existsSync(path.join(DATA_DIR, 'assets', 'stale.css'))).toBe(false)
  const missing = await call('GET', '/assets/stale.css')
  expect(missing.status).toBe(404)
  expect(missing.headers.get('content-type')).toMatch(/text\/plain/)
  expect(missing.headers.get('cache-control')).toBe('no-store')
})

test('skill, install script, unknown routes, SPA fallback', async () => {
  const skill = await call('GET', '/skill/SKILL.md', { headers: { host: 's.dev' } })
  expect(skill.headers.get('content-type')).toMatch(/text\/markdown/)
  const source = fs.readFileSync(path.join(import.meta.dirname, '../skill/specdrop/SKILL.md'), 'utf8')
  expect(source).toContain('`{{DEFAULT_HOST}}`')
  expect(await skill.text()).toBe(source.replaceAll('{{DEFAULT_HOST}}', 'http://s.dev'))
  const sh = await call('GET', '/install.sh', { headers: { host: 'i.dev' } })
  expect(sh.headers.get('content-type')).toMatch(/text\/plain/)
  const script = await sh.text()
  expect(script).toContain("curl -fsSL 'http://i.dev/skill/SKILL.md'")
  expect(script).toContain('export SPECDROP_HOST=')
  expect(script).toContain('$HOME/.claude/skills')
  expect(script).toContain('$HOME/.agents/skills')
  expect(script).toContain('$HOME/.cursor/skills')
  for (const host of ['x.dev$(id)', "x.dev'", 'x.dev`id`'])
    for (const url of ['/install.sh', '/skill/SKILL.md'])
      expect(await j('GET', url, { headers: { host } })).toEqual({ status: 400, body: { error: 'Bad host' } })

  expect(await j('GET', '/api/nope')).toEqual({ status: 404, body: { error: 'Not found' } })
  expect((await j('DELETE', '/api/projects')).status).toBe(404)

  const p = (await j('POST', '/api/projects', { cookie: root, body: {} })).body.id
  const pages: [string, number][] = [
    ['/', 200], ['/login', 200], ['/templates', 200], ['/admin', 200], ['/nope', 404], ['/a/b/c', 404],
    [`/p/${p}`, 200], ['/p/missing', 404], [`/p/${p}/settings`, 200], ['/p/missing/settings', 404], ['/docs', 200],
    [`/t/${taskId}/settings`, 404], [`/templates/${tplId}`, 200], ['/templates/orphan', 404],
  ]
  for (const [url, status] of pages) {
    const res = await call('GET', url)
    expect([url, res.status]).toEqual([url, status])
    expect(res.headers.get('content-type')).toMatch(/text\/html/)
  }
})

test('unexpected errors become a 500', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  db.prepare(`insert into tasks (id, input, created_at, updated_at) values ('broken', '{', '', '')`).run()
  expect(await j('GET', '/api/tasks/broken')).toEqual({ status: 500, body: { error: 'Internal error' } })
  expect(spy).toHaveBeenCalled()
  spy.mockRestore()
})

test('500s go to BUGSINK_DSN with the route pattern only', async () => {
  const sent = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  db.prepare(`insert into tasks (id, input, created_at, updated_at) values ('secret-uuid', '{', '', '')`).run()
  expect((await call('GET', '/api/tasks/secret-uuid')).status).toBe(500)
  expect(sent).not.toHaveBeenCalled()
  process.env.BUGSINK_DSN = 'not a url'
  expect((await call('GET', '/api/tasks/secret-uuid')).status).toBe(500)
  expect(sent).not.toHaveBeenCalled()
  process.env.BUGSINK_DSN = 'https://k3y@errors.dev/7'
  expect((await call('GET', '/api/tasks/secret-uuid')).status).toBe(500)
  delete process.env.BUGSINK_DSN
  const [url, init] = sent.mock.calls[0] as [string, RequestInit]
  expect(url).toBe('https://errors.dev/api/7/envelope/')
  expect((init.headers as any)['x-sentry-auth']).toContain('sentry_key=k3y')
  const [head, item, event] = String(init.body).split('\n').map((l) => JSON.parse(l))
  expect(head.event_id).toBe(event.event_id)
  expect(item.type).toBe('event')
  expect(event.transaction).toBe('GET /api/tasks/:id')
  expect(event.exception.values[0].type).toBe('SyntaxError')
  expect(event.exception.values[0].stacktrace.frames.length).toBeGreaterThan(0)
  expect(String(init.body)).not.toContain('secret-uuid')
  vi.restoreAllMocks()
})
