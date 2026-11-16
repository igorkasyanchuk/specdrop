import { test, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Cross-user isolation: one user's projects, tasks, templates, output, tokens and account stay out of another user's reach
// (and out of an admin's, except the admin pages). A task link is the one deliberate door: it opens that task only.
Object.assign(process.env, {
  DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'specdrop-iso-')), ADMIN_EMAIL: 'root@x.dev', ADMIN_PASSWORD: 'rootpass1', SESSION_SECRET: 'iso-secret',
})
delete process.env.PUBLIC_URL
const { app } = await import('./app.ts')

type Opts = { cookie?: string; body?: unknown; headers?: Record<string, string> }
async function j(method: string, url: string, { cookie, body, headers = {} }: Opts = {}) {
  const h: Record<string, string> = { ...headers, ...(cookie && { cookie }), ...(body !== undefined && { 'content-type': 'application/json' }) }
  const res = await app.request(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  return { status: res.status, text, body: (() => { try { return JSON.parse(text) } catch { return text } })() as any }
}
async function login(email: string, password: string) {
  const res = await app.request('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  expect(res.status).toBe(200)
  return res.headers.get('set-cookie')!.split(';')[0]
}

const root = await login('root@x.dev', 'rootpass1')
const aliceId = (await j('POST', '/api/users', { cookie: root, body: { email: 'alice@x.dev', password: 'alicepass1', first_name: 'Alice' } })).body.id
await j('POST', '/api/users', { cookie: root, body: { email: 'mallory@x.dev', password: 'mallorypass1' } })
const alice = await login('alice@x.dev', 'alicepass1')
const mallory = await login('mallory@x.dev', 'mallorypass1')

// alice's world: a project with context and links, a task with a run, output and a comment, a snippet template, a token
const P = (await j('POST', '/api/projects', { cookie: alice, body: { title: 'Secret project', description: 'secret description' } })).body.id
await j('PUT', `/api/projects/${P}`, { cookie: alice, body: { agent_context: 'secret context', github: 'https://github.com/alice/secret' } })
const T = (await j('POST', `/api/projects/${P}/tasks`, { cookie: alice, body: { title: 'Secret task', text: '- [ ] secret step' } })).body.id
const TPL = (await j('POST', '/api/templates', { cookie: alice })).body.id
await j('PUT', `/api/tasks/${TPL}`, { cookie: alice, body: { title: 'Secret template', snippet: true, input: [{ type: 'paragraph', content: [{ type: 'text', text: 'secret snippet', styles: {} }], children: [] }] } })
const NOTE = (await j('POST', '/api/notes', { cookie: alice })).body.id
await j('PUT', `/api/tasks/${NOTE}`, { cookie: alice, body: { title: 'Secret note', input: [{ type: 'paragraph', content: [{ type: 'text', text: 'secret note text', styles: {} }], children: [] }] } })
const PNOTE = (await j('POST', '/api/notes', { cookie: alice, body: { title: 'Secret project note', project: P } })).body.id
await j('PUT', '/api/openrouter', { cookie: alice, body: { key: 'sk-or-v1-secretkey9876' } })
const R = (await j('POST', `/api/tasks/${T}/runs`, { body: {} })).body.id
const M = (await j('POST', `/api/tasks/${T}/runs/${R}/items`, { body: { kind: 'markdown', text: 'secret output' } })).body.id
const Q = (await j('POST', `/api/tasks/${T}/runs/${R}/items`, { body: { kind: 'question', text: 'secret question?' } })).body.id
await j('POST', `/api/tasks/${T}/runs/${R}/comments`, { cookie: alice, body: { text: 'secret comment' } })
const token = (await j('POST', '/api/tokens', { cookie: alice, body: { name: 'alice laptop' } })).body
const child = (await j('POST', `/api/tasks/${T}/tasks`, { body: { title: 'Secret child', text: 'x' } })).body.id
await j('PUT', `/api/tasks/${T}`, { cookie: alice, body: { labels: ['secret label'] } })
const L = (await j('GET', `/api/projects/${P}`, { cookie: alice })).body.labels[0].id
const upload = new FormData()
upload.append('file', new File(['secret file'], 'secret.txt', { type: 'text/plain' }))
const F = await (await app.request(`/api/projects/${P}/files`, { method: 'POST', headers: { cookie: alice }, body: upload })).json() as { id: string; url: string }
// mallory's own things, to aim alice's ids through
const MP = (await j('POST', '/api/projects', { cookie: mallory, body: { title: 'Mine' } })).body.id
const MT = (await j('POST', `/api/projects/${MP}/tasks`, { cookie: mallory, body: { title: 'Mine too' } })).body.id
const MR = (await j('POST', `/api/tasks/${MT}/runs`, { body: {} })).body.id
const malloryToken = (await j('POST', '/api/tokens', { cookie: mallory })).body.token

const SECRETS = ['Secret', 'secret', '9876', aliceId, P, TPL, NOTE, PNOTE, child, token.id, 'alice@x.dev', 'Alice']
const leaks = (text: string) => SECRETS.filter((s) => text.includes(s))

// every owner route, aimed at alice's rows
const OWNER_ROUTES: [string, string, unknown?][] = [
  ['GET', `/api/projects/${P}`], ['PUT', `/api/projects/${P}`, { title: 'pwned', archived: true }], ['DELETE', `/api/projects/${P}`],
  ['GET', `/api/projects/${P}/stats`], ['POST', `/api/projects/${P}/tasks`, { title: 'planted' }], ['DELETE', `/api/projects/${P}/labels/${L}`],
  ['DELETE', `/api/projects/${MP}/labels/${L}`],
  ['PUT', `/api/projects/${P}`, { public: true }], ['POST', `/api/projects/${P}/icon`, { from: 'website' }], ['DELETE', `/api/projects/${P}/icon`],
  ['POST', `/api/projects/${P}/files`, {}], ['PUT', `/api/projects/${P}/files/${F.id}`, { name: 'pwned' }], ['DELETE', `/api/projects/${P}/files/${F.id}`],
  ['PUT', `/api/projects/${MP}/files/${F.id}`, { name: 'pwned' }], ['DELETE', `/api/projects/${MP}/files/${F.id}`],
  ['PUT', `/api/tasks/${T}`, { labels: ['planted'] }],
  ['POST', `/api/projects/${P}/tasks`, { template: TPL }], ['POST', `/api/projects/${MP}/tasks`, { template: TPL }],
  ['PUT', `/api/tasks/${T}`, { title: 'pwned', status: 'done', input: [] }], ['DELETE', `/api/tasks/${T}`],
  ['PUT', `/api/tasks/${TPL}`, { title: 'pwned' }], ['DELETE', `/api/tasks/${TPL}`], ['GET', `/api/tasks/${TPL}`], ['GET', `/api/tasks/${TPL}/md`],
  ['PUT', `/api/tasks/${NOTE}`, { title: 'pwned' }], ['DELETE', `/api/tasks/${NOTE}`], ['GET', `/api/tasks/${NOTE}`], ['GET', `/api/tasks/${NOTE}/md`],
  ['PUT', `/api/tasks/${PNOTE}`, { title: 'pwned' }], ['GET', `/api/tasks/${PNOTE}`], ['POST', '/api/notes', { title: 'planted', project: P }],
  ['POST', `/api/tasks/${T}/snippets`, { ids: [TPL] }], ['POST', `/api/tasks/${MT}/snippets`, { ids: [TPL] }],
  ['POST', `/api/tasks/${T}/promote`, { picks: [{ item: M }] }],
  ['POST', `/api/tasks/${T}/move`, { project: MP }], ['POST', `/api/tasks/${MT}/move`, { project: P }],
  ['POST', `/api/tasks/${T}/duplicate`], ['POST', `/api/tasks/${TPL}/duplicate`], ['POST', `/api/projects/${P}/archive-done`, { brainstorm: false }],
  ['POST', `/api/tasks/${T}/runs/${R}/items/${Q}/answer`, { text: 'pwned' }], ['POST', `/api/tasks/${T}/runs/${R}/comments`, { text: 'pwned' }],
  ['PUT', `/api/tasks/${T}/runs/${R}/items/${M}`, { text: 'pwned' }], ['DELETE', `/api/tasks/${T}/runs/${R}/items/${M}`],
  ['DELETE', `/api/tokens/${token.id}`], ['PATCH', `/api/users/${aliceId}`, { password: 'pwnedpass1', email: 'm@x.dev' }],
  ['DELETE', `/api/users/${aliceId}`], ['GET', '/api/users'], ['GET', '/api/admin/stats'], ['POST', '/api/users', { email: 'x@x.dev', password: 'xxxxxxxx', admin: true }],
]

test('another user gets 403/404 on every owner route, and learns nothing from it', async () => {
  for (const [method, url, body] of OWNER_ROUTES) {
    const r = await j(method, url, { cookie: mallory, body })
    expect([403, 404], `${method} ${url}`).toContain(r.status)
    expect(leaks(r.text), `${method} ${url}`).toEqual([])
  }
  // an existing id answers exactly like a made-up one, so ids can't be probed
  const ghost = '00000000-0000-4000-8000-000000000000'
  for (const kind of ['projects', 'tasks']) {
    const [real, fake] = await Promise.all([j('PUT', `/api/${kind}/${kind === 'projects' ? P : T}`, { cookie: mallory, body: {} }), j('PUT', `/api/${kind}/${ghost}`, { cookie: mallory, body: {} })])
    expect(real).toEqual(fake)
  }
})

test('an admin is no superuser for content: owner routes 404 for them too', async () => {
  for (const [method, url, body] of OWNER_ROUTES.filter(([, url]) => !url.startsWith('/api/users') && !url.startsWith('/api/admin'))) {
    const r = await j(method, url, { cookie: root, body })
    expect(r.status, `${method} ${url}`).toBe(404)
  }
  // the admin pages count what users have, they don't show it
  expect(leaks((await j('GET', '/api/admin/stats', { cookie: root })).text)).toEqual([])
  expect(leaks((await j('GET', '/api/users', { cookie: root })).text).filter((s) => ![aliceId, 'alice@x.dev', 'Alice'].includes(s))).toEqual([])
})

test('without a session every owner route is 401', async () => {
  for (const [method, url, body] of [...OWNER_ROUTES, ['GET', '/api/projects'], ['GET', '/api/templates'], ['GET', '/api/notes'], ['GET', '/api/search'], ['GET', '/api/active'],
    ['GET', '/api/tokens'], ['POST', '/api/tokens', {}], ['POST', '/api/logout-all'], ['POST', '/api/projects', {}], ['POST', '/api/templates'], ['POST', '/api/notes'],
    ['GET', '/api/openrouter'], ['PUT', '/api/openrouter', { key: 'planted' }]] as [string, string, unknown?][]) {
    // template and note routes answer 404 to strangers (they look like public task routes); everything else asks for a login
    const r = await j(method, url, { body })
    expect(r.status === 401 || ((url.includes(TPL) || url.includes(NOTE) || url.includes(PNOTE)) && r.status === 404), `${method} ${url} → ${r.status}`).toBe(true)
    expect(leaks(r.text), `${method} ${url}`).toEqual([])
  }
  // a cookie signed with another secret, or a made-up session id, is nobody
  const forged = `sid=${encodeURIComponent('abc.def')}`
  expect((await j('GET', '/api/projects', { cookie: forged })).status).toBe(401)
  expect((await j('GET', '/api/me', { cookie: forged })).body.user).toBeNull()
})

test('lists, search, quick bar and tokens show only your own', async () => {
  const ids = (r: { body: { id: string }[] }) => r.body.map((x) => x.id)
  expect(ids(await j('GET', '/api/projects', { cookie: mallory }))).toEqual([MP])
  expect((await j('GET', '/api/templates', { cookie: mallory })).body).toEqual([])
  expect((await j('GET', '/api/notes', { cookie: mallory })).body).toEqual([])
  expect((await j('GET', '/api/openrouter', { cookie: mallory })).body).toEqual({ key: null }) // your own key only
  expect((await j('GET', `/api/tokens`, { cookie: mallory })).body.map((k: { name: string }) => k.name)).toEqual(['computer 1'])
  // recent= carries ids visited in this browser: someone else's task id isn't listed, whatever the query
  for (const q of ['', 'Secret', '%']) {
    const r = await j('GET', `/api/search?q=${encodeURIComponent(q)}&recent=${T},${child}`, { cookie: mallory })
    expect(leaks(r.text), q).toEqual([])
    expect(r.text).not.toContain(T)
  }
  // alice's task is in progress: only her quick bar shows it
  expect(ids(await j('GET', '/api/active', { cookie: alice }))).toContain(T)
  expect((await j('GET', '/api/active', { cookie: mallory })).text).not.toContain(T)
  // an agent token is its user's only: mallory's lists her projects and can't add to alice's
  const bearer = { authorization: `Bearer ${malloryToken}` }
  expect(ids(await j('GET', '/api/projects', { headers: bearer }))).toEqual([MP])
  expect((await j('POST', `/api/projects/${P}/tasks`, { headers: bearer, body: { title: 'planted' } })).status).toBe(404)
  expect(ids(await j('GET', '/api/projects', { headers: { authorization: `Bearer ${token.token}` } }))).toEqual([P])
})

test('labels stay alice’s: her task keeps its label after every attempt', async () => {
  expect((await j('GET', `/api/tasks/${T}`, { cookie: alice })).body.labels).toEqual(['secret label'])
  expect((await j('GET', `/api/projects/${MP}`, { cookie: mallory })).text).not.toContain('secret')
})

test('a task link opens that task only: no owner, project, children or neighbours; its run ids don\'t cross tasks', async () => {
  const r = await j('GET', `/api/tasks/${T}`, { cookie: mallory })
  expect(r.status).toBe(200)
  expect(r.body).toMatchObject({ owner: false, project: null, children: [], nav: null })
  expect(r.body.task).not.toHaveProperty('user_id')
  expect(r.body.task).not.toHaveProperty('project_id')
  expect(r.body.task).not.toHaveProperty('parent_id')
  for (const s of [aliceId, P, child, 'alice@x.dev', 'secret description', 'Secret child']) expect(r.text).not.toContain(s)
  // the agent Markdown carries the project context (by design) but not the owner, the project id or the children's ids
  const md = (await j('GET', `/api/tasks/${T}/md`)).text
  expect(md).toContain('secret context')
  for (const s of [aliceId, P, child, 'alice@x.dev', 'secret description']) expect(md).not.toContain(s)
  // a run of alice's task can't be reached through mallory's task link, nor the other way round
  for (const [method, url, body] of [['GET', `/api/tasks/${MT}/runs/${R}`], ['PATCH', `/api/tasks/${MT}/runs/${R}`, { status: 'failed' }],
    ['POST', `/api/tasks/${MT}/runs/${R}/items`, { kind: 'log', text: 'planted' }], ['GET', `/api/tasks/${T}/runs/${MR}`]] as [string, string, unknown?][]) {
    expect((await j(method, url, { body })).status, `${method} ${url}`).toBe(404)
  }
})

test('a share link shows the spec and output, never an id that writes', async () => {
  const sid = (await j('GET', `/api/tasks/${T}`, { cookie: alice })).body.task.share_id
  const r = await j('GET', `/api/share/${sid}`)
  expect(r.status).toBe(200)
  expect(r.text).toContain('secret output')
  for (const [n, s] of Object.entries({ T, aliceId, P, child, token: token.id })) expect(r.text, n).not.toContain(s)
  expect(r.body.runs[0]).not.toHaveProperty('agent')
  // run ids do show; without the task id they open nothing, also not with the share id in its place
  expect(r.text).toContain(R)
  for (const [method, url, body] of [['GET', `/api/tasks/${sid}/runs/${R}`], ['PATCH', `/api/tasks/${sid}/runs/${R}`, { status: 'failed' }],
    ['POST', `/api/tasks/${sid}/runs/${R}/items`, { kind: 'log', text: 'planted' }], ['GET', `/api/tasks/${sid}`], ['POST', `/api/tasks/${sid}/runs`, {}]] as [string, string, unknown?][])
    expect((await j(method, url, { body })).status, `${method} ${url}`).toBe(404)
})

test('a public project page and a note’s share link carry share ids and titles, never an id that writes or owns', async () => {
  const sid = (await j('PUT', `/api/projects/${P}`, { cookie: alice, body: { public: true } })).body.share_id
  const pub = await j('GET', `/api/pub/${sid}`)
  expect(pub.body.notes.map((n: { title: string }) => n.title)).toEqual(['Secret project note'])
  for (const [n, s] of Object.entries({ T, aliceId, P, PNOTE, NOTE, child, token: token.id, email: 'alice@x.dev' })) expect(pub.text, n).not.toContain(s)
  const note = await j('GET', `/s/${pub.body.notes[0].id}`.replace('/s/', '/api/share/'))
  expect(note.body.task.title).toBe('Secret project note')
  for (const [n, s] of Object.entries({ aliceId, P, PNOTE })) expect(note.text, n).not.toContain(s)
  // the share id opens nothing that writes, and alice's own notes page never lists it
  expect((await j('PUT', `/api/tasks/${pub.body.notes[0].id}`, { cookie: mallory, body: { title: 'pwned' } })).status).toBe(404)
  await j('PUT', `/api/projects/${P}`, { cookie: alice, body: { public: false } })
  expect((await j('GET', `/api/pub/${sid}`)).status).toBe(404)
})

test('after all that, alice\'s data is as she left it', async () => {
  const p = (await j('GET', `/api/projects/${P}`, { cookie: alice })).body
  expect(p.project).toMatchObject({ title: 'Secret project', archived: 0, agent_context: 'secret context' })
  expect(p.tasks.map((t: { title: string }) => t.title).sort()).toEqual(['Secret child', 'Secret task'])
  expect(p.notes.map((n: { title: string }) => n.title)).toEqual(['Secret project note'])
  expect(p.files.map((f: { id: string; name: string }) => [f.id, f.name])).toEqual([[F.id, 'secret.txt']])
  expect(p.project).toMatchObject({ icon: '', share_id: null })
  expect((await j('GET', '/api/openrouter', { cookie: alice })).body).toEqual({ key: '…9876' })
  const t = (await j('GET', `/api/tasks/${T}`, { cookie: alice })).body
  expect(t.task).toMatchObject({ title: 'Secret task', status: 'in_progress' })
  expect(t.runs[0].items.map((i: { kind: string }) => i.kind)).toEqual(['markdown', 'question', 'comment'])
  expect(t.runs[0].items[1].data.answer).toBeUndefined()
  expect((await j('GET', '/api/templates', { cookie: alice })).body.map((x: { title: string }) => x.title)).toEqual(['Secret template'])
  expect((await j('GET', '/api/notes', { cookie: alice })).body.map((x: { title: string }) => x.title)).toEqual(['Secret note'])
  expect((await j('GET', '/api/tokens', { cookie: alice })).body.map((k: { id: string }) => k.id)).toEqual([token.id])
  expect((await j('GET', '/api/me', { cookie: alice })).body.user).toMatchObject({ id: aliceId, email: 'alice@x.dev', admin: 0 })
  expect((await j('GET', '/api/users', { cookie: root })).body.map((u: { email: string }) => u.email).sort()).toEqual(['alice@x.dev', 'mallory@x.dev', 'root@x.dev'])
})
