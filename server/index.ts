import { DatabaseSync } from 'node:sqlite'
import { randomUUID, timingSafeEqual, createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { getSignedCookie, setSignedCookie, deleteCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import { taskToMarkdown } from './markdown.ts'
import type { Run, Task } from './markdown.ts'

const DATA_DIR = path.resolve(process.env.DATA_DIR ?? './data')
const UPLOADS = path.join(DATA_DIR, 'uploads')
const PASSWORD = process.env.ADMIN_PASSWORD ?? ''
const SECRET = process.env.SESSION_SECRET || createHash('sha256').update('specdrop:' + PASSWORD).digest('hex')
const MAX_FILE = Number(process.env.MAX_FILE_MB ?? 50) * 1024 * 1024
const MAX_TASK = Number(process.env.MAX_TASK_MB ?? 500) * 1024 * 1024
const ROOT = path.resolve(import.meta.dirname, '..')

if (!PASSWORD) console.warn('ADMIN_PASSWORD is not set — admin login is disabled')
fs.mkdirSync(UPLOADS, { recursive: true })

const db = new DatabaseSync(path.join(DATA_DIR, 'specdrop.db'))
db.exec(`
  pragma journal_mode = wal;
  pragma foreign_keys = on;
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
// Templates are tasks with template = 1: same editor and uploads, admin-only, never public.
if (!(db.prepare('pragma table_info(tasks)').all() as { name: string }[]).some((col) => col.name === 'template'))
  db.exec('alter table tasks add column template integer not null default 0')

const TASK_STATUSES = ['draft', 'ready', 'in_progress', 'done', 'failed']
const RUN_STATUSES = ['in_progress', 'done', 'failed']
const ITEM_KINDS = ['log', 'markdown', 'link', 'file', 'image', 'diagram', 'html']
const now = () => new Date().toISOString()

const getTask = (id: string) => {
  const row = db.prepare('select * from tasks where id = ?').get(id) as any
  return row ? ({ ...row, input: JSON.parse(row.input) } as Task) : null
}
const getRuns = (taskId: string): Run[] => {
  const runs = db.prepare('select * from runs where task_id = ? order by created_at').all(taskId) as any[]
  const items = db.prepare(`select items.* from items join runs on runs.id = items.run_id
    where runs.task_id = ? order by items.id`).all(taskId) as any[]
  return runs.map((r) => ({
    ...r,
    items: items.filter((i) => i.run_id === r.id).map(({ run_id, ...i }) => ({ ...i, data: JSON.parse(i.data) })),
  }))
}
const setTaskStatus = (id: string, status: string) =>
  db.prepare('update tasks set status = ?, updated_at = ? where id = ?').run(status, now(), id)

function dirSize(dir: string): number {
  if (!fs.existsSync(dir)) return 0
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .reduce((sum, e) => sum + fs.statSync(path.join(e.parentPath, e.name)).size, 0)
}

async function saveFile(taskId: string, file: File) {
  if (file.size > MAX_FILE) throw new HttpError(413, `File larger than ${MAX_FILE / 1024 / 1024}MB`)
  const dir = path.join(UPLOADS, taskId)
  if (dirSize(dir) + file.size > MAX_TASK) throw new HttpError(413, 'Task storage quota exceeded')
  const id = randomUUID()
  const name = (file.name || 'file').replace(/[^\w.-]+/g, '_').slice(-100).replace(/^\.+/, '_')
  fs.mkdirSync(path.join(dir, id), { recursive: true })
  fs.writeFileSync(path.join(dir, id, name), Buffer.from(await file.arrayBuffer()))
  return { url: `/files/${taskId}/${id}/${name}`, name: file.name || name, size: file.size, mime: file.type }
}

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

const baseUrl = (c: Context) => {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '')
  const proto = c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.slice(0, -1)
  return `${proto}://${c.req.header('x-forwarded-host') ?? c.req.header('host')}`
}
const isAdmin = async (c: Context) => !!PASSWORD && (await getSignedCookie(c, SECRET, 'sid')) === 'admin'

const app = new Hono()

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as any)
  console.error(err)
  return c.json({ error: 'Internal error' }, 500)
})

// ---------- auth ----------
// ponytail: global throttle, one failed guess per second; per-IP limits if attacks lock the admin out
let nextLoginAt = 0
app.post('/api/login', async (c) => {
  if (Date.now() < nextLoginAt) return c.json({ error: 'Too many attempts, try again in a second' }, 429)
  const { password } = await c.req.json<{ password?: string }>()
  const a = createHash('sha256').update(String(password ?? '')).digest()
  const b = createHash('sha256').update(PASSWORD).digest()
  if (!PASSWORD || !timingSafeEqual(a, b)) {
    nextLoginAt = Date.now() + 1000
    return c.json({ error: 'Wrong password' }, 401)
  }
  await setSignedCookie(c, 'sid', 'admin', SECRET, {
    httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 60 * 60 * 24 * 30,
    secure: baseUrl(c).startsWith('https'),
  })
  return c.json({ ok: true })
})
app.post('/api/logout', (c) => { deleteCookie(c, 'sid', { path: '/' }); return c.json({ ok: true }) })
app.get('/api/me', async (c) => c.json({ admin: await isAdmin(c) }))

// ---------- admin ----------
const admin = async (c: Context, next: () => Promise<void>) => {
  if (!(await isAdmin(c))) return c.json({ error: 'Unauthorized' }, 401)
  await next()
}

const list = (template: number) => (c: Context) => {
  const q = `%${c.req.query('q') ?? ''}%`
  return c.json(db.prepare(`select id, title, status, created_at, updated_at from tasks
    where template = ? and title like ? order by created_at desc`).all(template, q))
}
app.get('/api/tasks', admin, list(0))
app.get('/api/templates', admin, list(1))

// body.template: id of a template to copy title, blocks and files from
app.post('/api/tasks', admin, async (c) => {
  const body = await c.req.json<{ template?: string; suffix?: string }>().catch(() => ({} as { template?: string; suffix?: string }))
  const id = randomUUID()
  let title = '', input = '[]'
  if (body.template) {
    const tpl = getTask(body.template)
    if (!tpl?.template) return c.json({ error: 'Template not found' }, 404)
    const src = path.join(UPLOADS, tpl.id)
    if (fs.existsSync(src)) fs.cpSync(src, path.join(UPLOADS, id), { recursive: true })
    // suffix: client-local date, e.g. "Bug report · Sep 23"
    const suffix = String(body.suffix ?? now().slice(0, 10)).slice(0, 40)
    title = tpl.title && `${tpl.title} · ${suffix}`
    input = JSON.stringify(tpl.input).replaceAll(`/files/${tpl.id}/`, `/files/${id}/`)
  }
  db.prepare('insert into tasks (id, title, input, created_at, updated_at) values (?, ?, ?, ?, ?)').run(id, title, input, now(), now())
  return c.json({ id })
})

app.post('/api/templates', admin, (c) => {
  const id = randomUUID()
  db.prepare('insert into tasks (id, template, created_at, updated_at) values (?, 1, ?, ?)').run(id, now(), now())
  return c.json({ id })
})

app.put('/api/tasks/:id', admin, async (c) => {
  const id = c.req.param('id')!
  if (!getTask(id)) return c.json({ error: 'Not found' }, 404)
  const body = await c.req.json<{ title?: string; input?: unknown[]; status?: string }>()
  if (body.status && !TASK_STATUSES.includes(body.status)) return c.json({ error: 'Bad status' }, 400)
  if (body.input !== undefined && !Array.isArray(body.input)) return c.json({ error: 'input must be an array' }, 400)
  db.prepare(`update tasks set title = coalesce(?, title), input = coalesce(?, input),
    status = coalesce(?, status), updated_at = ? where id = ?`).run(
    body.title ?? null, body.input ? JSON.stringify(body.input) : null, body.status ?? null, now(), id)
  return c.json({ ok: true })
})

app.delete('/api/tasks/:id', admin, (c) => {
  const id = c.req.param('id')!
  db.prepare('delete from tasks where id = ?').run(id)
  fs.rmSync(path.join(UPLOADS, path.basename(id)), { recursive: true, force: true })
  return c.json({ ok: true })
})

// ---------- public: anyone with the task link (templates: admin only) ----------
const task = async (c: Context) => {
  const t = getTask(c.req.param('id')!)
  if (!t || (t.template && !(await isAdmin(c)))) throw new HttpError(404, 'Task not found')
  return t
}

app.get('/api/tasks/:id', async (c) => c.json({ task: await task(c), runs: getRuns(c.req.param('id')), admin: await isAdmin(c) }))

app.get('/api/tasks/:id/md', async (c) => {
  const t = await task(c)
  c.header('content-type', 'text/markdown; charset=utf-8')
  return c.body(taskToMarkdown(t, getRuns(t.id), baseUrl(c)))
})

app.post('/api/tasks/:id/files', bodyLimit({ maxSize: MAX_FILE + 1024 * 1024 }), async (c) => {
  const t = await task(c)
  const { file } = await c.req.parseBody()
  if (!(file instanceof File)) return c.json({ error: 'Missing "file" field' }, 400)
  return c.json(await saveFile(t.id, file))
})

app.post('/api/tasks/:id/runs', async (c) => {
  const t = await task(c)
  const body = await c.req.json<{ summary?: string }>().catch(() => ({} as { summary?: string }))
  const id = randomUUID()
  db.prepare('insert into runs (id, task_id, summary, created_at) values (?, ?, ?, ?)').run(id, t.id, String(body.summary ?? ''), now())
  setTaskStatus(t.id, 'in_progress')
  return c.json({ id })
})

const run = (c: Context, taskId: string) => {
  const r = db.prepare('select * from runs where id = ? and task_id = ?').get(c.req.param('runId')!, taskId) as any
  if (!r) throw new HttpError(404, 'Run not found')
  return r
}

app.patch('/api/tasks/:id/runs/:runId', async (c) => {
  const t = await task(c)
  const r = run(c, t.id)
  const body = await c.req.json<{ status?: string; summary?: string }>()
  if (body.status && !RUN_STATUSES.includes(body.status)) return c.json({ error: `status must be one of ${RUN_STATUSES}` }, 400)
  const finished = body.status && body.status !== 'in_progress' ? now() : null
  db.prepare('update runs set status = coalesce(?, status), summary = coalesce(?, summary), finished_at = coalesce(?, finished_at) where id = ?')
    .run(body.status ?? null, body.summary ?? null, finished, r.id)
  if (body.status) setTaskStatus(t.id, body.status)
  return c.json({ ok: true })
})

app.post('/api/tasks/:id/runs/:runId/items', bodyLimit({ maxSize: MAX_FILE + 1024 * 1024 }), async (c) => {
  const t = await task(c)
  const r = run(c, t.id)
  let kind: string
  let data: Record<string, unknown>
  if ((c.req.header('content-type') ?? '').startsWith('multipart/')) {
    const body = await c.req.parseBody()
    if (!(body.file instanceof File)) return c.json({ error: 'Missing "file" field' }, 400)
    data = await saveFile(t.id, body.file)
    kind = String(data.mime).startsWith('image/') ? 'image' : 'file'
    if (typeof body.caption === 'string') data.caption = body.caption
  } else {
    const body = await c.req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'Body must be a JSON object' }, 400)
    ;({ kind, ...data } = body)
    if (!ITEM_KINDS.includes(kind)) return c.json({ error: `kind must be one of ${ITEM_KINDS}` }, 400)
    if ((kind === 'link' || kind === 'file' || kind === 'image') && !/^(https?:\/\/|\/files\/)/.test(String(data.url)))
      return c.json({ error: 'url must be http(s)' }, 400)
    if (kind === 'diagram') {
      const d = data.diagram as any
      if (!Array.isArray(d?.nodes)) return c.json({ error: 'diagram.nodes required' }, 400)
      data.diagram = { kind: String(d.kind ?? 'flowchart'), nodes: d.nodes, edges: Array.isArray(d.edges) ? d.edges : [] }
    }
  }
  const info = db.prepare('insert into items (run_id, kind, data, created_at) values (?, ?, ?, ?)')
    .run(r.id, kind, JSON.stringify(data), now())
  db.prepare('update tasks set updated_at = ? where id = ?').run(now(), t.id)
  return c.json({ id: Number(info.lastInsertRowid), kind, ...data })
})

// ---------- files: sandboxed so uploaded html/svg can never run on this origin ----------
app.use('/files/*', async (c, next) => {
  await next()
  c.header('content-security-policy', "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'")
  c.header('x-content-type-options', 'nosniff')
})
app.use('/files/*', serveStatic({ root: path.relative(process.cwd(), UPLOADS), rewriteRequestPath: (p) => p.replace(/^\/files/, '') }))
app.all('/files/*', (c) => c.text('File not found', 404))
app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404))

// ---------- skill ----------
app.get('/skill/SKILL.md', (c) => {
  c.header('content-type', 'text/markdown; charset=utf-8')
  return c.body(fs.readFileSync(path.join(ROOT, 'skill/specdrop/SKILL.md'), 'utf8'))
})
app.get('/install.sh', (c) => {
  c.header('content-type', 'text/plain; charset=utf-8')
  return c.body(`#!/bin/sh
set -e
DIR="\${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}/specdrop"
mkdir -p "$DIR"
curl -fsSL ${baseUrl(c)}/skill/SKILL.md -o "$DIR/SKILL.md"
echo "specdrop skill installed to $DIR"
`)
})

// Agents fetching the task page (curl, fetch tools) get Markdown instead of the SPA shell.
app.get('/t/:id', async (c, next) => {
  const accept = c.req.header('accept') ?? ''
  if (accept.includes('text/html') && !accept.includes('text/markdown')) return next()
  const t = getTask(c.req.param('id'))
  if (!t || t.template) return c.text('Task not found. Check the link — tasks can be deleted.', 404)
  c.header('content-type', 'text/markdown; charset=utf-8')
  return c.body(taskToMarkdown(t, getRuns(t.id), baseUrl(c)))
})

// ---------- frontend ----------
const DIST = path.relative(process.cwd(), path.join(ROOT, 'dist'))
app.use('/*', serveStatic({ root: DIST }))
// SPA shell for every page; unknown pages and missing tasks keep a real 404 status (the app renders the 404 view)
app.get('*', (c) => {
  const p = c.req.path
  const page = p.match(/^\/(t|templates)\/([\w-]+)$/)
  const found = ['/', '/login', '/templates'].includes(p) || (page && getTask(page[2])?.template === (page[1] === 'templates' ? 1 : 0))
  return c.html(fs.readFileSync(path.join(DIST, 'index.html'), 'utf8'), found ? 200 : 404)
})

const port = Number(process.env.PORT ?? 3000)
serve({ fetch: app.fetch, port }, () => console.log(`specdrop on http://localhost:${port}`))
