import { afterEach, test, expect, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'specdrop-'))
Object.assign(process.env, {
  DATA_DIR, ADMIN_EMAIL: 'Root@x.dev', ADMIN_PASSWORD: 'rootpass1', SESSION_SECRET: 'test-secret',
  MAX_FILE_MB: '0.001', MAX_TASK_MB: '0.002', MAX_BODY_KB: '4', MAX_RUNS: '3', MAX_ITEMS: '11', MAX_PROJECT_TASKS: '12', MAX_TASK_BLOCKS: '5',
})
delete process.env.PUBLIC_URL
// assets of earlier builds on the shared volume: a fresh one is served, one older than a week is pruned on boot
fs.mkdirSync(path.join(DATA_DIR, 'assets'))
fs.writeFileSync(path.join(DATA_DIR, 'assets', 'old-build.css'), 'body{}')
fs.writeFileSync(path.join(DATA_DIR, 'assets', 'stale.css'), 'body{}')
fs.utimesSync(path.join(DATA_DIR, 'assets', 'stale.css'), new Date(0), new Date(0))
const { app, iconHref } = await import('./app.ts')
const { autoArchive, db } = await import('./db.ts')

// a failed assertion mid-test must not leave Date frozen for the rest of the story
afterEach(() => { vi.useRealTimers() })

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
  // logout deletes the session row: a copied cookie stops working too
  expect((await j('GET', '/api/me', { cookie: root })).body.user).toBeNull()
  root = await login('root@x.dev', 'rootpass1')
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
  // your other sessions end, this one stays
  expect((await j('GET', '/api/me', { cookie: other })).body.user).toBeNull()
  expect(changed.headers.get('set-cookie')).toBeNull()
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
  expect((await j('POST', `/api/projects/${project}/tasks`, { cookie: root, body: { template: { id: tplId } } })).status).toBe(404)
  const bobProject = (await j('POST', '/api/projects', { cookie: bob, body: {} })).body.id
  expect((await j('POST', `/api/projects/${bobProject}/tasks`, { cookie: bob, body: { template: tplId } })).status).toBe(404)
})

test('snippets: templates flagged as snippets hand their blocks and files to a task or template', async () => {
  const snip = (await j('POST', '/api/templates', { cookie: root })).body.id
  const into = (await j('POST', '/api/templates', { cookie: root })).body.id // any of your tasks or templates; one without side effects here
  const up = (await j('POST', `/api/tasks/${snip}/files`, { cookie: root, body: form('shot.png', 10, 'image/png') })).body
  const mention = { type: 'mention', props: { id: taskId, title: 'T' } }
  const input = [
    { id: 'b1', type: 'image', props: { url: up.url }, children: [{ id: 'b2', type: 'paragraph', content: [mention] }] },
    { id: 'b3', type: 'paragraph', content: 'plain', children: [] },
  ]
  await j('PUT', `/api/tasks/${snip}`, { cookie: root, body: { title: 'Checklist', input } })
  const insert = (ids: unknown, target = into, cookie = root) => j('POST', `/api/tasks/${target}/snippets`, { cookie, body: { ids } })
  expect((await insert([snip])).status).toBe(404) // not flagged yet
  expect((await j('PUT', `/api/tasks/${snip}`, { cookie: root, body: { snippet: 1 } })).body.error).toBe('snippet must be true or false')
  expect((await j('PUT', `/api/tasks/${snip}`, { cookie: root, body: { snippet: true } })).status).toBe(200)
  expect((await j('PUT', `/api/tasks/${taskId}`, { cookie: root, body: { snippet: true } })).body.error).toBe('Only templates can be snippets')
  const listed = (await j('GET', '/api/templates', { cookie: root })).body
  expect(listed.find((t: any) => t.id === snip).snippet).toBe(1)
  expect(listed.find((t: any) => t.id === tplId).snippet).toBe(0)

  const r = await insert([snip, snip])
  expect(r.status).toBe(200)
  const url = up.url.replace(snip, into)
  // ids dropped at every level (the editor makes new ones), children always an array, mentions keep their task id
  const once = [
    { type: 'image', props: { url }, children: [{ type: 'paragraph', content: [mention], children: [] }] },
    { type: 'paragraph', content: 'plain', children: [] },
  ]
  expect(r.body.blocks).toEqual([...once, ...once])
  expect(await (await call('GET', url)).text()).toBe('x'.repeat(10)) // the file came along
  expect((await insert([snip], snip)).body.blocks[0].props.url).toBe(up.url) // into itself: already there

  for (const ids of [undefined, [], 'x', Array(21).fill(snip)]) expect((await insert(ids)).status).toBe(400)
  expect((await insert(['nope'])).status).toBe(404)
  expect((await insert([tplId])).status).toBe(404) // a template, but not a snippet
  expect((await insert([snip], taskId, bob)).status).toBe(404) // not bob's task
  expect((await insert([snip], taskId, '')).status).toBe(401)
  const bobTpl = (await j('POST', '/api/templates', { cookie: bob })).body.id
  expect((await insert([snip], bobTpl, bob)).status).toBe(404) // not bob's snippet
  expect((await j('PUT', `/api/tasks/${bobTpl}`, { cookie: bob, body: { snippet: true } })).status).toBe(200)
  expect((await insert([bobTpl])).status).toBe(404)

  // the task's storage quota counts the copied files
  await j('POST', `/api/tasks/${snip}/files`, { cookie: root, body: form('a.bin', 1000) })
  for (const name of ['b.bin', 'c.bin']) await j('POST', `/api/tasks/${into}/files`, { cookie: root, body: form(name, 1000) })
  expect((await insert([snip])).body).toEqual({ error: 'Task storage quota exceeded' })
  for (const [id, cookie] of [[snip, root], [into, root], [bobTpl, bob]]) await j('DELETE', `/api/tasks/${id}`, { cookie })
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

test('notes: your own pages, never a template or snippet, closed to task links', async () => {
  const note = (await j('POST', '/api/notes', { cookie: root })).body.id
  const up = (await j('POST', `/api/tasks/${note}/files`, { cookie: root, body: form('cmds.txt', 10) })).body
  await j('PUT', `/api/tasks/${note}`, { cookie: root, body: { title: 'Zebra commands', input: [{ type: 'file', props: { url: up.url } }] } })
  expect((await j('GET', '/api/notes', { cookie: root })).body.map((n: any) => n.id)).toEqual([note])
  expect((await j('GET', '/api/notes?q=zzz', { cookie: root })).body).toEqual([])
  expect((await j('GET', '/api/notes', { cookie: bob })).body).toEqual([])
  expect((await j('GET', '/api/notes')).status).toBe(401)
  expect((await j('GET', '/api/templates', { cookie: root })).body.map((t: any) => t.id)).not.toContain(note)
  expect((await j('GET', '/api/notes', { cookie: root })).body.map((t: any) => t.id)).not.toContain(tplId)
  expect((await j('POST', `/api/projects/${project}/tasks`, { cookie: root, body: { template: note } })).status).toBe(404)
  const named = (await j('POST', '/api/notes', { cookie: root, body: { title: '  from ⌘K ' } })).body.id // the palette's query
  expect((await j('GET', `/api/tasks/${named}`, { cookie: root })).body.task.title).toBe('from ⌘K')
  await j('DELETE', `/api/tasks/${named}`, { cookie: root })
  expect((await j('PUT', `/api/tasks/${note}`, { cookie: root, body: { snippet: true } })).body.error).toBe('Only templates can be snippets')
  // the owner's only: not through a task link, nor to another user
  for (const [method, url, cookie] of [['GET', `/api/tasks/${note}`, ''], ['GET', `/api/tasks/${note}`, bob], ['GET', `/api/tasks/${note}/md`, ''],
    ['POST', `/api/tasks/${note}/runs`, ''], ['PUT', `/api/tasks/${note}`, bob], ['DELETE', `/api/tasks/${note}`, bob]])
    expect((await j(method, url, { cookie, body: method === 'GET' ? undefined : {} })).status, `${method} ${url}`).toBe(404)
  expect((await j('GET', `/api/tasks/${note}`, { cookie: root })).body).toMatchObject({ owner: true, project: null, task: { title: 'Zebra commands', note: 1 } })
  expect((await j('GET', '/api/search?q=zebra', { cookie: root })).body).toEqual([expect.objectContaining({ id: note, type: 'note', status: null })])
  for (const [url, status] of [['/notes', 200], [`/notes/${note}`, 200], [`/templates/${note}`, 404], [`/t/${note}`, 404], [`/notes/${tplId}`, 404], [`/notes/${taskId}`, 404]] as const)
    expect([url, (await call('GET', url)).status]).toEqual([url, status])
  expect((await j('DELETE', `/api/tasks/${note}`, { cookie: root })).status).toBe(200)
  expect((await call('GET', up.url)).status).toBe(404)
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
  expect((await j('GET', '/api/active', { cookie: root })).body).toEqual([{ id: taskId, title: 'Fix login', project: expect.any(String), waiting: 0, progress: null,
    started: null, activity: null, last: null, question: null }])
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
  expect(JSON.parse(t.input).map((b: any) => b.type)).toEqual(['paragraph', 'heading', 'checkListItem'])
  expect(JSON.parse(t.input)[0].content[1]).toEqual({ type: 'mention', props: { id: src, title: 'Untitled task' } })
  expect(t.parent_id).toBe(src)
  expect(t.share_id).toMatch(/^[0-9a-f]{32}$/)
  expect((await j('GET', `/api/projects/${p}`, { cookie: bob })).body.tasks).toHaveLength(2)
  // the source lists it for its owner; its Markdown names it without the link (a write key)
  expect((await j('GET', `/api/tasks/${src}`, { cookie: bob })).body.children).toEqual([{ id: made.body.id, title: 'Follow up', status: 'draft' }])
  expect((await j('GET', `/api/tasks/${src}`)).body.children).toEqual([])
  const md = await (await call('GET', `/api/tasks/${src}/md`)).text()
  expect(md).toContain('## Tasks created from this one\n\nAlready in the project: don’t add them again.\n\n- Follow up (draft)\n')
  expect(md).not.toContain(made.body.id)
  expect((await j('GET', `/api/tasks/${made.body.id}`)).body.task.parent_id).toBeUndefined()
  expect(await (await call('GET', `/api/share/${t.share_id}`)).text()).not.toContain(src)
  expect((await j('POST', `/api/tasks/${src}/tasks`, { body: { title: 1 } })).status).toBe(400)
  expect((await j('POST', `/api/tasks/${src}/tasks`, { body: [] })).status).toBe(400)
  expect(await j('POST', `/api/tasks/${src}/tasks`, { body: { text: '- a\n  - b\n    - c\n- d\n\ne\n\nf' } })).toEqual({ status: 413, body: { error: 'Spec too long (5 blocks max)' } })
  expect((await j('POST', `/api/tasks/${tplId}/tasks`, { body: {} })).status).toBe(404)
  expect((await j('POST', `/api/tasks/${tplId}/tasks`, { cookie: root, body: {} })).body).toEqual({ error: 'Templates have no project' })
  expect((await j('POST', '/api/tasks/missing/tasks', { body: {} })).status).toBe(404)
  for (let n = 2; n < 12; n++) expect((await j('POST', `/api/tasks/${src}/tasks`, { body: {} })).status).toBe(200)
  expect(await j('POST', `/api/tasks/${src}/tasks`, { body: {} })).toEqual({ status: 409, body: { error: 'Task limit reached (12 per project)' } })
})

test('a task whose outcome is tasks: the owner’s switch, a section for the agent, templates pass it on', async () => {
  const p = (await j('POST', '/api/projects', { cookie: bob, body: { title: 'planner' } })).body.id
  const t = (await j('POST', `/api/projects/${p}/tasks`, { cookie: bob })).body.id
  const md = async () => (await call('GET', `/api/tasks/${t}/md`)).text()
  expect(await md()).not.toContain('Outcome: tasks')
  expect((await j('PUT', `/api/tasks/${t}`, { cookie: bob, body: { makes_tasks: 'yes' } })).body.error).toBe('makes_tasks must be true or false')
  expect((await j('PUT', `/api/tasks/${t}`, { body: { makes_tasks: true } })).status).toBe(401)
  await j('PUT', `/api/tasks/${t}`, { cookie: bob, body: { makes_tasks: true } })
  expect(await md()).toContain('Status: draft  \nOutcome: tasks  \n')
  expect(await md()).toContain(`## Outcome: tasks\n\nThe author wants tasks, not the work itself`)
  expect(await md()).toContain(`/api/tasks/${t}/tasks -H 'content-type: application/json'`)
  await j('PUT', `/api/tasks/${t}`, { cookie: bob, body: { title: 'kept', makes_tasks: false } })
  expect(await md()).not.toContain('Outcome: tasks')
  // a template carries it to the tasks made from it
  const tpl = (await j('POST', '/api/templates', { cookie: bob })).body.id
  await j('PUT', `/api/tasks/${tpl}`, { cookie: bob, body: { makes_tasks: true } })
  const made = (await j('POST', `/api/projects/${p}/tasks`, { cookie: bob, body: { template: tpl } })).body.id
  expect((await j('GET', `/api/tasks/${made}`)).body.task.makes_tasks).toBe(1)
  await j('DELETE', `/api/tasks/${tpl}`, { cookie: bob }) // admin stats count templates
})

test('agent tokens: several per user, named; list projects and add tasks, nothing else', async () => {
  const tok = (await j('POST', '/api/users', { cookie: root, body: { email: 'tok@x.dev', password: 'tokpass12' } })).body
  let cookie = await login('tok@x.dev', 'tokpass12')
  expect((await j('POST', '/api/tokens')).status).toBe(401)
  expect((await j('GET', '/api/tokens')).status).toBe(401)
  expect((await j('GET', '/api/tokens', { cookie })).body).toEqual([])
  const made = (await j('POST', '/api/tokens', { cookie, body: { name: ' laptop ' } })).body
  const { token } = made
  expect(made).toEqual({ id: expect.any(String), name: 'laptop', token: expect.stringMatching(/^sd_[\w-]{43}$/), created_at: expect.any(String), last_used_at: null })
  expect(JSON.stringify(db.prepare('select * from tokens where user_id = ?').all(tok.id))).not.toContain(token) // only its hash is kept
  // no name (or no body): "computer N"
  const second = (await j('POST', '/api/tokens', { cookie, body: 'null' })).body
  expect(second.name).toBe('computer 2')
  expect((await j('POST', '/api/tokens', { cookie, body: { name: 'x'.repeat(101) } })).status).toBe(400)
  expect((await j('POST', '/api/tokens', { cookie, body: { name: 5 } })).status).toBe(400)
  const bearer = (t: string, headers = {}) => ({ headers: { authorization: `Bearer ${t}`, ...headers } })

  const p = (await j('POST', '/api/projects', { cookie, body: { title: 'Site', description: 'marketing' } })).body.id
  expect((await j('GET', '/api/projects', bearer(token))).body).toEqual([expect.objectContaining({ id: p, title: 'Site', description: 'marketing', archived: 0, tasks: 0 })])
  expect((await j('GET', '/api/projects', bearer(second.token))).status).toBe(200) // both work
  const listed = (await j('GET', '/api/tokens', { cookie })).body
  expect(listed).toEqual([
    { id: made.id, name: 'laptop', created_at: expect.any(String), last_used_at: expect.any(String) },
    { id: second.id, name: 'computer 2', created_at: expect.any(String), last_used_at: expect.any(String) },
  ])
  expect(JSON.stringify(listed)).not.toMatch(/sd_|hash/)
  const task = await j('POST', `/api/projects/${p}/tasks`, { ...bearer(token, { host: 'a.dev' }), body: { title: ' Via token ', text: '- [ ] one' } })
  expect(task.body.url).toBe(`http://a.dev/t/${task.body.id}`)
  const t = db.prepare('select * from tasks where id = ?').get(task.body.id) as any
  expect(t).toMatchObject({ project_id: p, user_id: tok.id, title: 'Via token', status: 'draft' })
  expect(JSON.parse(t.input).map((b: any) => b.type)).toEqual(['checkListItem'])
  expect((await j('POST', `/api/projects/${p}/tasks`, { ...bearer(token), body: { text: 1 } })).status).toBe(400)
  expect((await j('POST', `/api/projects/${p}/tasks`, { ...bearer(token), body: { text: 'a\n\nb\n\nc\n\nd\n\ne\n\nf' } })).status).toBe(413)
  expect((await j('POST', `/api/projects/${p}/tasks`, { ...bearer(token), body: 'null' })).status).toBe(200) // no body: a blank task, as from the web
  // the token opens those two routes only, and only for its own user
  expect((await j('POST', `/api/projects/${project}/tasks`, { ...bearer(token), body: {} })).status).toBe(404)
  for (const [m, url] of [['GET', `/api/projects/${p}`], ['DELETE', `/api/projects/${p}`], ['GET', '/api/templates'], ['POST', '/api/tokens'],
    ['GET', '/api/tokens'], ['DELETE', `/api/tokens/${made.id}`]] as const)
    expect((await j(m, url, bearer(token))).status).toBe(401)
  expect((await j('GET', '/api/me', bearer(token))).body.user).toBeNull()
  expect((await j('GET', '/api/projects', bearer('sd_nope'))).status).toBe(401)
  expect((await j('GET', '/api/projects', { headers: { authorization: token } })).status).toBe(401)

  // revoke one, the other keeps working; someone else can't revoke yours
  expect((await j('DELETE', `/api/tokens/${made.id}`, { cookie: root })).status).toBe(404)
  expect((await j('DELETE', `/api/tokens/${made.id}`, { cookie })).body).toEqual({ ok: true })
  expect((await j('DELETE', `/api/tokens/${made.id}`, { cookie })).status).toBe(404)
  expect((await j('GET', '/api/projects', bearer(token))).status).toBe(401)
  expect((await j('GET', '/api/projects', bearer(second.token))).status).toBe(200)
  expect((await j('GET', '/api/tokens', { cookie })).body.map((k: any) => k.id)).toEqual([second.id])
  // a password change and log out everywhere end all of them; a blank name skips the "computer N" still in use
  const third = (await j('POST', '/api/tokens', { cookie })).body
  expect(third.name).toBe('computer 3')
  let again = third.token
  await j('PATCH', `/api/users/${tok.id}`, { cookie, body: { password: 'tokpass34' } })
  for (const k of [again, second.token]) expect((await j('GET', '/api/projects', bearer(k))).status).toBe(401)
  expect((await j('GET', '/api/tokens', { cookie })).body).toEqual([])
  again = (await j('POST', '/api/tokens', { cookie })).body.token
  await j('POST', '/api/logout-all', { cookie })
  expect((await j('GET', '/api/projects', bearer(again))).status).toBe(401)
  cookie = await login('tok@x.dev', 'tokpass34')
  expect((await j('GET', '/api/tokens', { cookie })).body).toEqual([])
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

  const html = items.find((i: any) => i.kind === 'html').id
  const page = await call('GET', `/api/tasks/${taskId}/items/${html}/html`)
  expect(page.headers.get('content-type')).toMatch(/^text\/plain/)
  expect(page.headers.get('content-security-policy')).toBe('sandbox')
  expect(await page.text()).toBe('<b>x</b>')
  // not html, another task's item (even for its owner)
  for (const [u, cookie] of [[`${taskId}/items/${items[0].id}`, ''], [`${tplId}/items/${html}`, root]])
    expect((await call('GET', `/api/tasks/${u}/html`, { cookie })).status).toBe(404)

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
  // a mention in the owner's mind map notes is text in the share too
  // (the task is at its item cap: added straight to the DB, then edited like the owner does)
  const mapId = Number(db.prepare(`insert into items (run_id, kind, data, created_at) values (?, 'mindmap', '{"title":"","root":{"id":"n0","label":"m","children":[]}}', '')`).run(runId).lastInsertRowid)
  const map = { id: mapId }
  await j('PUT', `/api/tasks/${taskId}/runs/${runId}/items/${map.id}`, { cookie: root, body: { root: { label: 'm', blocks: input } } })
  const again = await (await call('GET', `/api/share/${sid}`)).text()
  expect(again).not.toContain(other)
  expect(JSON.parse(again).runs.flatMap((r: any) => r.items).find((i: any) => i.kind === 'mindmap').data.root.blocks[0].content[1]).toEqual({ type: 'text', text: '@Other', styles: {} })
  await j('DELETE', `/api/tasks/${taskId}/runs/${runId}/items/${map.id}`, { cookie: root })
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
  expect((await j('POST', url, { body: form('c.bin', 900) })).body.error).toBe('Storage quota exceeded (0.002MB per task or project)')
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
  expect(s).toMatchObject({ users: 3, admins: 1, templates: 2, runs: 2 })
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
  expect((await call('GET', '/profile')).status).toBe(200)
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

let kim = ''
test('log out everywhere ends every session of the user', async () => {
  await j('POST', '/api/users', { cookie: root, body: { email: 'kim@x.dev', password: 'kimpass12' } })
  kim = await login('kim@x.dev', 'kimpass12')
  const a = await login('kim@x.dev', 'kimpass12'), b = await login('kim@x.dev', 'kimpass12')
  expect((await j('POST', '/api/logout-all')).status).toBe(401)
  expect((await call('POST', '/api/logout-all', { cookie: a })).headers.get('set-cookie')).toMatch(/sid=;/)
  for (const c of [a, b, kim]) expect((await j('GET', '/api/me', { cookie: c })).body.user).toBeNull()
  kim = await login('kim@x.dev', 'kimpass12')
  // sessions expire after 30 days even with a valid cookie
  db.prepare(`update sessions set created_at = '2000-01-01T00:00:00.000Z' where id in (select id from sessions order by created_at desc limit 1)`).run()
  expect((await j('GET', '/api/me', { cookie: kim })).body.user).toBeNull()
  kim = await login('kim@x.dev', 'kimpass12')
})

test('login throttle is per IP + email, with a cap per email', async () => {
  await j('POST', '/api/users', { cookie: root, body: { email: 'max@x.dev', password: 'maxpass12' } })
  const as = (ip: string, password: string, email = 'max@x.dev') => j('POST', '/api/login', { body: { email, password }, headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` } })
  const t0 = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(t0)
  expect((await as('1.1.1.1', 'wrong')).status).toBe(401)
  expect((await as('1.1.1.1', 'maxpass12')).status).toBe(429)
  expect((await as('2.2.2.2', 'maxpass12')).status).toBe(200) // another IP isn't slowed down
  expect((await as('1.1.1.1', 'rootpass1', 'root@x.dev')).status).toBe(200) // nor another account
  for (let i = 0; i < 19; i++) expect((await as(`3.3.3.${i}`, 'wrong')).status).toBe(401) // 20 with 1.1.1.1's
  expect((await as('4.4.4.4', 'maxpass12')).status).toBe(429) // rotating IPs hits the per-email cap
  vi.setSystemTime(t0 + 601e3)
  expect((await j('POST', '/api/login', { body: { email: 'max@x.dev', password: 'maxpass12' }, headers: { 'cf-connecting-ip': '4.4.4.4' } })).status).toBe(200)
  // throttle keys keep only the first 254 characters of an email: two long emails that share them share a bucket
  const long = 'x'.repeat(254)
  expect((await as('10.1.1.1', 'wrong', `${long}a`)).status).toBe(401)
  expect((await as('10.1.1.1', 'wrong', `${long}b`)).status).toBe(429)
  // an empty first X-Forwarded-For entry falls back to the socket address ('direct' here), not a shared ''
  const blank = (xff?: string) => j('POST', '/api/login', { body: { email: 'xff@x.dev', password: 'wrong' }, headers: xff ? { 'x-forwarded-for': xff } : {} })
  expect((await blank(', 10.2.2.2')).status).toBe(401)
  expect((await blank()).status).toBe(429)
  // one IP spraying a password over many accounts stops at 100 failures
  for (let i = 0; i < 100; i++) expect((await as('5.5.5.5', 'wrong', `u${i}@x.dev`)).status).toBe(401)
  expect((await as('5.5.5.5', 'maxpass12')).status).toBe(429)
  expect((await as('6.6.6.6', 'maxpass12')).status).toBe(200)
  // a real login doesn't reset the per-email count
  vi.setSystemTime(t0 + 1202e3)
  for (let i = 0; i < 19; i++) await as(`7.7.7.${i}`, 'wrong')
  expect((await as('8.8.8.8', 'maxpass12')).status).toBe(200)
  expect((await as('9.9.9.9', 'wrong')).status).toBe(401)
  expect((await as('8.8.8.8', 'maxpass12')).status).toBe(429)
  vi.useRealTimers()
})

test('healthz: DB and free disk', async () => {
  const ok = await call('GET', '/healthz')
  expect(ok.status).toBe(200)
  expect(ok.headers.get('cache-control')).toBe('no-store')
  expect(await ok.json()).toMatchObject({ ok: true, free: expect.any(Number) })
  const full = vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 1, bsize: 4096 } as any)
  expect(await j('GET', '/healthz')).toEqual({ status: 503, body: { ok: false, free: 4096 } })
  full.mockRestore()
})

test('run metrics, heartbeat, stale runs, questions and answers, project stats, agent context', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'metrics' } })).body.id
  const t = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim })).body.id
  await j('PUT', `/api/tasks/${t}`, { cookie: kim, body: { title: 'Measured' } })
  for (const body of [{ agent: 5 }, { model: 'x'.repeat(101) }, { tokens: -1 }, { tokens: 1.5 }, { cost: 'a' }, { cost: -0.1 }, { input_tokens: -1 }, { output_tokens: '5' }])
    expect((await j('POST', `/api/tasks/${t}/runs`, { body })).status).toBe(400)
  const r = (await j('POST', `/api/tasks/${t}/runs`, { body: { agent: ' claude-code ', model: 'opus' } })).body.id
  const blank = await j('POST', `/api/tasks/${t}/runs`, { body: 'null' }) // a `null` body is no body, not a 500
  expect(blank.status).toBe(200)
  db.prepare('delete from runs where id = ?').run(blank.body.id)
  expect((await j('PATCH', `/api/tasks/${t}/runs/${r}`, { body: { tokens: -5 } })).status).toBe(400)
  await j('PATCH', `/api/tasks/${t}/runs/${r}`, { body: { agent: '  ', model: '' } }) // blank keeps what the run has
  expect((await j('GET', `/api/tasks/${t}/runs/${r}`)).body).toMatchObject({ agent: 'claude-code', model: 'opus' })
  const other = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim })).body.id
  const done = (await j('POST', `/api/tasks/${other}/runs`, { body: {} })).body.id
  await j('PATCH', `/api/tasks/${other}/runs/${done}`, { body: { status: 'done' } })
  const idle = (await j('POST', `/api/tasks/${other}/runs`, { body: {} })).body.id
  // started by an older build during a deploy: no last_activity_at, so created_at counts
  db.prepare(`update runs set last_activity_at = null, created_at = '2000-01-01T00:00:00.000Z' where id = ?`).run(idle)
  expect((await j('GET', `/api/tasks/${other}`)).body.runs.find((x: any) => x.id === idle).stale).toBe(true)
  // a finished run's recent activity doesn't keep a task whose open run went stale in the bar
  expect((await j('GET', '/api/active', { cookie: kim })).body.map((x: any) => x.id)).not.toContain(other)

  // stale: an in_progress run with no item or PATCH for STALE_MINUTES; it leaves the quick access bar
  expect((await j('GET', '/api/active', { cookie: kim })).body.map((x: any) => x.id)).toContain(t)
  db.prepare(`update runs set last_activity_at = '2000-01-01T00:00:00.000Z' where id = ?`).run(r)
  expect((await j('GET', `/api/tasks/${t}`)).body.runs[0]).toMatchObject({ stale: true, agent: 'claude-code', model: 'opus' })
  expect((await j('GET', '/api/active', { cookie: kim })).body.map((x: any) => x.id)).not.toContain(t)
  expect((await j('PATCH', `/api/tasks/${t}/runs/${r}`, { body: {} })).body).toEqual({ ok: true }) // heartbeat
  expect((await j('GET', `/api/tasks/${t}`)).body.runs[0].stale).toBe(false)

  // the agent asks, the run waits, the owner answers
  expect((await j('POST', `/api/tasks/${t}/runs/${r}/items`, { body: { kind: 'question', text: ' ' } })).status).toBe(400)
  const q = (await j('POST', `/api/tasks/${t}/runs/${r}/items`, { body: { kind: 'question', text: 'Which DB?', answer: 'forged' } })).body
  expect(q).toMatchObject({ kind: 'question', text: 'Which DB?' })
  expect(q.answer).toBeUndefined()
  expect((await j('GET', `/api/tasks/${t}/runs/${r}`)).body).toMatchObject({ status: 'waiting', items: [{ kind: 'question', data: { text: 'Which DB?' } }] })
  expect((await j('GET', `/api/tasks/${t}/runs/nope`)).status).toBe(404)
  expect((await j('GET', '/api/active', { cookie: kim })).body.find((x: any) => x.id === t)).toMatchObject({ waiting: 1 })
  await j('PATCH', `/api/tasks/${t}/runs/${r}`, { body: { status: 'in_progress' } }) // an open question keeps it waiting
  expect((await j('GET', `/api/tasks/${t}/runs/${r}`)).body.status).toBe('waiting')
  const answer = `/api/tasks/${t}/runs/${r}/items/${q.id}/answer`
  expect((await j('POST', answer, { body: { text: 'Postgres' } })).status).toBe(401)
  expect((await j('POST', answer, { cookie: root, body: { text: 'Postgres' } })).status).toBe(404) // not the owner
  expect((await j('POST', answer, { cookie: kim, body: { text: ' ' } })).status).toBe(400)
  const log = (await j('POST', `/api/tasks/${t}/runs/${r}/items`, { body: { kind: 'log', text: 'hm' } })).body
  expect((await j('POST', `/api/tasks/${t}/runs/${r}/items/${log.id}/answer`, { cookie: kim, body: { text: 'x' } })).status).toBe(404)
  db.prepare(`update runs set last_activity_at = '2000-01-01T00:00:00.000Z' where id = ?`).run(r) // asked long ago
  expect((await j('POST', answer, { cookie: kim, body: { text: ' Postgres ' } })).body).toEqual({ ok: true })
  expect((await j('GET', `/api/tasks/${t}/runs/${r}`)).body.stale).toBe(false) // answering is activity
  const polled = (await j('GET', `/api/tasks/${t}/runs/${r}`)).body
  expect(polled.status).toBe('in_progress')
  expect(polled.items[0].data).toMatchObject({ text: 'Which DB?', answer: 'Postgres', answered_at: expect.any(String) })

  // the owner comments while the agent works: the agent's next item post or PATCH carries them, once
  const comments = `/api/tasks/${t}/runs/${r}/comments`
  expect((await j('POST', comments, { body: { text: 'x' } })).status).toBe(401)
  expect((await j('POST', comments, { cookie: root, body: { text: 'x' } })).status).toBe(404)
  expect((await j('POST', comments, { cookie: kim, body: { text: ' ' } })).status).toBe(400)
  const c1 = (await j('POST', comments, { cookie: kim, body: { text: ' Use Postgres 16 ' } })).body
  expect(c1).toMatchObject({ kind: 'comment', text: 'Use Postgres 16' })
  expect((await j('POST', `/api/tasks/${t}/runs/${r}/items`, { body: { kind: 'comment', text: 'forged' } })).status).toBe(400)
  expect((await j('POST', `/api/tasks/${t}/runs/${r}/items`, { body: { kind: 'log', text: 'ok' } })).body.comments).toEqual([{ id: c1.id, text: 'Use Postgres 16' }])
  expect((await j('PATCH', `/api/tasks/${t}/runs/${r}`, { body: {} })).body).toEqual({ ok: true })
  const c2 = (await j('POST', comments, { cookie: kim, body: { text: 'and tests' } })).body.id
  expect((await j('PATCH', `/api/tasks/${t}/runs/${r}`, { body: {} })).body).toEqual({ ok: true, comments: [{ id: c2, text: 'and tests' }] })
  expect((await j('GET', `/api/tasks/${t}/runs/${r}`)).body.items.find((i: any) => i.id === c1.id).data).toMatchObject({ seen_at: expect.any(String) })
  expect(await (await call('GET', `/api/tasks/${t}/md`)).text()).toContain("  - Author's comment: Use Postgres 16")
  // a PATCH that ends the run doesn't take them: the owner's "mark failed" is one too; the next run reads them in the Markdown
  const p2 = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'late comments' } })).body.id // outside p's stats
  const other2 = (await j('POST', `/api/projects/${p2}/tasks`, { cookie: kim })).body.id
  const r3 = (await j('POST', `/api/tasks/${other2}/runs`, { body: {} })).body.id
  await j('POST', `/api/tasks/${other2}/runs/${r3}/comments`, { cookie: kim, body: { text: 'too late' } })
  const late = (await j('POST', `/api/tasks/${other2}/runs/${r3}/comments`, { cookie: kim, body: { text: 'typo' } })).body.id
  expect((await j('PUT', `/api/tasks/${other2}/runs/${r3}/items/${late}`, { cookie: kim, body: { text: 'x' } })).status).toBe(400) // not editable
  expect((await j('PATCH', `/api/tasks/${other2}/runs/${r3}`, { body: { status: 'failed' } })).body).toEqual({ ok: true })
  expect((await j('GET', `/api/tasks/${other2}/runs/${r3}`)).body.items[0].data.seen_at).toBeUndefined()

  expect((await j('PATCH', `/api/tasks/${t}/runs/${r}`, { body: { status: 'done', tokens: 1000, cost: 0.5 } })).body).toEqual({ ok: true })
  expect((await j('POST', comments, { cookie: kim, body: { text: 'late' } })).status).toBe(409) // nobody would read it
  // the first finish counts: a later summary PATCH doesn't stretch the duration; in_progress clears it
  const finish = () => (db.prepare('select finished_at from runs where id = ?').get(r) as { finished_at: string | null }).finished_at
  db.prepare(`update runs set finished_at = '2001-01-01T00:00:00.000Z' where id = ?`).run(r)
  await j('PATCH', `/api/tasks/${t}/runs/${r}`, { body: { status: 'done', summary: 'PR #12' } })
  expect(finish()).toBe('2001-01-01T00:00:00.000Z')
  await j('PATCH', `/api/tasks/${t}/runs/${r}`, { body: { status: 'in_progress' } })
  expect(finish()).toBeNull()
  await j('PATCH', `/api/tasks/${t}/runs/${r}`, { body: { status: 'done' } })
  expect(finish()).not.toBeNull()
  const r2 = (await j('POST', `/api/tasks/${t}/runs`, { body: {} })).body.id
  // input/output only: the total is their sum
  await j('PATCH', `/api/tasks/${t}/runs/${r2}`, { body: { status: 'failed', agent: 'codex', input_tokens: 300, output_tokens: 100 } })
  expect((await j('GET', `/api/tasks/${t}/runs/${r2}`)).body).toMatchObject({ tokens: null, input_tokens: 300, output_tokens: 100 })
  await j('PATCH', `/api/tasks/${t}/runs/${r2}`, { body: { output_tokens: 200 } }) // one of them later keeps the other
  expect((await j('GET', `/api/tasks/${t}/runs/${r2}`)).body).toMatchObject({ input_tokens: 300, output_tokens: 200 })
  expect((await j('GET', `/api/projects/${p}/stats`, { cookie: root })).status).toBe(404)
  const s = (await j('GET', `/api/projects/${p}/stats`, { cookie: kim })).body
  expect(s).toMatchObject({ done_week: 2, runs: 3, failed: 1, cost: 0.5, avg_tokens: 750 })
  expect(s.avg_seconds).toBeGreaterThanOrEqual(0)
  // share viewers don't see what runs cost or which agent ran them
  const sid = (db.prepare('select share_id from tasks where id = ?').get(t) as { share_id: string }).share_id
  const shared = (await j('GET', `/api/share/${sid}`)).body.runs
  expect(shared[0]).not.toHaveProperty('cost')
  expect(shared[0]).not.toHaveProperty('agent')
  expect(shared.find((x: any) => x.status === 'failed')).not.toHaveProperty('input_tokens')
  expect(shared.find((x: any) => x.status === 'failed')).not.toHaveProperty('output_tokens')
  expect(s.agents).toEqual(expect.arrayContaining([
    expect.objectContaining({ agent: 'claude-code', model: 'opus', runs: 1, failed: 0 }),
    expect.objectContaining({ agent: 'codex', model: '', runs: 1, failed: 1 }),
  ]))

  // agent context: set in project settings, first section of every task's Markdown
  const md = () => call('GET', `/t/${t}`).then((res) => res.text())
  expect(await md()).not.toContain('## Project context')
  expect((await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { agent_context: 'Repo: github.com/o/r\nTests: npm test' } })).body).toEqual({ ok: true })
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.project.agent_context).toContain('npm test')
  const text = await md()
  expect(text).toContain('## Project context\n\nRepo: github.com/o/r\nTests: npm test\n\n## Input')
  expect(await (await call('GET', `/api/tasks/${t}/md`)).text()).toContain('## Project context')

  // links on the project page: http(s) or '' (clears); anything else leaves all of them as they were
  const links = { website: ' https://app.dev ', github: 'https://github.com/o/r', link: 'http://figma.com/x' }
  expect((await j('PUT', `/api/projects/${p}`, { cookie: kim, body: links })).status).toBe(200)
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.project).toMatchObject({ ...links, website: 'https://app.dev' })
  for (const bad of ['javascript:alert(1)', 'github.com/o/r', 'https://a b', `https://${'x'.repeat(500)}`])
    expect((await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { title: 'kept', link: bad } })).status).toBe(400)
  expect((await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { website: '' } })).status).toBe(200)
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.project).toMatchObject({ website: '', github: links.github, link: links.link })
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.project.title).not.toBe('kept')
})

test('agents attach files and URLs to draft specs', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'attach' } })).body.id
  const t = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim })).body.id
  const url = `/api/tasks/${t}/attachments`
  const shot = await j('POST', url, { body: form('shot.png', 10, 'image/png', 'Login page') })
  expect(shot).toEqual({ status: 200, body: { kind: 'image', name: 'shot.png', caption: 'Login page', url: expect.stringMatching(`^/files/${t}/.+/shot.png$`) } })
  expect((await call('GET', shot.body.url)).status).toBe(200)
  expect((await j('POST', url, { body: form('clip.mp4', 10) })).body.kind).toBe('video')
  // a URL is linked as it is, never fetched by the server
  expect((await j('POST', url, { body: { url: 'https://x.io/a/diagram.svg?v=2', caption: 'arch' } })).body)
    .toEqual({ kind: 'image', url: 'https://x.io/a/diagram.svg?v=2', name: 'diagram.svg', caption: 'arch' })
  expect((await j('POST', url, { body: { url: 'https://x.io/report.png', name: 'Report', kind: 'file' } })).body).toMatchObject({ kind: 'file', name: 'Report' })
  expect((await j('POST', url, { body: { url: 'https://x.io/my%20talk.MP3' } })).body).toMatchObject({ kind: 'audio', name: 'my talk.MP3' })
  for (const body of [{ url: 'javascript:alert(1)' }, { url: '/files/x' }, { url: 'https://x.io/a b' }, {}, new FormData()])
    expect((await j('POST', url, { body })).status).toBe(400)
  const input = () => JSON.parse((db.prepare('select input from tasks where id = ?').get(t) as { input: string }).input)
  expect(input().map((b: any) => b.type)).toEqual(['image', 'video', 'image', 'file', 'audio'])
  const md = await (await call('GET', `/api/tasks/${t}/md`, { headers: { host: 'a.dev' } })).text()
  expect(md).toContain(`![Login page](http://a.dev/files/${t}/`)
  expect(md).toContain('![arch](https://x.io/a/diagram.svg?v=2)')
  expect(md).toContain('Attachment: [Report](https://x.io/report.png)')
  // block cap (MAX_TASK_BLOCKS 5): a refused upload leaves no file behind
  expect((await j('POST', `/api/tasks/${(await j('POST', `/api/projects/${p}/tasks`, { cookie: kim })).body.id}/attachments`,
    { body: { url: 'https://x.io/%E0', kind: 'bogus' } })).body).toMatchObject({ kind: 'file', name: '%E0' }) // not decodable: kept
  const files = () => fs.readdirSync(path.join(DATA_DIR, 'uploads', t)).length
  const before = files()
  expect(await j('POST', url, { body: form('six.png', 10, 'image/png') })).toEqual({ status: 413, body: { error: 'Spec too long (5 blocks max)' } })
  expect(files()).toBe(before)
  // drafts only: a ready task's spec is the owner's
  db.prepare(`update tasks set input = '[]' where id = ?`).run(t)
  await j('PUT', `/api/tasks/${t}`, { cookie: kim, body: { status: 'ready' } })
  expect(await j('POST', url, { body: { url: 'https://x.io/a.png' } })).toEqual({ status: 409, body: { error: 'Only draft tasks take attachments' } })
  // made ready between the check and the insert: still refused, and the upload is removed
  await j('PUT', `/api/tasks/${t}`, { cookie: kim, body: { status: 'draft' } })
  const prepare = db.prepare.bind(db)
  const spy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    if (sql.includes('json_insert')) prepare(`update tasks set status = 'ready' where id = ?`).run(t)
    return prepare(sql)
  })
  const n = files()
  const late = await j('POST', url, { body: form('late.png', 10, 'image/png') }).finally(() => spy.mockRestore())
  expect(late).toEqual({ status: 409, body: { error: 'Only draft tasks take attachments' } })
  expect(files()).toBe(n)
  expect(input()).toEqual([])
  expect((await j('POST', '/api/tasks/missing/attachments', { body: { url: 'https://x.io/a.png' } })).status).toBe(404)
})

test('brainstorms: mind maps, the owner edits and deletes output, picks become a task', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'ideas' } })).body.id
  const b = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim, body: { brainstorm: true, title: 'Login page', text: 'How should login work?' } })).body.id
  const plain = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim, body: { brainstorm: 'yes' } })).body.id
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.tasks.map((t: any) => [t.id, t.brainstorm]))
    .toEqual(expect.arrayContaining([[b, 1], [plain, 0]]))
  expect((await j('GET', '/api/projects', { cookie: kim })).body.find((x: any) => x.id === p).tasks).toBe(1) // brainstorms aren't tasks
  expect((await j('GET', '/api/search?q=Login%20page', { cookie: kim })).body[0]).toMatchObject({ id: b, type: 'brainstorm' })
  expect((await j('GET', `/api/search?recent=${b}`, { cookie: kim })).body[0]).toMatchObject({ id: b, type: 'brainstorm', recent: 1 })

  const run = (await j('POST', `/api/tasks/${b}/runs`, { body: {} })).body.id
  const items = `/api/tasks/${b}/runs/${run}/items`
  // agents send notes as Markdown; blocks from them are dropped (only the owner's editor sends blocks)
  const map = (await j('POST', items, { body: { kind: 'mindmap', title: 'Login', root: {
    label: 'Login', blocks: [{ type: 'paragraph', content: [{ type: 'link', href: 'javascript:x' }] }],
    children: [{ id: 'm', label: 'Magic link', content: '## How\n- email a link', children: [{ label: 'Expiry' }] }, { id: 'm', label: 'Passkeys' }, 'junk'],
  } } })).body
  const para = (text: string) => ({ type: 'paragraph', props: {}, content: [{ type: 'text', text, styles: {} }], children: [] })
  const notes = [{ ...para('How'), type: 'heading', props: { level: 2 } }, { ...para('email a link'), type: 'bulletListItem' }]
  expect(map).toMatchObject({ kind: 'mindmap', title: 'Login', root: { id: 'n0', label: 'Login', children: [
    { id: 'm', label: 'Magic link', blocks: notes, children: [{ id: 'n1', label: 'Expiry', children: [] }] },
    { id: 'n2', label: 'Passkeys', children: [] },
  ] } })
  expect(map.root.blocks).toBeUndefined()
  // labels are one line; the root and 7 levels below it are kept
  const deep = (n: number): unknown => ({ label: `L${n}\n- x`, children: n < 9 ? [deep(n + 1)] : [] })
  let lvl = (await j('POST', items, { body: { kind: 'mindmap', root: deep(1) } })).body.root, depth = 1
  expect(lvl.label).toBe('L1 - x')
  while (lvl.children.length) { lvl = lvl.children[0]; depth++ }
  expect(depth).toBe(8)
  for (const body of [{ kind: 'mindmap' }, { kind: 'mindmap', root: [] }]) expect((await j('POST', items, { body })).status).toBe(400)

  // Markdown: a brainstorm says so and lists its mind maps with their notes
  const md = () => call('GET', `/api/tasks/${b}/md`).then((r) => r.text())
  expect(await md()).toContain('Type: brainstorm')
  expect(await md()).toContain('## Brainstorm')
  expect(await md()).toContain('### Login\n\n- Login\n  - Magic link\n    > #### How\n    >\n    > - email a link\n    - Expiry\n  - Passkeys\n')
  expect(await call('GET', `/api/tasks/${plain}/md`).then((r) => r.text())).not.toContain('## Brainstorm')

  // the owner edits an item (and may send blocks); the kind stays
  const put = (id: number, body: unknown, cookie = kim) => j('PUT', `${items}/${id}`, { cookie, body })
  const sso = { label: 'SSO', blocks: [para('Google')] }
  const edited = await put(map.id, { kind: 'html', title: 'Login v2', root: { ...map.root, children: [...map.root.children, sso] } })
  expect(edited.body).toMatchObject({ id: map.id, kind: 'mindmap', title: 'Login v2' })
  expect(edited.body.root.children[2]).toEqual({ id: 'n3', label: 'SSO', blocks: [para('Google')], children: [] })
  expect(await md()).toContain('  - SSO\n    > Google')
  expect(await md()).not.toContain('@links are other specdrop tasks')
  const mention = { type: 'paragraph', content: [{ type: 'mention', props: { id: plain, title: 'Plain' } }] }
  await put(map.id, { title: 'Login v2', root: { ...edited.body.root, blocks: [mention] } })
  expect(await md()).toMatch(new RegExp(`> \\[@Plain\\]\\(http://[^/]+/t/${plain}\\)`))
  expect(await md()).toContain('@links are other specdrop tasks') // in mind map notes too
  await put(map.id, { title: 'Login v2', root: edited.body.root })
  expect((await put(map.id, { root: 'x' })).status).toBe(400)
  expect((await put(map.id, {}, root)).status).toBe(404)
  expect((await put(99999, {})).status).toBe(404)
  expect((await j('PUT', `${items}/${map.id}`, { body: {} })).status).toBe(401)

  // questions: answered, not edited; deleting the open one stops the wait
  const asked = (await j('POST', items, { body: { kind: 'question', text: 'SSO too?', options: [' Yes ', '', 5, 'x'.repeat(300), ...Array(12).fill('no')] } })).body
  expect(asked.options).toEqual(['Yes', 'x'.repeat(200), 'no']) // strings only, once each, 10 at most
  expect(await md()).toContain('with `options` for quick answers')
  const q = asked.id
  const status = async () => (await j('GET', `/api/tasks/${b}/runs/${run}`)).body.status
  expect(await status()).toBe('waiting')
  expect((await put(q, { text: 'x' })).status).toBe(400)
  expect((await j('DELETE', `${items}/${q}`, { cookie: root })).status).toBe(404)
  expect((await j('DELETE', `${items}/${q}`, { cookie: kim })).body).toEqual({ ok: true })
  expect(await status()).toBe('in_progress')
  expect((await j('DELETE', `${items}/${q}`, { cookie: kim })).status).toBe(404)

  // picks → one draft in the same project: node branch, HTML as an attached page, this task's files copied
  const html = (await j('POST', items, { body: { kind: 'html', title: 'Mockup A', html: '<h1>A</h1>' } })).body.id
  const shot = (await j('POST', items, { body: form('shot.png', 10, 'image/png', 'Screen') })).body
  const link = (await j('POST', items, { body: { kind: 'link', url: 'https://x.io', title: 'Docs' } })).body.id
  const promote = (body: unknown, cookie = kim) => j('POST', `/api/tasks/${b}/promote`, { cookie, body })
  expect((await promote({ picks: [] })).status).toBe(400)
  expect((await promote({ picks: Array(51).fill({ item: html }) })).status).toBe(400)
  expect(await promote({ picks: [{ item: 99999 }] })).toEqual({ status: 404, body: { error: 'Item not found' } })
  expect(await promote({ picks: [{ item: map.id, node: 'nope' }] })).toEqual({ status: 404, body: { error: 'Node not found' } })
  expect((await promote({ picks: [{ item: html }] }, root)).status).toBe(404)
  const made = (await promote({ picks: [{ item: map.id, node: 'm' }, { item: html }, { item: shot.id }, { item: link }] })).body
  expect(made.url).toMatch(new RegExp(`/t/${made.id}$`))
  const nt = (await j('GET', `/api/tasks/${made.id}`, { cookie: kim })).body
  expect(nt.project.id).toBe(p)
  expect(nt.task).toMatchObject({ title: 'Magic link', status: 'draft', brainstorm: 0 })
  const fromAgent = (await j('POST', `/api/tasks/${b}/tasks`, { body: { title: 'agent follow-up' } })).body.id
  expect((await j('GET', `/api/tasks/${fromAgent}`)).body.task.input[0].content[0].text).toBe('From brainstorm ')
  await j('DELETE', `/api/tasks/${fromAgent}`, { cookie: kim })
  expect((await j('GET', `/api/tasks/${b}`, { cookie: kim })).body.children).toEqual([{ id: made.id, title: 'Magic link', status: 'draft' }])
  const input = nt.task.input
  expect(input.map((x: any) => x.type)).toEqual(['paragraph', 'heading', 'paragraph', 'heading', 'bulletListItem', 'bulletListItem', 'file', 'image', 'paragraph'])
  expect(input[0].content[1]).toEqual({ type: 'mention', props: { id: b, title: 'Login page' } })
  expect(input[2].content[0].text).toBe('In: Login')
  expect(input[5]).toMatchObject({ content: [{ text: 'Expiry' }] })
  expect(input[6].props).toMatchObject({ name: 'Mockup_A.html', caption: 'Mockup A', url: expect.stringMatching(`^/files/${made.id}/.+/Mockup_A.html$`) })
  const page = await call('GET', input[6].props.url)
  expect(await page.text()).toBe('<h1>A</h1>')
  expect(page.headers.get('content-security-policy')).toContain('sandbox')
  expect(input[7].props.url).toBe(shot.url.replace(b, made.id))
  expect((await call('GET', input[7].props.url)).status).toBe(200)
  expect(input[8].content[0]).toMatchObject({ type: 'link', href: 'https://x.io' })

  // the whole map under its title; a title from the owner wins; other kinds come as text
  const log = (await j('POST', items, { body: { kind: 'log', text: 'thinking' } })).body.id
  const note = (await j('POST', items, { body: { kind: 'markdown', text: '- [ ] try it' } })).body.id
  const whole = (await promote({ title: '  Build SSO ', picks: [{ item: map.id }, { item: log }, { item: note }] })).body
  const t2 = (await j('GET', `/api/tasks/${whole.id}`, { cookie: kim })).body.task
  expect(t2.title).toBe('Build SSO')
  expect(t2.input.map((x: any) => x.content?.[0]?.text)).toEqual(['From brainstorm ', 'Login v2', 'Magic link', 'Passkeys', 'SSO', 'thinking', 'try it'])
  expect(t2.input[4].children).toEqual([para('Google')])
  expect(t2.input[0].content[1].props.title).toBe('Login page')

  // notes keep no block ids (the editor adds them): a node and its whole map in one task can't clash; a bad title falls back
  await put(map.id, { title: 'Login v2', root: { ...edited.body.root, children: [{ ...edited.body.root.children[0], blocks: [{ ...para('x'), id: 'b1' }] }] } })
  const both = (await promote({ title: {}, picks: [{ item: map.id }, { item: map.id, node: 'm' }] })).body
  const t3 = (await j('GET', `/api/tasks/${both.id}`, { cookie: kim })).body.task
  expect(t3.title).toBe('Login v2')
  expect(JSON.stringify(t3.input)).not.toContain('"id":"b1"')
  expect(t3.input.filter((x: any) => x.content?.[0]?.text === 'x')).toHaveLength(1) // under the node's heading
  expect(t3.input.find((x: any) => x.content?.[0]?.text === 'Magic link').children).toEqual([para('x'), expect.objectContaining({ content: [expect.objectContaining({ text: 'Expiry' })] })])
})

test('project rows: last run and checklist progress; ←/→ in the task header', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'rows' } })).body.id
  const mk = async (status: string) => {
    const id = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim })).body.id
    await j('PUT', `/api/tasks/${id}`, { cookie: kim, body: { status } })
    return id as string
  }
  const a = await mk('draft'), b = await mk('done'), c = await mk('in_progress'), d = await mk('draft')
  const check = (checked: boolean, children: unknown[] = []) => ({ type: 'checkListItem', props: { checked }, content: [], children })
  await j('PUT', `/api/tasks/${a}`, { cookie: kim, body: { input: [check(true, [check(false)]), { type: 'paragraph', content: [], children: [] }, check(true)] } })
  const r1 = (await j('POST', `/api/tasks/${b}/runs`, { body: {} })).body.id
  await j('PATCH', `/api/tasks/${b}/runs/${r1}`, { body: { status: 'failed', summary: 'first' } })
  const r2 = (await j('POST', `/api/tasks/${b}/runs`, { body: {} })).body.id
  db.prepare(`update runs set created_at = '2000-01-01T00:00:00.000Z' where id = ?`).run(r1) // r2 is the last run even within one ms
  await j('PATCH', `/api/tasks/${b}/runs/${r2}`, { body: { status: 'done', summary: 'PR #7', cost: 1.25 } })
  const rows = (await j('GET', `/api/projects/${p}`, { cookie: kim })).body.tasks
  expect(rows.map((r: any) => r.id)).toEqual([d, c, b, a])
  expect(rows[0]).not.toHaveProperty('input')
  expect(rows.find((r: any) => r.id === a)).toMatchObject({ checks: [2, 3], summary: null, run_at: null })
  expect(rows.find((r: any) => r.id === b)).toMatchObject({ checks: null, summary: 'PR #7', cost: 1.25, run_at: expect.any(String), finished_at: expect.any(String) })
  db.prepare(`update tasks set input = 'nope' where id = ?`).run(d) // a broken spec still lists
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.tasks[0]).toMatchObject({ id: d, checks: null })
  db.prepare(`update tasks set input = '[]' where id = ?`).run(d)

  // drafts and in-progress ones, newest first, wrapping; a failed task keeps its place, a done or archived one gets none; owner only
  const nav = async (id: string, cookie = kim) => (await j('GET', `/api/tasks/${id}`, { cookie })).body.nav
  expect(await nav(c)).toEqual({ prev: { id: d, title: '' }, next: { id: a, title: '' } })
  expect(await nav(d)).toMatchObject({ prev: { id: a }, next: { id: c } })
  expect(await nav(b)).toBeNull()
  await j('PUT', `/api/tasks/${b}`, { cookie: kim, body: { status: 'failed' } })
  expect(await nav(b)).toMatchObject({ prev: { id: c }, next: { id: a } })
  await j('PUT', `/api/tasks/${b}`, { cookie: kim, body: { status: 'archived' } })
  expect(await nav(b)).toBeNull()
  expect(await nav(a, root)).toBeNull()
  expect(await nav(a, '')).toBeNull()
  for (const id of [c, d]) await j('PUT', `/api/tasks/${id}`, { cookie: kim, body: { status: 'done' } })
  expect(await nav(a)).toBeNull() // nothing else to go to

  // ?nav=all (profile): the other projects too, in the projects page's order; a neighbour from another one names it
  const navAll = async (id: string, cookie = kim) => (await j('GET', `/api/tasks/${id}?nav=all`, { cookie })).body.nav
  const p2 = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'other' } })).body.id
  const e = (await j('POST', `/api/projects/${p2}/tasks`, { cookie: kim })).body.id
  expect(await nav(e)).toBeNull()
  expect((await navAll(e)).next).toEqual({ id: a, title: '', project: 'rows' })
  expect(await navAll(a)).toMatchObject({ prev: { id: e, project: 'other' } })
  expect(await navAll(a, root)).toBeNull()
  await j('PUT', `/api/projects/${p2}`, { cookie: kim, body: { archived: true } }) // archived projects drop out, except your own
  expect(JSON.stringify(await navAll(a))).not.toContain(e)
  expect((await navAll(e)).next).toMatchObject({ id: a })
})

test('duplicate, archive done, the spec as a plain .md, spec text search, share link unfurls', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'wins' } })).body.id
  const named = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim, body: { title: 'zebracorn notes' } })).body.id
  const t = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim, body: { title: 'Ship it', text: '- [ ] write the zebracorn parser' } })).body.id
  const other = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim, body: { title: 'Other' } })).body.id
  const up = (await j('POST', `/api/tasks/${t}/files`, { cookie: kim, body: form('shot.png', 10, 'image/png') })).body
  const out = (await j('POST', `/api/tasks/${t}/files`, { body: form('out.txt', 5) })).body // output, not in the spec
  const input = [...(await j('GET', `/api/tasks/${t}`)).body.task.input, { type: 'image', props: { url: up.url, name: 'shot.png' }, children: [] },
    { type: 'paragraph', content: [{ type: 'text', text: 'after ', styles: {} }, { type: 'mention', props: { id: other, title: 'Other' } }], children: [] },
    { type: 'paragraph', content: [{ type: 'link', href: `http://h.dev/t/${t}`, content: [{ type: 'text', text: 'self', styles: {} }] }], children: [] }]
  await j('PUT', `/api/tasks/${t}`, { cookie: kim, body: { input, makes_tasks: true } })
  const run = (await j('POST', `/api/tasks/${t}/runs`, { body: {} })).body.id
  await j('PATCH', `/api/tasks/${t}/runs/${run}`, { body: { status: 'done', summary: `Parser in, see /t/${t} & <b>, blocked on ${other}` } })
  const sid = (await j('GET', `/api/tasks/${t}`)).body.task.share_id

  // duplicate: title + (copy), the spec and the files it shows (not the output's), flags, no runs; owner only
  expect((await j('POST', `/api/tasks/${t}/duplicate`, { cookie: root })).status).toBe(404)
  const dup = (await j('POST', `/api/tasks/${t}/duplicate`, { cookie: kim })).body
  expect(dup.url).toMatch(new RegExp(`/t/${dup.id}$`))
  const copy = (await j('GET', `/api/tasks/${dup.id}`, { cookie: kim })).body
  expect(copy.task).toMatchObject({ title: 'Ship it (copy)', status: 'draft', makes_tasks: 1, brainstorm: 0 })
  expect(copy.runs).toEqual([])
  expect(copy.children).toEqual([])
  expect(copy.task.input[1].props.url).toBe(up.url.replace(t, dup.id))
  expect((await call('GET', copy.task.input[1].props.url)).status).toBe(200)
  expect((await call('GET', out.url.replace(t, dup.id))).status).toBe(404)
  const tpl = (await j('POST', '/api/templates', { cookie: kim })).body.id
  expect((await j('POST', `/api/tasks/${tpl}/duplicate`, { cookie: kim })).status).toBe(400)
  const idea = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim, body: { brainstorm: true } })).body.id
  const idea2 = (await j('POST', `/api/tasks/${idea}/duplicate`, { cookie: kim })).body.id
  expect((await j('GET', `/api/tasks/${idea2}`, { cookie: kim })).body.task).toMatchObject({ title: 'Untitled brainstorm (copy)', brainstorm: 1 })

  // plain .md: the title and the spec, no task ids (mentions as text, files through the share id), no API section
  const plain = await (await call('GET', `/api/tasks/${t}/md?plain=1`, { headers: { host: 'h.dev' } })).text()
  expect(plain).toBe(`# Ship it\n\n- [ ] write the zebracorn parser\n\n![shot.png](http://h.dev${up.url.replace(t, sid)})\n\nafter @Other\n\n[self](http://h.dev/s/${sid})\n`)
  expect((await call('GET', up.url.replace(t, sid))).status).toBe(200)
  expect(await (await call('GET', `/api/tasks/${t}/md?plain=0`)).text()).toContain('## Reporting results')
  // a template has no share id and no write key: its file links stay as they are
  await j('PUT', `/api/tasks/${tpl}`, { cookie: kim, body: { title: 'Tpl', input: [{ type: 'file', props: { url: `/files/${tpl}/d/a.txt`, name: 'a' }, children: [] }] } })
  expect(await (await call('GET', `/api/tasks/${tpl}/md?plain=1`, { headers: { cookie: kim } })).text()).toContain(`/files/${tpl}/d/a.txt`)

  // ⌘K: words in a spec find a task (not block JSON like its type); a title hit ranks first, the recent one stays on top
  const hits = (await j('GET', '/api/search?q=zebracorn', { cookie: kim })).body.map((h: any) => h.id)
  expect(hits[0]).toBe(named)
  expect(hits.slice(1).sort()).toEqual([t, dup.id].sort())
  expect((await j('GET', '/api/search?q=checkListItem', { cookie: kim })).body).toEqual([])
  expect((await j('GET', `/api/search?q=zebracorn&recent=${t}`, { cookie: kim })).body[0]).toMatchObject({ id: t, recent: 1 })
  expect((await j('GET', '/api/search?q=zebracorn', { cookie: root })).body).toEqual([])
  db.prepare(`update tasks set input = 'nope' where id = ?`).run(other) // a broken spec is skipped, not a failed search
  expect((await j('GET', '/api/search?q=zebracorn', { cookie: kim })).body).toHaveLength(3)
  db.prepare(`update tasks set input = '[]' where id = ?`).run(other)

  // a share page unfurls with title, status and last summary, scrubbed and escaped; a /t/ page never does
  const page = await (await call('GET', `/s/${sid}`)).text()
  expect(page).toContain('<meta property="og:title" content="Ship it" />')
  expect(page).toContain(`<meta property="og:description" content="done · Parser in, see /s/${sid} &#38; &#60;b&#62;, blocked on hidden" />`)
  expect(page).not.toContain(t)
  expect(await (await call('GET', `/t/${t}`, { headers: { accept: 'text/html' } })).text()).not.toContain('og:')
  const otherSid = (await j('GET', `/api/tasks/${other}`)).body.task.share_id
  expect(await (await call('GET', `/s/${otherSid}`)).text()).toContain('content="draft"')
  db.prepare(`update tasks set input = 'nope' where id = ?`).run(other) // a broken spec still unfurls
  expect(await (await call('GET', `/s/${otherSid}`)).text()).toContain('og:title" content="Other"')
  db.prepare(`update tasks set input = '[]' where id = ?`).run(other)

  // archive done: every done task of the project (brainstorms only when asked); owner only
  await j('PUT', `/api/tasks/${idea}`, { cookie: kim, body: { status: 'done' } })
  expect((await j('POST', `/api/projects/${p}/archive-done`, { cookie: root })).status).toBe(404)
  expect((await j('POST', `/api/projects/${p}/archive-done`, { cookie: kim })).body).toEqual({ archived: 1 })
  const status = async (id: string) => (await j('GET', `/api/tasks/${id}`)).body.task.status
  expect([await status(t), await status(idea), await status(other)]).toEqual(['archived', 'done', 'draft'])
  expect((await j('POST', `/api/projects/${p}/archive-done`, { cookie: kim, body: { brainstorm: true } })).body).toEqual({ archived: 1 })
  expect(await status(idea)).toBe('archived')
})

test('labels: per project, made on first use, on project rows and the owner’s task page, deleted from settings', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'labelled' } })).body.id
  const make = async (title: string) => (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim, body: { title } })).body.id as string
  const a = await make('A'), b = await make('B')
  for (const labels of ['bug', [''], ['x'.repeat(41)], Array(21).fill('x'), [1], null])
    expect((await j('PUT', `/api/tasks/${a}`, { cookie: kim, body: { labels, title: 'kept' } })).status, JSON.stringify(labels)).toBe(labels === null ? 200 : 400)
  expect((await j('GET', `/api/tasks/${a}`)).body.task.title).toBe('kept') // null: no change; a bad list fails the whole PUT
  // names are trimmed and deduped (any case); a name the project has keeps its first spelling
  expect((await j('PUT', `/api/tasks/${a}`, { cookie: kim, body: { labels: ['Bug', ' ui  kit ', 'bug'] } })).body).toEqual({ ok: true, labels: ['Bug', 'ui kit'] })
  expect((await j('PUT', `/api/tasks/${b}`, { cookie: kim, body: { labels: ['BUG'] } })).body.labels).toEqual(['Bug'])
  let d = (await j('GET', `/api/projects/${p}?q=`, { cookie: kim })).body
  expect(d.tasks.map((t: any) => [t.title, t.labels])).toEqual([['B', ['Bug']], ['kept', ['Bug', 'ui kit']]])
  expect(d.labels.map((l: any) => [l.name, l.tasks])).toEqual([['Bug', 2], ['ui kit', 1]])
  // the owner's task page gets them and the project's to pick from; the task link and a share don't
  const own = (await j('GET', `/api/tasks/${b}`, { cookie: kim })).body
  expect([own.labels, own.project_labels]).toEqual([['Bug'], ['Bug', 'ui kit']])
  const anon = (await j('GET', `/api/tasks/${b}`)).body
  expect([anon.labels, anon.project_labels]).toEqual([[], []])
  const shared = JSON.stringify((await j('GET', `/api/share/${own.task.share_id}`)).body)
  expect(shared).not.toContain('Bug')
  expect((await j('PUT', `/api/tasks/${b}`, { cookie: root, body: { labels: ['x'] } })).status).toBe(404)
  // a duplicate keeps them; [] clears; templates have none
  const dup = (await j('POST', `/api/tasks/${a}/duplicate`, { cookie: kim })).body.id
  expect((await j('GET', `/api/tasks/${dup}`, { cookie: kim })).body.labels).toEqual(['Bug', 'ui kit'])
  expect((await j('PUT', `/api/tasks/${dup}`, { cookie: kim, body: { labels: [] } })).body.labels).toEqual([])
  const tpl = (await j('POST', '/api/templates', { cookie: kim })).body.id
  expect((await j('PUT', `/api/tasks/${tpl}`, { cookie: kim, body: { labels: ['x'] } })).body.error).toBe('Templates have no labels')
  // deleting a label takes it off its tasks; the tasks stay. Only in its own project, only by its owner
  const bug = d.labels.find((l: any) => l.name === 'Bug').id
  expect((await j('DELETE', `/api/projects/${p}/labels/${bug}`, { cookie: root })).status).toBe(404)
  const other = (await j('POST', '/api/projects', { cookie: kim, body: {} })).body.id
  expect((await j('DELETE', `/api/projects/${other}/labels/${bug}`, { cookie: kim })).status).toBe(404)
  expect((await j('DELETE', `/api/projects/${p}/labels/${bug}`, { cookie: kim })).body).toEqual({ ok: true })
  expect((await j('DELETE', `/api/projects/${p}/labels/${bug}`, { cookie: kim })).status).toBe(404)
  d = (await j('GET', `/api/projects/${p}?q=`, { cookie: kim })).body
  expect(d.tasks.map((t: any) => t.labels)).toEqual([[], [], ['ui kit']])
  expect(d.labels.map((l: any) => l.name)).toEqual(['ui kit'])
  // at most 200 per project: a new name past that is a 409 and changes nothing
  const ins = db.prepare('insert into labels (project_id, name, created_at) values (?, ?, ?)')
  for (let i = 1; i < 200; i++) ins.run(p, `l${i}`, '')
  expect((await j('PUT', `/api/tasks/${a}`, { cookie: kim, body: { labels: ['brand new', 'newer'] } })).status).toBe(409)
  expect((await j('GET', `/api/tasks/${a}`, { cookie: kim })).body.labels).toEqual(['ui kit'])
  expect(db.prepare('select count(*) as n from labels where project_id = ?').get(p)).toEqual({ n: 200 }) // none of them made
  expect((await j('PUT', `/api/tasks/${a}`, { cookie: kim, body: { labels: ['L1'] } })).body.labels).toEqual(['l1'])
  // deleting the project takes its labels along
  await j('DELETE', `/api/projects/${p}`, { cookie: kim })
  expect(db.prepare('select count(*) as n from labels where project_id = ?').get(p)).toEqual({ n: 0 })
})

test('quick access bar: the agent’s latest % in a live run', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: {} })).body.id
  const t = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim, body: { title: 'Pct' } })).body.id
  const run = (await j('POST', `/api/tasks/${t}/runs`, { body: {} })).body.id
  const pct = async () => (await j('GET', '/api/active', { cookie: kim })).body.find((x: any) => x.id === t).progress
  expect(await pct()).toBeNull()
  const log = (text: unknown) => j('POST', `/api/tasks/${t}/runs/${run}/items`, { body: { kind: 'log', text } })
  await log('20% · read the spec')
  await log(' 45 % · tests pass')
  await log('no estimate here')
  await log('3 files changed') // starts with a digit, no %: the one before counts
  await log({ x: 1 })
  expect(await pct()).toBe(45)
  const comment = () => j('POST', `/api/tasks/${t}/runs/${run}/comments`, { cookie: kim, body: { text: 'one more thing' } })
  await comment()
  expect(await pct()).toBe(40) // each comment of yours since: 5 less
  await log('5% · almost nothing')
  await comment()
  await comment()
  expect(await pct()).toBe(0) // never below 0
  await log('140% · over')
  expect(await pct()).toBe(100)
  // the pill's hover card: project, the live run's times, the agent's latest word, the question it waits on
  const card = async () => (await j('GET', '/api/active', { cookie: kim })).body.find((x: any) => x.id === t)
  expect(await card()).toMatchObject({ project: '', started: expect.any(String), activity: expect.any(String), last: '140% · over', question: null, waiting: 0 })
  const ask = `Postgres or SQLite? ${'x'.repeat(300)}`
  await j('POST', `/api/tasks/${t}/runs/${run}/items`, { body: { kind: 'question', text: ask } })
  expect(await card()).toMatchObject({ waiting: 1, question: ask.slice(0, 240), last: ask.slice(0, 240) }) // clipped
  await j('PATCH', `/api/tasks/${t}/runs/${run}`, { body: { status: 'done' } })
  // a new run starts without one
  await j('POST', `/api/tasks/${t}/runs`, { body: {} })
  expect(await pct()).toBeNull()
})

test('auto-archive: done tasks leave the list after the project’s days; other projects and newer ones stay', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: {} })).body.id
  const other = (await j('POST', '/api/projects', { cookie: kim, body: {} })).body.id
  const mk = async (pid: string, status: string, daysAgo: number) => {
    const t = (await j('POST', `/api/projects/${pid}/tasks`, { cookie: kim, body: { title: `${status} ${daysAgo}` } })).body.id
    db.prepare('update tasks set status = ?, updated_at = ? where id = ?').run(status, new Date(Date.now() - daysAgo * 864e5).toISOString(), t)
    return t
  }
  const old = await mk(p, 'done', 8), fresh = await mk(p, 'done', 6), failed = await mk(p, 'failed', 40), elsewhere = await mk(other, 'done', 40)
  const status = (t: string) => (db.prepare('select status from tasks where id = ?').get(t) as { status: string }).status
  expect(autoArchive()).toBe(0) // off by default
  for (const bad of [4, '7', -1, 31, true]) expect((await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { auto_archive: bad } })).status, String(bad)).toBe(400)
  expect((await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { auto_archive: 7 } })).status).toBe(200) // archives right away
  expect([old, fresh, failed, elsewhere].map(status)).toEqual(['archived', 'done', 'failed', 'done'])
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.project.auto_archive).toBe(7)
  db.prepare('update tasks set updated_at = ? where id = ?').run(new Date(Date.now() - 8 * 864e5).toISOString(), fresh)
  expect(autoArchive()).toBe(1) // the timer's run (index.ts)
  expect(status(fresh)).toBe('archived')
  // other fields leave it alone; 0 turns it off
  await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { title: 'Auto' } })
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.project.auto_archive).toBe(7)
  await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { auto_archive: 0 } })
  await mk(p, 'done', 90)
  expect(autoArchive()).toBe(0)
})

test('OpenRouter key: stored sealed, only its last 4 characters come back', async () => {
  const get = async () => (await j('GET', '/api/openrouter', { cookie: kim })).body
  const stored = () => (db.prepare('select openrouter_key as k from users where email = ?').get('kim@x.dev') as { k: string | null }).k
  expect(await get()).toEqual({ key: null })
  for (const bad of [{}, { key: 5 }, { key: 'sk-or-v1-secret key1234' }, { key: 'x'.repeat(301) }, { key: 'abcd' }, { key: 'x'.repeat(19) }])
    expect((await j('PUT', '/api/openrouter', { cookie: kim, body: bad })).status, JSON.stringify(bad).slice(0, 20)).toBe(400)
  expect((await j('PUT', '/api/openrouter', { cookie: kim, body: { key: ' sk-or-v1-secretkey1234 ' } })).body).toEqual({ key: '…1234' })
  expect(await get()).toEqual({ key: '…1234' })
  expect(stored()).toMatch(/^v1:/)
  expect(stored()).not.toContain('secretkey')
  // a new key replaces it; the same text seals differently each time
  const first = stored()
  await j('PUT', '/api/openrouter', { cookie: kim, body: { key: 'sk-or-v1-secretkey1234' } })
  expect(stored()).not.toBe(first)
  // tampered (or sealed under another key): reads as not set
  db.prepare('update users set openrouter_key = ? where email = ?').run(first!.slice(0, -4) + 'AAAA', 'kim@x.dev')
  expect(await get()).toEqual({ key: null })
  expect((await j('PUT', '/api/openrouter', { cookie: kim, body: { key: '' } })).body).toEqual({ key: null })
  expect(stored()).toBeNull()
  // never in /api/me
  expect(JSON.stringify((await j('GET', '/api/me', { cookie: kim })).body)).not.toContain('openrouter')
})

test('project notes: made in a project, listed with it (not under /notes), gone with it', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'Noted' } })).body.id
  const personal = (await j('POST', '/api/notes', { cookie: kim, body: { title: 'Mine' } })).body.id
  const note = (await j('POST', '/api/notes', { cookie: kim, body: { title: 'Deploy steps', project: p } })).body.id
  expect((await j('POST', '/api/notes', { cookie: kim, body: { project: 'nope' } })).status).toBe(404)
  const proj = (await j('GET', `/api/projects/${p}`, { cookie: kim })).body
  expect(proj.notes.map((n: { id: string }) => n.id)).toEqual([note])
  expect(proj.tasks).toEqual([])
  expect((await j('GET', `/api/projects/${p}?q=zzz`, { cookie: kim })).body.notes).toEqual([])
  const mine = (await j('GET', '/api/notes', { cookie: kim })).body.map((n: { id: string }) => n.id)
  expect(mine).toContain(personal)
  expect(mine).not.toContain(note)
  const page = (await j('GET', `/api/tasks/${note}`, { cookie: kim })).body
  expect(page.project).toEqual({ id: p, title: 'Noted' })
  expect(page.task).toMatchObject({ note: 1, template: 1 })
  expect(page.task).not.toHaveProperty('note_project_id')
  expect((await j('GET', `/api/tasks/${note}`)).status).toBe(404) // owner-only, like every note
  expect((await j('GET', `/api/search?q=Deploy`, { cookie: kim })).body.find((h: { id: string }) => h.id === note)).toMatchObject({ type: 'note', sub: 'Noted' })
  const up = await call('POST', `/api/tasks/${note}/files`, { cookie: kim, body: form('a.png', 10, 'image/png') })
  expect(up.status).toBe(200)
  expect(fs.existsSync(path.join(DATA_DIR, 'uploads', note))).toBe(true)
  await j('DELETE', `/api/projects/${p}`, { cookie: kim })
  expect(db.prepare('select 1 from tasks where id = ?').get(note)).toBeUndefined()
  expect(fs.existsSync(path.join(DATA_DIR, 'uploads', note))).toBe(false)
})

test('project icon: uploaded, or fetched from the website (public addresses only); files go with the project', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'Iconic' } })).body.id
  const icon = (f: FormData | object) => j('POST', `/api/projects/${p}/icon`, { cookie: kim, body: f })
  expect((await icon(form('notes.txt', 10, 'text/plain'))).status).toBe(400)
  expect((await icon(new FormData())).status).toBe(400)
  const first = (await icon(form('logo.png', 10, 'image/png'))).body.icon
  expect(first).toMatch(new RegExp(`^/files/${p}/[\\w-]+/icon\\.png$`))
  expect((await call('GET', first)).status).toBe(200)
  const row = (await j('GET', '/api/projects', { cookie: kim })).body.find((x: { id: string }) => x.id === p)
  expect(row).toMatchObject({ icon: first, in_progress: 0, waiting: 0 })
  // a new one replaces it and its file
  const second = (await icon(form('logo.svg', 10, 'image/svg+xml'))).body.icon
  expect(second).toMatch(/icon\.svg$/)
  expect(fs.existsSync(path.join(DATA_DIR, first.slice(1).replace('files', 'uploads')))).toBe(false)
  // from the website: there must be one, and it must not be a private or local address (the server would fetch it)
  expect((await icon({ from: 'elsewhere' })).status).toBe(400)
  expect((await icon({ from: 'website' })).body.error).toMatch(/website first/)
  for (const site of ['http://127.0.0.1:9/', 'http://localhost:9/', 'http://[::1]:9/', 'http://[::ffff:127.0.0.1]:9/', 'http://10.1.2.3/', 'http://169.254.169.254/']) {
    await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { website: site } })
    const r = await icon({ from: 'website' })
    expect([r.status, r.body.error], site).toEqual([400, 'That website is on a private or local address'])
  }
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.project.icon).toBe(second) // unchanged by the failures
  expect((await j('DELETE', `/api/projects/${p}/icon`, { cookie: kim })).status).toBe(200)
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.project.icon).toBe('')
  expect(fs.readdirSync(path.join(DATA_DIR, 'uploads', p))).toEqual([])
  await j('DELETE', `/api/projects/${p}`, { cookie: kim })
  expect(fs.existsSync(path.join(DATA_DIR, 'uploads', p))).toBe(false)
})

test('iconHref: the page’s icon link, absolute; none for mask icons or data URLs', () => {
  const base = new URL('https://site.dev/app/')
  expect(iconHref('<link rel="stylesheet" href="a.css"><link rel="shortcut icon" href="/fav.png?v=1&amp;x=2">', base)).toBe('https://site.dev/fav.png?v=1&x=2')
  expect(iconHref(`<LINK HREF='img/i.svg' REL='icon' type="image/svg+xml">`, base)).toBe('https://site.dev/app/img/i.svg')
  expect(iconHref('<link rel=apple-touch-icon href=//cdn.site.dev/t.png>', base)).toBe('https://cdn.site.dev/t.png')
  expect(iconHref('<link rel="mask-icon" href="/m.svg"><link rel="icon" href="data:image/png;base64,AAA">', base)).toBeNull()
  expect(iconHref('<link rel="icon">', base)).toBeNull()
})

test('project files: upload, list, search, rename, delete; capped like a task', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'Filed' } })).body.id
  const up = (f: FormData) => j('POST', `/api/projects/${p}/files`, { cookie: kim, body: f })
  expect((await up(new FormData())).status).toBe(400)
  const a = (await up(form('brief.pdf', 10, 'application/pdf'))).body
  expect(a).toMatchObject({ name: 'brief.pdf', size: 10, mime: 'application/pdf', url: expect.stringMatching(new RegExp(`^/files/${p}/`)) })
  expect(await (await call('GET', a.url)).text()).toBe('x'.repeat(10))
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.files.map((f: { id: string }) => f.id)).toEqual([a.id])
  expect((await j('GET', `/api/projects/${p}?q=zzz`, { cookie: kim })).body.files).toEqual([])
  const rename = (id: string, name: unknown) => j('PUT', `/api/projects/${p}/files/${id}`, { cookie: kim, body: { name } })
  expect((await rename(a.id, '  ')).status).toBe(400)
  expect((await rename(a.id, 'x'.repeat(201))).status).toBe(400)
  expect((await rename('nope', 'x')).status).toBe(404)
  expect((await rename(a.id, ' Brief v2.pdf ')).body).toEqual({ ok: true, name: 'Brief v2.pdf' })
  expect((await j('GET', `/api/projects/${p}?q=v2`, { cookie: kim })).body.files[0]).toMatchObject({ name: 'Brief v2.pdf', url: a.url })
  expect((await up(form('big.bin', 2000))).status).toBe(413) // MAX_FILE_MB
  await up(form('b.bin', 900))
  await up(form('c.bin', 900))
  expect((await up(form('d.bin', 900))).body.error).toBe('Storage quota exceeded (0.002MB per task or project)') // MAX_TASK_MB per project dir
  expect((await j('DELETE', `/api/projects/${p}/files/${a.id}`, { cookie: kim })).status).toBe(200)
  expect((await call('GET', a.url)).status).toBe(404)
  expect((await j('DELETE', `/api/projects/${p}/files/${a.id}`, { cookie: kim })).status).toBe(404)
  await j('DELETE', `/api/projects/${p}`, { cookie: kim })
  expect(db.prepare('select 1 from project_files where project_id = ?').get(p)).toBeUndefined()
})

test('public page: a project’s notes and brainstorms by share ids; notes have share links; projects list agents at work', async () => {
  const p = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'Open', description: 'shown publicly' } })).body.id
  const note = (await j('POST', '/api/notes', { cookie: kim, body: { title: 'Runbook', project: p } })).body.id
  const idea = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim, body: { brainstorm: true } })).body.id
  await j('PUT', `/api/tasks/${idea}`, { cookie: kim, body: { title: 'Ideas' } })
  const shelved = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim, body: { brainstorm: true } })).body.id
  await j('PUT', `/api/tasks/${shelved}`, { cookie: kim, body: { status: 'archived' } })
  const task = (await j('POST', `/api/projects/${p}/tasks`, { cookie: kim, body: { title: 'Private task' } })).body.id
  expect((await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { public: 'yes' } })).status).toBe(400)
  expect((await j('GET', `/api/projects/${p}`, { cookie: kim })).body.project.share_id).toBeNull()
  const sid = (await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { public: true } })).body.share_id
  expect(sid).toMatch(/^[0-9a-f]{32}$/)
  expect((await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { public: true } })).body.share_id).toBe(sid) // on stays on
  const res = await call('GET', `/api/pub/${sid}`)
  const text = await res.text(), pub = JSON.parse(text)
  const noteSid = (await j('GET', `/api/tasks/${note}`, { cookie: kim })).body.task.share_id
  const ideaSid = (await j('GET', `/api/tasks/${idea}`, { cookie: kim })).body.task.share_id
  expect(pub).toEqual({ project: { title: 'Open', description: 'shown publicly' }, notes: [{ id: noteSid, title: 'Runbook', updated_at: expect.any(String) }],
    brainstorms: [{ id: ideaSid, title: 'Ideas', status: 'draft', updated_at: expect.any(String) }] })
  for (const id of [p, note, idea, shelved, task]) expect(text).not.toContain(id)
  expect((await call('GET', `/pub/${sid}`, { headers: { accept: 'text/html' } })).status).toBe(200)
  // a note's share page: read-only, no note or project id; its files through the share id
  const up = (await (await call('POST', `/api/tasks/${note}/files`, { cookie: kim, body: form('n.png', 10, 'image/png') })).json()) as { url: string }
  await j('PUT', `/api/tasks/${note}`, { cookie: kim, body: { input: [{ type: 'image', props: { url: up.url }, children: [] }] } })
  const shared = await (await call('GET', `/api/share/${noteSid}`)).text()
  expect(JSON.parse(shared).task).toMatchObject({ id: noteSid, title: 'Runbook', note: 1 })
  for (const id of [note, p]) expect(shared).not.toContain(id)
  expect((await call('GET', up.url.replace(note, noteSid))).status).toBe(200)
  const page = await (await call('GET', `/s/${noteSid}`, { headers: { accept: 'text/html' } })).text()
  expect(page).toContain('content="Runbook"')
  expect(page).toContain('content="note"')
  // off: the link stops working; on again: a new one
  expect((await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { public: false } })).body.share_id).toBeNull()
  expect((await j('GET', `/api/pub/${sid}`)).status).toBe(404)
  expect((await call('GET', `/pub/${sid}`, { headers: { accept: 'text/html' } })).status).toBe(404)
  expect((await j('PUT', `/api/projects/${p}`, { cookie: kim, body: { public: true } })).body.share_id).not.toBe(sid)
  // the projects list counts what agents are on, and which of them ask you something
  const r = (await j('POST', `/api/tasks/${task}/runs`, { body: {} })).body.id
  await j('POST', `/api/tasks/${idea}/runs`, { body: {} })
  await j('POST', `/api/tasks/${task}/runs/${r}/items`, { body: { kind: 'question', text: 'Which DB?' } })
  expect((await j('GET', '/api/projects', { cookie: kim })).body.find((x: { id: string }) => x.id === p)).toMatchObject({ in_progress: 2, waiting: 1, tasks: 1 })
  await j('DELETE', `/api/projects/${p}`, { cookie: kim })
})

test('←/→ across projects by name when the projects page sorts by name', async () => {
  await j('POST', '/api/users', { cookie: root, body: { email: 'nav@x.dev', password: 'navpass12' } })
  const nav = await login('nav@x.dev', 'navpass12')
  const task = async (project: string) => (await j('POST', `/api/projects/${project}/tasks`, { cookie: nav, body: { title: project } })).body.id
  const b = (await j('POST', '/api/projects', { cookie: nav, body: { title: 'beta' } })).body.id
  const a = (await j('POST', '/api/projects', { cookie: nav, body: { title: 'Alpha' } })).body.id
  const c = (await j('POST', '/api/projects', { cookie: nav, body: { title: 'gamma' } })).body.id
  const tc = await task(c), ta = await task(a), tb = await task(b)
  // by last update: Alpha, gamma, beta
  for (const [id, at] of [[a, '2030-01-03'], [c, '2030-01-02'], [b, '2030-01-01']]) db.prepare('update projects set updated_at = ? where id = ?').run(at, id)
  const next = async (sort: string) => (await j('GET', `/api/tasks/${ta}?nav=all${sort}`, { cookie: nav })).body.nav.next.id
  expect(await next('')).toBe(tc)
  expect(await next('&sort=name')).toBe(tb) // Alpha, beta, gamma
})

test('move: a task goes to another of your projects with its runs and labels (by name); owner only, capped like an insert', async () => {
  const from = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'from' } })).body.id
  const to = (await j('POST', '/api/projects', { cookie: kim, body: { title: 'to' } })).body.id
  const t = (await j('POST', `/api/projects/${from}/tasks`, { cookie: kim, body: { title: 'Mover' } })).body.id
  await j('PUT', `/api/tasks/${t}`, { cookie: kim, body: { labels: ['Bug'] } })
  await j('POST', `/api/tasks/${t}/runs`, { body: {} })
  expect((await j('POST', `/api/tasks/${t}/move`, { cookie: root, body: { project: to } })).status).toBe(404)
  const rootP = (await j('POST', '/api/projects', { cookie: root, body: {} })).body.id
  expect((await j('POST', `/api/tasks/${t}/move`, { cookie: kim, body: { project: rootP } })).status).toBe(404)
  expect((await j('POST', `/api/tasks/${t}/move`, { cookie: kim, body: { project: from } })).status).toBe(400)
  expect((await j('POST', `/api/tasks/${t}/move`, { cookie: kim, body: { project: to } })).body).toEqual({ ok: true, project: to })
  const own = (await j('GET', `/api/tasks/${t}`, { cookie: kim })).body
  expect([own.project.id, own.labels, own.runs.length]).toEqual([to, ['Bug'], 1])
  expect((await j('GET', `/api/projects/${from}?q=`, { cookie: kim })).body.tasks).toEqual([])
  const tpl = (await j('POST', '/api/templates', { cookie: kim })).body.id
  expect((await j('POST', `/api/tasks/${tpl}/move`, { cookie: kim, body: { project: to } })).status).toBe(400)
  // a full project refuses it, and the task stays where it was, labels too
  const full = (await j('POST', '/api/projects', { cookie: kim, body: {} })).body.id
  for (let i = 0; i < 12; i++) await j('POST', `/api/projects/${full}/tasks`, { cookie: kim, body: {} })
  expect((await j('POST', `/api/tasks/${t}/move`, { cookie: kim, body: { project: full } })).status).toBe(409)
  expect((await j('GET', `/api/tasks/${t}`, { cookie: kim })).body).toMatchObject({ project: { id: to }, labels: ['Bug'] })
  // a project out of labels refuses it after the move ran: rolled back, still in `to` with its label
  const tagged = (await j('POST', '/api/projects', { cookie: kim, body: {} })).body.id
  for (let i = 0; i < 10; i++) {
    const x = (await j('POST', `/api/projects/${tagged}/tasks`, { cookie: kim, body: {} })).body.id
    await j('PUT', `/api/tasks/${x}`, { cookie: kim, body: { labels: Array.from({ length: 20 }, (_, k) => `l${i}-${k}`) } })
  }
  expect((await j('POST', `/api/tasks/${t}/move`, { cookie: kim, body: { project: tagged } })).status).toBe(409)
  expect((await j('GET', `/api/tasks/${t}`, { cookie: kim })).body).toMatchObject({ project: { id: to }, labels: ['Bug'] })
  expect((await j('GET', `/api/projects/${tagged}?q=`, { cookie: kim })).body.tasks).toHaveLength(10)
})
