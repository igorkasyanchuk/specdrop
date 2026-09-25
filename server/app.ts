import { randomUUID, createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Hono } from 'hono'
import type { Context, Next } from 'hono'
import { serveStatic } from '@hono/node-server/serve-static'
import { getSignedCookie, setSignedCookie, deleteCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import { secureHeaders } from 'hono/secure-headers'
import { markdownToBlocks, normalizeDiagram, taskToMarkdown } from './markdown.ts'
import {
  DATA_DIR, UPLOADS, bootstrap, createProject, createUser, db, getRuns, getTask, hashPassword, now, removeUploads, sessionSecret, verifyPassword,
} from './db.ts'
import type { User } from './db.ts'

const PASSWORD = process.env.ADMIN_PASSWORD ?? ''
const SECRET = process.env.SESSION_SECRET || sessionSecret()
// Limits: everything writable through a public task link is capped. Env overrides, defaults in the README.
const MB = 1024 * 1024
const MAX_FILE = Number(process.env.MAX_FILE_MB ?? 10) * MB
const MAX_VIDEO = Number(process.env.MAX_VIDEO_MB ?? 50) * MB
const MAX_TASK = Number(process.env.MAX_TASK_MB ?? 100) * MB
const MAX_BODY = Number(process.env.MAX_BODY_KB ?? 1024) * 1024
const MAX_RUNS = Number(process.env.MAX_RUNS ?? 100)
const MAX_ITEMS = Number(process.env.MAX_ITEMS ?? 1000)
const MAX_PROJECT_TASKS = Number(process.env.MAX_PROJECT_TASKS ?? 1000)
const MAX_TASK_BLOCKS = Number(process.env.MAX_TASK_BLOCKS ?? 2000)
const ROOT = path.resolve(import.meta.dirname, '..')
const DIST = path.relative(process.cwd(), path.join(ROOT, 'dist'))

bootstrap(process.env.ADMIN_EMAIL ?? 'admin', PASSWORD)

// archived: out of the project's list unless asked for; nothing is deleted
const TASK_STATUSES = ['draft', 'ready', 'in_progress', 'done', 'failed', 'archived']
const RUN_STATUSES = ['in_progress', 'done', 'failed']
const ITEM_KINDS = ['log', 'markdown', 'link', 'file', 'image', 'video', 'diagram', 'html']
// Compared against when the email is unknown, so a miss costs the same scrypt as a hit.
const DUMMY_HASH = hashPassword(randomUUID())

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

const setTaskStatus = (id: string, status: string) =>
  db.prepare('update tasks set status = ?, updated_at = ? where id = ?').run(status, now(), id)

function dirSize(dir: string): number {
  if (!fs.existsSync(dir)) return 0
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .reduce((sum, e) => sum + fs.statSync(path.join(e.parentPath, e.name)).size, 0)
}
// bytes on disk per task id (one dir per task under UPLOADS)
const uploadSizes = (): Record<string, number> => Object.fromEntries(fs.readdirSync(UPLOADS, { withFileTypes: true })
  .filter((e) => e.isDirectory()).map((e) => [e.name, dirSize(path.join(UPLOADS, e.name))]))
// bytes of spec + output JSON in the DB, per user
const CONTENT = `coalesce((select sum(length(cast(t.input as blob))) from tasks t where t.user_id = u.id), 0) +
  coalesce((select sum(length(cast(i.data as blob))) from items i join runs r on r.id = i.run_id join tasks t on t.id = r.task_id where t.user_id = u.id), 0)`

// curl -F sends videos as application/octet-stream: the extension says what they are
const VIDEO_EXT: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }
const mimeOf = (f: File) => {
  if (f.type && f.type !== 'application/octet-stream') return f.type
  return VIDEO_EXT[f.name.split('.').pop()!.toLowerCase()] ?? f.type
}

async function saveFile(taskId: string, file: File) {
  const mime = mimeOf(file)
  // ponytail: the type is the caller's word, so a non-video named .mp4 gets the video limit; MAX_TASK still caps the task
  const max = mime.startsWith('video/') ? MAX_VIDEO : MAX_FILE
  if (file.size > max) throw new HttpError(413, `File larger than ${max / MB}MB`)
  const dir = path.join(UPLOADS, taskId)
  if (dirSize(dir) + file.size > MAX_TASK) throw new HttpError(413, 'Task storage quota exceeded')
  const id = randomUUID()
  const name = (file.name || 'file').replace(/[^\w.-]+/g, '_').slice(-100).replace(/^\.+/, '_')
  fs.mkdirSync(path.join(dir, id), { recursive: true })
  fs.writeFileSync(path.join(dir, id, name), Buffer.from(await file.arrayBuffer()))
  return { url: `/files/${taskId}/${id}/${name}`, name: file.name || name, size: file.size, mime }
}

const baseUrl = (c: Context) => {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '')
  const proto = c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.slice(0, -1)
  return `${proto}://${c.req.header('x-forwarded-host') ?? c.req.header('host')}`
}

// Session = signed `userId:stamp`; the stamp comes from the password hash, so a password change ends other sessions.
const stamp = (hash: string) => createHash('sha256').update(hash).digest('hex').slice(0, 16)
const startSession = (c: Context, id: string, hash: string) => setSignedCookie(c, 'sid', `${id}:${stamp(hash)}`, SECRET, {
  httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 60 * 60 * 24 * 30, secure: baseUrl(c).startsWith('https'),
})
async function currentUser(c: Context): Promise<User | null> {
  const [id, sig] = String(await getSignedCookie(c, SECRET, 'sid') || '').split(':')
  const row = id && db.prepare('select id, email, first_name, last_name, admin, created_at, password from users where id = ?').get(id) as
    (User & { password: string }) | undefined
  if (!row || sig !== stamp(row.password)) return null
  const { password, ...user } = row
  return user
}
const me = (c: Context) => c.get('user' as never) as User

const json = async <T>(c: Context) => {
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Body must be a JSON object')
  return body as T
}

export const app = new Hono()

// Optional error tracking: Sentry envelope to any Sentry-compatible DSN (Bugsink, GlitchTip, Sentry).
// Only the route pattern is sent, never the path: task UUIDs are access keys.
// ponytail: plain fetch, no SDK; no breadcrumbs or source context, add @sentry/node if those matter
export function report(err: Error, route: string, method: string) {
  const dsn = URL.parse(process.env.BUGSINK_DSN ?? '')
  if (!dsn) return
  const frames = (err.stack ?? '').split('\n').slice(1).reverse().map((l) => {
    const m = l.match(/at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/)
    return m ? { function: m[1] ?? '?', filename: m[2], lineno: +m[3], colno: +m[4] } : { function: l.trim() }
  })
  const event_id = randomUUID().replaceAll('-', '')
  const event = {
    event_id, timestamp: Date.now() / 1000, platform: 'node', level: 'error',
    transaction: `${method} ${route}`, request: { method, url: route },
    exception: { values: [{ type: err.name, value: err.message, stacktrace: { frames } }] },
  }
  fetch(`${dsn.origin}/api${dsn.pathname}/envelope/`, {
    method: 'POST',
    headers: { 'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${dsn.username}` },
    body: [{ event_id }, { type: 'event' }, event].map((x) => JSON.stringify(x)).join('\n'),
  }).catch(() => {})
}

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as any)
  console.error(err)
  report(err, c.req.routePath, c.req.method)
  return c.json({ error: 'Internal error' }, 500)
})

// No CORP: HTML output runs in a sandboxed iframe with an opaque origin and must still load /files images.
app.use('*', secureHeaders({ xFrameOptions: 'DENY', crossOriginResourcePolicy: false }))
// Multipart uploads to the two file routes may carry a file; every other API body is small JSON.
const UPLOAD_ROUTE = /^\/api\/tasks\/[^/]+\/(files|runs\/[^/]+\/items)$/
const tooLarge = (c: Context) => c.json({ error: 'Request body too large' }, 413)
const fileBody = bodyLimit({ maxSize: Math.max(MAX_FILE, MAX_VIDEO) + 64 * 1024, onError: tooLarge })
const jsonBody = bodyLimit({ maxSize: MAX_BODY, onError: tooLarge })
app.use('/api/*', (c, next) =>
  (UPLOAD_ROUTE.test(c.req.path) && c.req.header('content-type')?.startsWith('multipart/') ? fileBody : jsonBody)(c, next))

// ---------- auth ----------
// ponytail: global throttle, one failed guess per second; per-IP limits if attacks lock users out
let nextLoginAt = 0
app.post('/api/login', async (c) => {
  const { email, password } = await json<{ email?: string; password?: string }>(c)
  // checked after the await, so the check and the (sync) password verify can't interleave across parallel requests
  if (Date.now() < nextLoginAt) return c.json({ error: 'Too many attempts, try again in a second' }, 429)
  const row = db.prepare('select id, password from users where email = ?').get(String(email ?? '').trim()) as
    { id: string; password: string } | undefined
  const ok = verifyPassword(String(password ?? ''), row?.password ?? DUMMY_HASH) && row
  if (!ok) {
    nextLoginAt = Date.now() + 1000
    return c.json({ error: 'Wrong email or password' }, 401)
  }
  await startSession(c, row.id, row.password)
  return c.json({ ok: true })
})
app.post('/api/logout', (c) => { deleteCookie(c, 'sid', { path: '/' }); return c.json({ ok: true }) })
app.get('/api/me', async (c) => c.json({ user: await currentUser(c) }))

const auth = async (c: Context, next: Next) => {
  const user = await currentUser(c)
  if (!user) return c.json({ error: 'Unauthorized' }, 401)
  c.set('user' as never, user as never)
  await next()
}
const adminOnly = async (c: Context, next: Next) => {
  if (!me(c).admin) return c.json({ error: 'Admins only' }, 403)
  await next()
}

// Rows of other users are reported as missing, not forbidden, so ids can't be probed.
function owned<T extends { user_id: string | null }>(c: Context, table: 'projects' | 'tasks', id: string): T {
  const row = db.prepare(`select * from ${table} where id = ?`).get(id) as T | undefined
  if (!row || row.user_id !== me(c).id) throw new HttpError(404, 'Not found')
  return row
}

// ---------- users (invite-only: admins add people) ----------
// ponytail: sizes are computed per call (SQL sums + a walk of the uploads dir); store them if this gets slow
app.get('/api/users', auth, adminOnly, (c) => {
  const sizes = uploadSizes(), files: Record<string, number> = {}
  for (const t of db.prepare('select id, user_id from tasks').all() as { id: string; user_id: string }[]) files[t.user_id] = (files[t.user_id] ?? 0) + (sizes[t.id] ?? 0)
  return c.json((db.prepare(`
  select u.id, u.email, u.first_name, u.last_name, u.admin, u.created_at,
    (select count(*) from projects p where p.user_id = u.id) as projects,
    (select count(*) from tasks t where t.user_id = u.id and t.template = 0) as tasks,
    (select max(t.updated_at) from tasks t where t.user_id = u.id) as last_active,
    ${CONTENT} as content
  from users u order by u.created_at`).all() as { id: string }[]).map((u) => ({
    ...u, files: files[u.id] ?? 0,
  })))
})

// Admin dashboard numbers. storage: uploaded files; content: spec + output JSON in the DB.
app.get('/api/admin/stats', auth, adminOnly, (c) => {
  const count = (sql: string) => (db.prepare(`select count(*) as n from ${sql}`).get() as { n: number }).n
  const grouped = (sql: string) => Object.fromEntries((db.prepare(sql).all() as { k: string; n: number }[]).map((r) => [r.k, r.n]))
  const since = new Date(Date.now() - 13 * 864e5).toISOString().slice(0, 10)
  const perDay = (table: string, extra = '') => grouped(`select substr(created_at, 1, 10) as k, count(*) as n from ${table}
    where created_at >= '${since}' ${extra} group by k`)
  const tasks = perDay('tasks', 'and template = 0'), runs = perDay('runs')
  const days = Array.from({ length: 14 }, (_, i) => new Date(Date.parse(since) + i * 864e5).toISOString().slice(0, 10))
  return c.json({
    users: count('users'), admins: count('users where admin = 1'), projects: count('projects'),
    tasks: count('tasks where template = 0'), templates: count('tasks where template = 1'),
    runs: count('runs'), items: count('items'), storage: dirSize(UPLOADS),
    content: (db.prepare(`select coalesce(sum(${CONTENT}), 0) as n from users u`).get() as { n: number }).n,
    tasksByStatus: grouped('select status as k, count(*) as n from tasks where template = 0 group by status'),
    runsByStatus: grouped('select status as k, count(*) as n from runs group by status'),
    activity: days.map((day) => ({ day, tasks: tasks[day] ?? 0, runs: runs[day] ?? 0 })),
  })
})

const MAX_NAME = 100
const badName = (...names: unknown[]) => names.some((n) => n !== undefined && String(n).trim().length > MAX_NAME)
const badEmail = (email: unknown) => !/^\S+$/.test(String(email ?? '').trim())
const emailTaken = (email: unknown, except = '') => !!db.prepare('select 1 from users where email = ? and id != ?').get(String(email).trim(), except)

app.post('/api/users', auth, adminOnly, async (c) => {
  const { email, password, admin, first_name, last_name } =
    await json<{ email?: string; password?: string; admin?: boolean; first_name?: string; last_name?: string }>(c)
  if (badEmail(email)) return c.json({ error: 'Email required' }, 400)
  if (String(password ?? '').length < 8) return c.json({ error: 'Password must be at least 8 characters' }, 400)
  if (badName(first_name, last_name)) return c.json({ error: `Names are up to ${MAX_NAME} characters` }, 400)
  if (emailTaken(email)) return c.json({ error: 'User already exists' }, 409)
  return c.json(createUser(String(email), String(password), !!admin, String(first_name ?? ''), String(last_name ?? '')))
})

// Admins can change anyone; everyone can change their own password, name and email.
app.patch('/api/users/:id', auth, async (c) => {
  const id = c.req.param('id')!
  const self = id === me(c).id
  if (!self && !me(c).admin) return c.json({ error: 'Admins only' }, 403)
  if (!db.prepare('select 1 from users where id = ?').get(id)) return c.json({ error: 'Not found' }, 404)
  const { password, admin, email, first_name, last_name } =
    await json<{ password?: string; admin?: boolean; email?: string; first_name?: string; last_name?: string }>(c)
  if (password !== undefined && String(password).length < 8) return c.json({ error: 'Password must be at least 8 characters' }, 400)
  if (admin !== undefined && self) return c.json({ error: 'Can’t change your own role' }, 400)
  if (email != null && badEmail(email)) return c.json({ error: 'Email required' }, 400)
  if (badName(first_name, last_name)) return c.json({ error: `Names are up to ${MAX_NAME} characters` }, 400)
  if (email != null && emailTaken(email, id)) return c.json({ error: 'Email already in use' }, 409)
  db.prepare('update users set email = coalesce(?, email), first_name = coalesce(?, first_name), last_name = coalesce(?, last_name) where id = ?')
    .run(email == null ? null : String(email).trim().toLowerCase(), first_name == null ? null : String(first_name).trim(),
      last_name == null ? null : String(last_name).trim(), id)
  if (password !== undefined) {
    const hash = hashPassword(String(password))
    db.prepare('update users set password = ? where id = ?').run(hash, id)
    if (self) await startSession(c, id, hash)
  }
  if (admin !== undefined) db.prepare('update users set admin = ? where id = ?').run(admin ? 1 : 0, id)
  return c.json({ ok: true })
})

app.delete('/api/users/:id', auth, adminOnly, (c) => {
  const id = c.req.param('id')!
  if (id === me(c).id) return c.json({ error: 'Can’t delete yourself' }, 400)
  removeUploads((db.prepare('select id from tasks where user_id = ?').all(id) as { id: string }[]).map((t) => t.id))
  db.prepare('delete from users where id = ?').run(id)
  return c.json({ ok: true })
})

// ---------- projects ----------
app.get('/api/projects', auth, (c) => c.json(db.prepare(`
  select p.id, p.title, p.description, p.archived, p.updated_at, count(nullif(t.status, 'archived')) as tasks
  from projects p left join tasks t on t.project_id = p.id
  where p.user_id = ? group by p.id order by p.updated_at desc`).all(me(c).id)))

app.post('/api/projects', auth, async (c) => {
  const body = await c.req.json<{ title?: string; description?: string }>().catch(() => ({} as { title?: string; description?: string }))
  return c.json({ id: createProject(me(c).id, String(body.title ?? ''), String(body.description ?? '')) })
})

app.get('/api/projects/:id', auth, (c) => {
  const p = owned<any>(c, 'projects', c.req.param('id')!)
  const q = `%${c.req.query('q') ?? ''}%`
  const tasks = db.prepare(`select id, title, status, created_at, updated_at from tasks
    where project_id = ? and title like ? order by created_at desc`).all(p.id, q)
  return c.json({ project: p, tasks })
})

app.put('/api/projects/:id', auth, async (c) => {
  const p = owned<any>(c, 'projects', c.req.param('id')!)
  const { title, description, archived } = await json<{ title?: string; description?: string; archived?: boolean }>(c)
  db.prepare(`update projects set title = coalesce(?, title), description = coalesce(?, description), archived = coalesce(?, archived),
    updated_at = ? where id = ?`).run(title ?? null, description ?? null, archived == null ? null : Number(archived === true), now(), p.id)
  return c.json({ ok: true })
})

app.delete('/api/projects/:id', auth, (c) => {
  const p = owned<any>(c, 'projects', c.req.param('id')!)
  removeUploads((db.prepare('select id from tasks where project_id = ?').all(p.id) as { id: string }[]).map((t) => t.id))
  db.prepare('delete from projects where id = ?').run(p.id)
  return c.json({ ok: true })
})

// body.template: id of one of your templates to copy title, blocks and files from
app.post('/api/projects/:id/tasks', auth, async (c) => {
  const p = owned<any>(c, 'projects', c.req.param('id')!)
  const body = await c.req.json<{ template?: string; suffix?: string }>().catch(() => ({} as { template?: string; suffix?: string }))
  const id = randomUUID()
  let title = '', input = '[]'
  const tpl = body.template ? getTask(body.template) : null
  if (body.template) {
    if (!tpl?.template || tpl.user_id !== me(c).id) return c.json({ error: 'Template not found' }, 404)
    // suffix: client-local date, e.g. "Bug report · Sep 23"
    const suffix = String(body.suffix ?? now().slice(0, 10)).slice(0, 40)
    title = tpl.title && `${tpl.title} · ${suffix}`
    input = JSON.stringify(tpl.input).replaceAll(`/files/${tpl.id}/`, `/files/${id}/`)
  }
  db.prepare('insert into tasks (id, user_id, project_id, title, input, share_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, me(c).id, p.id, title, input, randomUUID().replaceAll('-', ''), now(), now())
  // files after the row: a dir without its task is swept on boot (db.ts)
  const src = tpl && path.join(UPLOADS, tpl.id)
  if (src && fs.existsSync(src)) fs.cpSync(src, path.join(UPLOADS, id), { recursive: true })
  db.prepare('update projects set updated_at = ? where id = ?').run(now(), p.id)
  return c.json({ id })
})

// ---------- templates ----------
app.get('/api/templates', auth, (c) => {
  const q = `%${c.req.query('q') ?? ''}%`
  return c.json(db.prepare(`select id, title, status, created_at, updated_at from tasks
    where template = 1 and user_id = ? and title like ? order by created_at desc`).all(me(c).id, q))
})

app.post('/api/templates', auth, (c) => {
  const id = randomUUID()
  db.prepare('insert into tasks (id, user_id, template, created_at, updated_at) values (?, ?, 1, ?, ?)').run(id, me(c).id, now(), now())
  return c.json({ id })
})

// ---------- search (⌘K): your projects, tasks, templates; recent first when q is empty ----------
// recent=<ids>: the tasks last visited in this browser, listed first in that order
app.get('/api/search', auth, (c) => {
  const q = `%${(c.req.query('q') ?? '').trim()}%`
  const uid = me(c).id
  const ids = (c.req.query('recent') ?? '').split(',').filter(Boolean).slice(0, 3)
  const one = db.prepare(`select t.id, t.title, p.title as sub, 'task' as type, t.status, 1 as recent
    from tasks t join projects p on p.id = t.project_id where t.id = ? and t.user_id = ? and t.template = 0 and t.title like ?`)
  const recent = ids.map((id) => one.get(id, uid, q)).filter(Boolean) as { id: string }[]
  const projects = db.prepare(`select id, title, description as sub, 'project' as type, case archived when 1 then 'archived' end as status from projects
    where user_id = ? and (title like ? or description like ?) order by updated_at desc limit 6`).all(uid, q, q)
  const tasks = db.prepare(`select t.id, t.title, p.title as sub, case t.template when 1 then 'template' else 'task' end as type,
    case t.template when 1 then null else t.status end as status
    from tasks t left join projects p on p.id = t.project_id
    where t.user_id = ? and t.title like ? order by t.updated_at desc limit 12`).all(uid, q) as { id: string }[]
  return c.json([...recent, ...projects, ...tasks.filter((t) => !recent.some((r) => r.id === t.id))])
})

// header quick access: every task an agent is working on right now
app.get('/api/active', auth, (c) => c.json(db.prepare(`select id, title from tasks
  where user_id = ? and template = 0 and status = 'in_progress' order by updated_at desc limit 20`).all(me(c).id)))

// ---------- task edits (owner) ----------
app.put('/api/tasks/:id', auth, async (c) => {
  const t = owned<any>(c, 'tasks', c.req.param('id')!)
  const body = await json<{ title?: string; input?: unknown[]; status?: string }>(c)
  if (body.status && !TASK_STATUSES.includes(body.status)) return c.json({ error: 'Bad status' }, 400)
  if (body.input !== undefined && !Array.isArray(body.input)) return c.json({ error: 'input must be an array' }, 400)
  db.prepare(`update tasks set title = coalesce(?, title), input = coalesce(?, input),
    status = coalesce(?, status), updated_at = ? where id = ?`).run(
    body.title ?? null, body.input ? JSON.stringify(body.input) : null, body.status ?? null, now(), t.id)
  return c.json({ ok: true })
})

app.delete('/api/tasks/:id', auth, (c) => {
  const t = owned<any>(c, 'tasks', c.req.param('id')!)
  db.prepare('delete from tasks where id = ?').run(t.id)
  removeUploads([t.id])
  return c.json({ ok: true })
})

// ---------- public: anyone with the task link (templates: owner only) ----------
const task = async (c: Context) => {
  const t = getTask(c.req.param('id')!)
  if (!t || (t.template && t.user_id !== (await currentUser(c))?.id)) throw new HttpError(404, 'Task not found')
  return t
}

app.get('/api/tasks/:id', async (c) => {
  const t = await task(c)
  const owner = !!t.user_id && t.user_id === (await currentUser(c))?.id
  const project = owner && t.project_id ? db.prepare('select id, title from projects where id = ?').get(t.project_id) : null
  const { user_id, project_id, ...pub } = t
  return c.json({ task: pub, runs: getRuns(t.id), owner, project })
})

// Read-only share. A task id grants writes, so none may reach a share viewer: this task's id becomes the share id
// (file URLs keep working), @mentions become plain text, and mentioned ids plus any task link in the output are blanked.
// ponytail: literal string replacement, so an id percent-encoded or split up inside HTML output slips through;
// and a share link can't be revoked (add a reset that writes a new share_id if links leak)
const shareTaskId = (sid: string) =>
  (db.prepare('select id from tasks where share_id = ? and template = 0').get(sid) as { id: string } | undefined)?.id
const TASK_LINK = /(\/t\/|\/api\/tasks\/|\/files\/)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
app.get('/api/share/:sid', (c) => {
  const id = shareTaskId(c.req.param('sid')!)
  const t = id && getTask(id)
  if (!t) throw new HttpError(404, 'Task not found')
  const { user_id, project_id, share_id, ...pub } = t
  const mentioned: string[] = []
  pub.input = JSON.parse(JSON.stringify(t.input), (_, v) => {
    if (v?.type !== 'mention') return v
    if (v.props?.id) mentioned.push(String(v.props.id))
    return { type: 'text', text: `@${v.props?.title ?? ''}`, styles: {} }
  })
  let body = JSON.stringify({ task: pub, runs: getRuns(t.id), owner: false, project: null })
    .replaceAll(`/t/${t.id}`, `/s/${share_id}`).replaceAll(t.id, share_id!).replace(TASK_LINK, '$1hidden')
  for (const m of mentioned) body = body.replaceAll(m, 'hidden')
  return c.json(JSON.parse(body))
})

app.get('/api/tasks/:id/md', async (c) => {
  const t = await task(c)
  c.header('content-type', 'text/markdown; charset=utf-8')
  return c.body(taskToMarkdown(t, getRuns(t.id), baseUrl(c)))
})

app.post('/api/tasks/:id/files', async (c) => {
  const t = await task(c)
  const { file } = await c.req.parseBody()
  if (!(file instanceof File)) return c.json({ error: 'Missing "file" field' }, 400)
  return c.json(await saveFile(t.id, file))
})

app.post('/api/tasks/:id/runs', async (c) => {
  const t = await task(c)
  const body = await c.req.json<{ summary?: string }>().catch(() => ({} as { summary?: string }))
  const { n } = db.prepare('select count(*) n from runs where task_id = ?').get(t.id) as { n: number }
  if (n >= MAX_RUNS) return c.json({ error: `Run limit reached (${MAX_RUNS} per task)` }, 409)
  const id = randomUUID()
  db.prepare('insert into runs (id, task_id, summary, created_at) values (?, ?, ?, ?)').run(id, t.id, String(body.summary ?? ''), now())
  setTaskStatus(t.id, 'in_progress')
  return c.json({ id })
})

// Follow-up tasks from an agent: a new draft in the same project and for the same owner, who edits it on the web.
// The count check sits inside the insert so parallel posts can't pass the cap.
app.post('/api/tasks/:id/tasks', async (c) => {
  const t = await task(c)
  if (!t.project_id) return c.json({ error: 'Templates have no project' }, 400)
  const { title, text } = await json<{ title?: unknown; text?: unknown }>(c)
  if (title != null && typeof title !== 'string' || text != null && typeof text !== 'string') return c.json({ error: 'title and text must be strings' }, 400)
  // short lines expand ~20x into block JSON: cap blocks, not just the body size
  const blocks = markdownToBlocks(text ?? '')
  if (blocks.length > MAX_TASK_BLOCKS) return c.json({ error: `Spec too long (${MAX_TASK_BLOCKS} blocks max)` }, 413)
  const id = randomUUID()
  const info = db.prepare(`insert into tasks (id, user_id, project_id, title, input, share_id, created_at, updated_at)
    select ?, ?, ?, ?, ?, ?, ?, ? where (select count(*) from tasks where project_id = ?) < ?`)
    .run(id, t.user_id, t.project_id, (title ?? '').trim().slice(0, 200), JSON.stringify(blocks),
      randomUUID().replaceAll('-', ''), now(), now(), t.project_id, MAX_PROJECT_TASKS)
  if (!info.changes) return c.json({ error: `Task limit reached (${MAX_PROJECT_TASKS} per project)` }, 409)
  db.prepare('update projects set updated_at = ? where id = ?').run(now(), t.project_id)
  return c.json({ id, url: `${baseUrl(c)}/t/${id}` })
})

const run = (c: Context, taskId: string) => {
  const r = db.prepare('select * from runs where id = ? and task_id = ?').get(c.req.param('runId')!, taskId) as any
  if (!r) throw new HttpError(404, 'Run not found')
  return r
}

app.patch('/api/tasks/:id/runs/:runId', async (c) => {
  const t = await task(c)
  const r = run(c, t.id)
  const body = await json<{ status?: string; summary?: string }>(c)
  if (body.status && !RUN_STATUSES.includes(body.status)) return c.json({ error: `status must be one of ${RUN_STATUSES}` }, 400)
  const finished = body.status && body.status !== 'in_progress' ? now() : null
  db.prepare('update runs set status = coalesce(?, status), summary = coalesce(?, summary), finished_at = coalesce(?, finished_at) where id = ?')
    .run(body.status ?? null, body.summary ?? null, finished, r.id)
  if (body.status) setTaskStatus(t.id, body.status)
  return c.json({ ok: true })
})

app.post('/api/tasks/:id/runs/:runId/items', async (c) => {
  const t = await task(c)
  const r = run(c, t.id)
  let kind: string
  let data: Record<string, unknown>
  const uploaded = (c.req.header('content-type') ?? '').startsWith('multipart/')
  if (uploaded) {
    const body = await c.req.parseBody()
    if (!(body.file instanceof File)) return c.json({ error: 'Missing "file" field' }, 400)
    data = await saveFile(t.id, body.file)
    kind = (['image', 'video'].find((k) => String(data.mime).startsWith(`${k}/`))) ?? 'file'
    if (typeof body.caption === 'string') data.caption = body.caption
  } else {
    ;({ kind, ...data } = await json<{ kind: string }>(c))
    if (!ITEM_KINDS.includes(kind)) return c.json({ error: `kind must be one of ${ITEM_KINDS}` }, 400)
    if (['link', 'file', 'image', 'video'].includes(kind) && !/^(https?:\/\/|\/files\/)/.test(String(data.url)))
      return c.json({ error: 'url must be http(s)' }, 400)
    if (kind === 'diagram') {
      const d = normalizeDiagram(data.diagram)
      if (!d) return c.json({ error: 'diagram.nodes required' }, 400)
      data.diagram = d
    }
  }
  // count + insert in one statement: parallel posts can't all pass the cap
  const info = db.prepare(`insert into items (run_id, kind, data, created_at) select ?, ?, ?, ?
    where (select count(*) from items join runs on runs.id = run_id where task_id = ?) < ?`)
    .run(r.id, kind, JSON.stringify(data), now(), t.id, MAX_ITEMS)
  if (!info.changes) {
    if (uploaded) fs.rmSync(path.dirname(path.join(UPLOADS, String(data.url).slice('/files/'.length))), { recursive: true, force: true })
    return c.json({ error: `Output limit reached (${MAX_ITEMS} items per task)` }, 409)
  }
  db.prepare('update tasks set updated_at = ? where id = ?').run(now(), t.id)
  return c.json({ ...data, id: Number(info.lastInsertRowid), kind })
})

// ---------- files: sandboxed so uploaded html/svg can never run on this origin ----------
app.use('/files/*', async (c, next) => {
  await next()
  c.header('content-security-policy', "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'")
  c.header('x-content-type-options', 'nosniff')
})
// /files/<share id>/… serves the task's own files to read-only share viewers
app.use('/files/*', serveStatic({
  root: path.relative(process.cwd(), UPLOADS),
  rewriteRequestPath: (p) => p.replace(/^\/files\/([^/]+)/, (_, id) => `/${(/^[0-9a-f]{32}$/.test(id) && shareTaskId(id)) || id}`),
}))
app.all('/files/*', (c) => c.text('File not found', 404))
app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404))

// ---------- skill ----------
// These two embed the server origin in a shell script and in agent instructions. Without PUBLIC_URL it comes from
// request headers, so only a plain origin is accepted (a poisoned Host must not end up in `curl … | sh`).
const skillOrigin = (c: Context) => {
  const origin = baseUrl(c)
  if (!/^https?:\/\/[\w.-]+(:\d+)?(\/[\w.-]+)*$/.test(origin)) throw new HttpError(400, 'Bad host')
  return origin
}
app.get('/skill/SKILL.md', (c) => {
  const origin = skillOrigin(c)
  c.header('content-type', 'text/markdown; charset=utf-8')
  // the installed copy knows its home server; task links, $SPECDROP_HOST and .env still win (see the skill)
  return c.body(fs.readFileSync(path.join(ROOT, 'skill/specdrop/SKILL.md'), 'utf8').replaceAll('{{DEFAULT_HOST}}', origin))
})
app.get('/install.sh', (c) => {
  const origin = skillOrigin(c)
  c.header('content-type', 'text/plain; charset=utf-8')
  return c.body(`#!/bin/sh
set -e
SKILL=$(curl -fsSL '${origin}/skill/SKILL.md')
# Claude Code reads only ~/.claude/skills; Codex and other Agent Skills tools read ~/.agents/skills; Cursor reads ~/.cursor/skills
put() {
  mkdir -p "$1/specdrop"
  printf '%s\n' "$SKILL" > "$1/specdrop/SKILL.md"
  echo "specdrop skill installed to $1/specdrop"
}
put "\${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}"
put "\${AGENTS_SKILLS_DIR:-$HOME/.agents/skills}"
if [ -d "$HOME/.cursor" ]; then put "$HOME/.cursor/skills"; fi
echo 'Default server: ${origin}'
echo 'Task links pick their own server; for bare task IDs on another server: export SPECDROP_HOST=https://your-host (or put that line in the project .env)'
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
// Hashed /assets/* never change; everything else (index.html, icons, manifest) revalidates so a deploy shows up at once.
const IMMUTABLE = 'public, max-age=31536000, immutable'
app.use('/*', serveStatic({
  root: DIST,
  onFound: (p, c) => { c.header('cache-control', p.includes('/assets/') ? IMMUTABLE : 'no-cache') },
}))
// A deploy runs the old and new container side by side behind one proxy for a few seconds, so a page from one can ask
// the other for its hashed CSS/JS (a 404 = an unstyled page). Each build copies its assets to the shared volume and
// either container serves both. ponytail: pruned after a week on boot; a page open that long needs a reload
const ASSETS = path.join(DATA_DIR, 'assets')
fs.mkdirSync(ASSETS, { recursive: true })
for (const f of fs.readdirSync(ASSETS)) {
  if (Date.now() - fs.statSync(path.join(ASSETS, f)).mtimeMs > 7 * 864e5) fs.rmSync(path.join(ASSETS, f), { recursive: true, force: true })
}
if (fs.existsSync(path.join(DIST, 'assets'))) fs.cpSync(path.join(DIST, 'assets'), ASSETS, { recursive: true })
app.use('/assets/*', serveStatic({ root: path.relative(process.cwd(), DATA_DIR), onFound: (_, c) => { c.header('cache-control', IMMUTABLE) } }))
// never cached: Cloudflare would otherwise keep this 404 (and tell browsers to) for hours, even once the file exists
app.all('/assets/*', (c) => { c.header('cache-control', 'no-store'); return c.text('Not found', 404) })
// SPA shell for every page; unknown pages and missing tasks keep a real 404 status (the app renders the 404 view)
app.get('*', (c) => {
  const p = c.req.path
  const m = p.match(/^\/(t|s|templates|p)\/([\w-]+)$/) ?? p.match(/^\/(p)\/([\w-]+)\/settings$/)
  const exists = (kind: string, id: string) => kind === 'p'
    ? !!db.prepare('select 1 from projects where id = ?').get(id)
    : kind === 's' ? !!shareTaskId(id) : getTask(id)?.template === (kind === 'templates' ? 1 : 0)
  const found = ['/', '/login', '/templates', '/admin', '/docs', '/archived'].includes(p) || (m && exists(m[1], m[2]))
  const html = fs.existsSync(path.join(DIST, 'index.html')) ? fs.readFileSync(path.join(DIST, 'index.html'), 'utf8') : '<!doctype html>'
  c.header('cache-control', 'no-cache')
  return c.html(html, found ? 200 : 404)
})
