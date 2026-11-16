import { createHash, randomBytes, randomUUID } from 'node:crypto'
import dns from 'node:dns'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import { Hono } from 'hono'
import type { Context, Next } from 'hono'
import { serveStatic } from '@hono/node-server/serve-static'
import { getConnInfo } from '@hono/node-server/conninfo'
import { getSignedCookie, setSignedCookie, deleteCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import { secureHeaders } from 'hono/secure-headers'
import { blocksToMarkdown, countBlocks, markdownToBlocks, normalizeDiagram, normalizeMindmap, taskToMarkdown } from './markdown.ts'
import type { Block, MindNode } from './markdown.ts'
import {
  DATA_DIR, STALE_SQL, UPLOADS, autoArchive, bootstrap, createProject, createUser, db, getRuns, getTask, hashPassword, now, removeUploads, seal, sessionSecret, staleCutoff, unseal, verifyPassword,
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
const MAX_LABELS = 200 // per project; a task has up to 20, each up to 40 characters
const ROOT = path.resolve(import.meta.dirname, '..')
const DIST = path.relative(process.cwd(), path.join(ROOT, 'dist'))

bootstrap(process.env.ADMIN_EMAIL ?? 'admin', PASSWORD)

// archived: out of the project's list unless asked for; nothing is deleted
const TASK_STATUSES = ['draft', 'ready', 'in_progress', 'done', 'failed', 'archived']
// waiting: the run posted a question nobody has answered yet (set by the server, not by PATCH)
const RUN_STATUSES = ['in_progress', 'done', 'failed']
const ITEM_KINDS = ['log', 'markdown', 'link', 'file', 'image', 'video', 'diagram', 'html', 'question', 'mindmap']
// Compared against when the email is unknown, so a miss costs the same scrypt as a hit.
const DUMMY_HASH = hashPassword(randomUUID())

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

const setTaskStatus = (id: string, status: string) =>
  db.prepare('update tasks set status = ?, updated_at = ? where id = ?').run(status, now(), id)
const touch = (id: string) => db.prepare('update tasks set updated_at = ? where id = ?').run(now(), id)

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

// dirId: a task's id, or a project's (its icon and files tab); MAX_TASK caps each dir
function store(dirId: string, name: string, data: Buffer) {
  const dir = path.join(UPLOADS, dirId)
  if (dirSize(dir) + data.length > MAX_TASK) throw new HttpError(413, `Storage quota exceeded (${MAX_TASK / MB}MB per task or project)`)
  const id = randomUUID()
  const safe = (name || 'file').replace(/[^\w.-]+/g, '_').slice(-100).replace(/^\.+/, '_')
  fs.mkdirSync(path.join(dir, id), { recursive: true })
  fs.writeFileSync(path.join(dir, id, safe), data)
  return `/files/${dirId}/${id}/${safe}`
}
async function saveFile(dirId: string, file: File) {
  const mime = mimeOf(file)
  // ponytail: the type is the caller's word, so a non-video named .mp4 gets the video limit; MAX_TASK still caps the task
  const max = mime.startsWith('video/') ? MAX_VIDEO : MAX_FILE
  if (file.size > max) throw new HttpError(413, `File larger than ${max / MB}MB`)
  return { url: store(dirId, file.name, Buffer.from(await file.arrayBuffer())), name: file.name || 'file', size: file.size, mime }
}
// an upload whose row was then refused (item or block cap)
const dropFile = (url: string) => fs.rmSync(path.dirname(path.join(UPLOADS, url.slice('/files/'.length))), { recursive: true, force: true })

const baseUrl = (c: Context) => {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '')
  const proto = c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.slice(0, -1)
  return `${proto}://${c.req.header('x-forwarded-host') ?? c.req.header('host')}`
}

// Session = signed cookie holding a `sessions` row id. Logout deletes the row; a password change deletes the user's
// other rows. Rows older than SESSION_MS (30 days) don't count and are pruned on login.
const SESSION_MS = 30 * 864e5
const sessionCutoff = () => new Date(Date.now() - SESSION_MS).toISOString()
const startSession = async (c: Context, userId: string) => {
  const id = randomBytes(24).toString('base64url')
  db.prepare('delete from sessions where created_at < ?').run(sessionCutoff())
  db.prepare('insert into sessions (id, user_id, created_at) values (?, ?, ?)').run(id, userId, now())
  await setSignedCookie(c, 'sid', id, SECRET, {
    httpOnly: true, sameSite: 'Lax', path: '/', maxAge: SESSION_MS / 1000, secure: baseUrl(c).startsWith('https'),
  })
  return id
}
const sessionId = async (c: Context) => String(await getSignedCookie(c, SECRET, 'sid') || '')
async function currentUser(c: Context): Promise<User | null> {
  const row = db.prepare(`select u.id, u.email, u.first_name, u.last_name, u.admin, u.created_at
    from sessions s join users u on u.id = s.user_id where s.id = ? and s.created_at >= ?`)
    .get(await sessionId(c), sessionCutoff()) as User | undefined
  return row ?? null
}
// Agent token: `authorization: Bearer <token>`, only on the routes that use `agentAuth` (list projects, add a task).
// A user has any number of them (one per computer, named). Only the sha256 is stored: 32 random bytes need no salt or slow hash.
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex')
const tokenUser = (c: Context) => {
  const token = c.req.header('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
  if (!token) return undefined
  const row = db.prepare(`update tokens set last_used_at = ? where hash = ? returning user_id`).get(now(), tokenHash(token)) as { user_id: string } | undefined
  return row && db.prepare('select id, email, first_name, last_name, admin, created_at from users where id = ?').get(row.user_id) as User | undefined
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
// Multipart uploads to the file routes may carry a file; every other API body is small JSON.
const UPLOAD_ROUTE = /^\/api\/(tasks\/[^/]+\/(files|attachments|runs\/[^/]+\/items)|projects\/[^/]+\/(files|icon))$/
const tooLarge = (c: Context) => c.json({ error: 'Request body too large' }, 413)
const fileBody = bodyLimit({ maxSize: Math.max(MAX_FILE, MAX_VIDEO) + 64 * 1024, onError: tooLarge })
const jsonBody = bodyLimit({ maxSize: MAX_BODY, onError: tooLarge })
app.use('/api/*', (c, next) =>
  (UPLOAD_ROUTE.test(c.req.path) && c.req.header('content-type')?.startsWith('multipart/') ? fileBody : jsonBody)(c, next))

// ---------- auth ----------
// Login throttle, failures counted per 10-minute window: the same IP + email waits a second after each one, so one
// attacker can't slow everyone's login; an email takes at most 20 from all IPs together (IP rotation, forged
// X-Forwarded-For) and an IP at most 100 across all emails (password spraying).
// ponytail: in-memory, per process; proxy headers are trusted when present (a client talking to the app directly can
// forge them to dodge the per-IP cap; the per-email cap still holds)
const WINDOW = 600e3, EMAIL_FAILS = 20, IP_FAILS = 100
const fails = new Map<string, { n: number; since: number; last: number }>()
const socketIp = (c: Context) => { try { return getConnInfo(c).remote.address } catch { return undefined } }
const clientIp = (c: Context) =>
  (c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0].trim() || socketIp(c) || 'direct').slice(0, 64)
app.post('/api/login', async (c) => {
  const { email, password } = await json<{ email?: string; password?: string }>(c)
  const key = String(email ?? '').trim().toLowerCase(), ip = clientIp(c), t = Date.now()
  // capped: the map lives for 10 minutes and must not hold megabyte-long "emails"
  const keys = [`${ip}|${key.slice(0, 254)}`, `email:${key.slice(0, 254)}`, `ip:${ip}`]
  const [pair, byEmail, byIp] = keys.map((k) => { const f = fails.get(k); return f && t - f.since < WINDOW ? f : undefined })
  // checked after the await, so the check and the (sync) password verify can't interleave across parallel requests
  if ((pair && t - pair.last < 1000) || (byEmail?.n ?? 0) >= EMAIL_FAILS || (byIp?.n ?? 0) >= IP_FAILS)
    return c.json({ error: 'Too many attempts, try again later' }, 429)
  const row = db.prepare('select id, password from users where email = ?').get(key) as { id: string; password: string } | undefined
  const ok = verifyPassword(String(password ?? ''), row?.password ?? DUMMY_HASH) && row
  if (!ok) {
    if (fails.size > 10_000) for (const [k, f] of fails) if (t - f.since >= WINDOW) fails.delete(k)
    ;[pair, byEmail, byIp].forEach((f, i) => fails.set(keys[i], f ? { ...f, n: f.n + 1, last: t } : { n: 1, since: t, last: t }))
    return c.json({ error: 'Wrong email or password' }, 401)
  }
  // the per-email count stays: a real login must not hand an attacker a fresh 20 guesses
  fails.delete(keys[0])
  await startSession(c, row.id)
  return c.json({ ok: true })
})
app.post('/api/logout', async (c) => {
  db.prepare('delete from sessions where id = ?').run(await sessionId(c))
  deleteCookie(c, 'sid', { path: '/' })
  return c.json({ ok: true })
})
app.get('/api/me', async (c) => c.json({ user: await currentUser(c) }))

// Health check for the container / uptime monitor: DB answers and /data has room.
// unset, blank (Coolify keeps empty rows) or a typo: the default, not 0 or NaN
const MIN_FREE = (process.env.MIN_FREE_MB?.trim() && Number(process.env.MIN_FREE_MB) >= 0 ? Number(process.env.MIN_FREE_MB) : 100) * MB
app.get('/healthz', (c) => {
  db.prepare('select 1').get()
  const { bavail, bsize } = fs.statfsSync(DATA_DIR)
  const free = bavail * bsize
  c.header('cache-control', 'no-store')
  return c.json({ ok: free >= MIN_FREE, free }, free >= MIN_FREE ? 200 : 503)
})
const authWith = (bearer: boolean) => async (c: Context, next: Next) => {
  const user = await currentUser(c) ?? (bearer ? tokenUser(c) : undefined)
  if (!user) return c.json({ error: 'Unauthorized' }, 401)
  c.set('user' as never, user as never)
  await next()
}
const auth = authWith(false)
const agentAuth = authWith(true)
// ends the agent tokens too: this is the "my account leaked" button
app.post('/api/logout-all', auth, (c) => {
  db.prepare('delete from sessions where user_id = ?').run(me(c).id)
  db.prepare('delete from tokens where user_id = ?').run(me(c).id)
  deleteCookie(c, 'sid', { path: '/' })
  return c.json({ ok: true })
})
// your agent tokens, oldest first; the token itself is shown once, when it is made
app.get('/api/tokens', auth, (c) => c.json(db.prepare(`select id, name, created_at, last_used_at from tokens
  where user_id = ? order by created_at, rowid`).all(me(c).id)))
// name: which computer or agent it is for; blank: "computer N", the first N after the token count that no token has
const defaultTokenName = (userId: string) => {
  const rows = db.prepare('select name from tokens where user_id = ?').all(userId) as { name: string }[]
  const names = new Set(rows.map((t) => t.name))
  let n = rows.length + 1
  while (names.has(`computer ${n}`)) n++
  return `computer ${n}`
}
app.post('/api/tokens', auth, async (c) => {
  const { name } = await c.req.json<{ name?: unknown }>().then((b) => (b && typeof b === 'object' ? b : {}), () => ({} as { name?: unknown }))
  if (name != null && typeof name !== 'string') return c.json({ error: 'name must be a string' }, 400)
  if (badName(name)) return c.json({ error: `Names are up to ${MAX_NAME} characters` }, 400)
  const row = { id: randomUUID(), name: name?.trim() || defaultTokenName(me(c).id), created_at: now(), last_used_at: null }
  const token = `sd_${randomBytes(32).toString('base64url')}`
  db.prepare('insert into tokens (id, user_id, name, hash, created_at) values (?, ?, ?, ?, ?)').run(row.id, me(c).id, row.name, tokenHash(token), row.created_at)
  return c.json({ ...row, token })
})
app.delete('/api/tokens/:id', auth, (c) => {
  const info = db.prepare('delete from tokens where id = ? and user_id = ?').run(c.req.param('id')!, me(c).id)
  return info.changes ? c.json({ ok: true }) : c.json({ error: 'Not found' }, 404)
})
// Your OpenRouter API key: stored sealed (AES-256-GCM, db.ts) and not used yet. Only its last 4 characters come back.
// ponytail: an unreadable one (the encryption key changed) reads as not set; saving a new one replaces it
const keyHint = (sealed: string | null) => { try { return sealed ? `…${unseal(sealed).slice(-4)}` : null } catch { return null } }
app.get('/api/openrouter', auth, (c) =>
  c.json({ key: keyHint((db.prepare('select openrouter_key from users where id = ?').get(me(c).id) as { openrouter_key: string | null }).openrouter_key) }))
// key: '' removes it
app.put('/api/openrouter', auth, async (c) => {
  const { key } = await json<{ key?: unknown }>(c)
  const k = typeof key === 'string' ? key.trim() : null
  // at least 20 characters: the last 4 that come back must not be the whole key (OpenRouter's are about 70)
  if (k == null || (k && k.length < 20) || k.length > 300 || /\s/.test(k)) return c.json({ error: 'key: an API key (20 to 300 characters, no spaces), or ‘’ to remove it' }, 400)
  db.prepare('update users set openrouter_key = ? where id = ?').run(k ? seal(k) : null, me(c).id)
  return c.json({ key: k ? `…${k.slice(-4)}` : null })
})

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
  for (const t of db.prepare('select id, user_id from tasks union all select id, user_id from projects').all() as { id: string; user_id: string }[]) files[t.user_id] = (files[t.user_id] ?? 0) + (sizes[t.id] ?? 0)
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
    tasks: count('tasks where template = 0'), templates: count('tasks where template = 1 and note = 0'), notes: count('tasks where note = 1'),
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
    db.prepare('update users set password = ? where id = ?').run(hashPassword(String(password)), id)
    db.prepare('delete from tokens where user_id = ?').run(id)
    // every other session and the agent tokens of this user end; changing your own keeps you signed in here
    db.prepare('delete from sessions where user_id = ? and id != ?').run(id, self ? await sessionId(c) : '')
  }
  if (admin !== undefined) db.prepare('update users set admin = ? where id = ?').run(admin ? 1 : 0, id)
  return c.json({ ok: true })
})

app.delete('/api/users/:id', auth, adminOnly, (c) => {
  const id = c.req.param('id')!
  if (id === me(c).id) return c.json({ error: 'Can’t delete yourself' }, 400)
  removeUploads((db.prepare('select id from tasks where user_id = ? union all select id from projects where user_id = ?').all(id, id) as { id: string }[]).map((t) => t.id))
  db.prepare('delete from users where id = ?').run(id)
  return c.json({ ok: true })
})

// ---------- projects ----------
// in_progress: tasks and brainstorms an agent is on; waiting: those of them whose agent asks you something
app.get('/api/projects', agentAuth, (c) => c.json(db.prepare(`
  select p.id, p.title, p.description, p.archived, p.icon, p.updated_at, count(case when t.status != 'archived' and t.brainstorm = 0 then 1 end) as tasks,
    count(case when t.status = 'in_progress' then 1 end) as in_progress,
    count(case when t.status = 'in_progress' and exists(select 1 from runs r where r.task_id = t.id and r.status = 'waiting') then 1 end) as waiting
  from projects p left join tasks t on t.project_id = p.id
  where p.user_id = ? group by p.id order by p.updated_at desc`).all(me(c).id)))

app.post('/api/projects', auth, async (c) => {
  const body = await c.req.json<{ title?: string; description?: string }>().catch(() => ({} as { title?: string; description?: string }))
  return c.json({ id: createProject(me(c).id, String(body.title ?? ''), String(body.description ?? '')) })
})

// a task's label names as a JSON array, A→Z, for a tasks row aliased `t`
const LABEL_NAMES = `(select json_group_array(name) from (select l.name from task_labels tl join labels l on l.id = tl.label_id
  where tl.task_id = t.id order by l.name))`
const taskLabels = (id: string) => JSON.parse((db.prepare(`select ${LABEL_NAMES} as n from tasks t where t.id = ?`).get(id) as { n: string }).n) as string[]
const projectLabels = (projectId: string) => (db.prepare('select name from labels where project_id = ? order by name').all(projectId) as { name: string }[]).map((l) => l.name)
// the owner sets a task's labels by name: names the project doesn't have yet become labels. Returns them as stored (their first spelling)
function setLabels(t: { id: string; project_id: string | null }, names: unknown) {
  if (!t.project_id) throw new HttpError(400, 'Templates have no labels')
  if (!Array.isArray(names) || names.length > 20 || names.some((n) => typeof n !== 'string' || !n.trim() || n.trim().length > 40))
    throw new HttpError(400, 'labels: up to 20 names of 1 to 40 characters')
  const byKey = new Map<string, string>() // the first spelling of each name wins
  for (const n of names as string[]) { const name = n.trim().replace(/\s+/g, ' '); if (!byKey.has(name.toLowerCase())) byKey.set(name.toLowerCase(), name) }
  const wanted = [...byKey.values()]
  const find = db.prepare('select id, name from labels where project_id = ? and name = ?')
  const known = (n: string) => find.get(t.project_id, n) as { id: number; name: string } | undefined
  // checked before anything is written: a refused list makes no labels (sync code, so nothing runs in between)
  const fresh = wanted.filter((n) => !known(n))
  const { n } = db.prepare('select count(*) as n from labels where project_id = ?').get(t.project_id) as { n: number }
  if (fresh.length && n + fresh.length > MAX_LABELS) throw new HttpError(409, `Label limit reached (${MAX_LABELS} per project)`)
  const add = db.prepare('insert or ignore into labels (project_id, name, created_at) values (?, ?, ?)')
  for (const name of fresh) add.run(t.project_id, name, now())
  const rows = wanted.map((name) => known(name)!)
  db.prepare('delete from task_labels where task_id = ?').run(t.id)
  const link = db.prepare('insert or ignore into task_labels (task_id, label_id) values (?, ?)')
  for (const r of rows) link.run(t.id, r.id)
  return rows.map((r) => r.name)
}

// [checked, all] checklist items in a spec, nested ones too; null when it has none
function checklist(input: string) {
  let done = 0, all = 0
  const walk = (bs: unknown): void => {
    if (Array.isArray(bs)) for (const b of bs) {
      if (b?.type === 'checkListItem') { all++; if (b.props?.checked) done++ }
      walk(b?.children)
    }
  }
  try { walk(JSON.parse(input)) } catch {}
  return all ? [done, all] : null
}

// each row also carries its last run (summary, cost, times) and the spec's checklist progress
// ponytail: parses every spec on each load (≤ MAX_PROJECT_TASKS); store the counts on save if this gets slow
app.get('/api/projects/:id', auth, (c) => {
  const p = owned<any>(c, 'projects', c.req.param('id')!)
  const q = `%${c.req.query('q') ?? ''}%`
  const tasks = (db.prepare(`select t.id, t.title, t.status, t.brainstorm, t.created_at, t.updated_at, t.input,
      r.summary, r.cost, r.created_at as run_at, r.finished_at, ${LABEL_NAMES} as labels
    from tasks t left join runs r on r.id = (select id from runs where task_id = t.id order by created_at desc limit 1)
    where t.project_id = ? and t.title like ? order by t.created_at desc, t.rowid desc`).all(p.id, q) as { input: string; labels: string }[])
    .map(({ input, labels, ...t }) => ({ ...t, labels: JSON.parse(labels), checks: checklist(input) }))
  const labels = db.prepare(`select l.id, l.name, count(tl.task_id) as tasks from labels l left join task_labels tl on tl.label_id = l.id
    where l.project_id = ? group by l.id order by l.name`).all(p.id)
  const notes = db.prepare(`select id, title, created_at, updated_at from tasks where note_project_id = ? and title like ? order by updated_at desc`).all(p.id, q)
  const files = db.prepare(`select id, name, url, size, mime, created_at, updated_at from project_files where project_id = ? and name like ? order by created_at desc, rowid desc`).all(p.id, q)
  return c.json({ project: p, tasks, labels, notes, files })
})

// a label comes off every task that has it; the tasks stay
app.delete('/api/projects/:id/labels/:labelId', auth, (c) => {
  const p = owned<any>(c, 'projects', c.req.param('id')!)
  const info = db.prepare('delete from labels where id = ? and project_id = ?').run(Number(c.req.param('labelId')), p.id)
  return info.changes ? c.json({ ok: true }) : c.json({ error: 'Not found' }, 404)
})

// website, github, link: '' clears; anything else must be an http(s) URL (rendered as a link on the project page)
const LINKS = ['website', 'github', 'link'] as const
// auto_archive: days after which done tasks are archived, one of these (0: never)
const AUTO_ARCHIVE_DAYS = [0, 1, 2, 3, 5, 7, 10, 14, 30]
app.put('/api/projects/:id', auth, async (c) => {
  const p = owned<any>(c, 'projects', c.req.param('id')!)
  const body = await json<{ title?: string; description?: string; archived?: boolean; agent_context?: string; auto_archive?: unknown; public?: unknown } & Partial<Record<(typeof LINKS)[number], unknown>>>(c)
  const { title, description, archived, agent_context, auto_archive } = body
  const links = LINKS.map((k) => (body[k] == null ? null : String(body[k]).trim()))
  if (links.some((l) => l && (l.length > 500 || !/^https?:\/\/\S+$/i.test(l)))) return c.json({ error: 'Links must be http(s) URLs' }, 400)
  if (auto_archive != null && !AUTO_ARCHIVE_DAYS.includes(auto_archive as number)) return c.json({ error: `auto_archive: one of ${AUTO_ARCHIVE_DAYS.join(', ')} days` }, 400)
  if (body.public != null && typeof body.public !== 'boolean') return c.json({ error: 'public must be true or false' }, 400)
  // public: the project's page of notes and brainstorms; off and on again makes a new link (the old one stops working)
  if (body.public != null) db.prepare(`update projects set share_id = ${body.public ? 'coalesce(share_id, lower(hex(randomblob(16))))' : 'null'} where id = ?`).run(p.id)
  db.prepare(`update projects set title = coalesce(?, title), description = coalesce(?, description), archived = coalesce(?, archived),
    agent_context = coalesce(?, agent_context), website = coalesce(?, website), github = coalesce(?, github), link = coalesce(?, link),
    auto_archive = coalesce(?, auto_archive), updated_at = ? where id = ?`).run(title ?? null, description ?? null,
    archived == null ? null : Number(archived === true), agent_context == null ? null : String(agent_context), ...links,
    (auto_archive as number) ?? null, now(), p.id)
  if (auto_archive) autoArchive()
  return c.json({ ok: true, ...(body.public != null && db.prepare('select share_id from projects where id = ?').get(p.id)) })
})

// Project dashboard: done this week, run times, failure share, and the same per agent/model the runs reported.
app.get('/api/projects/:id/stats', auth, (c) => {
  const p = owned<any>(c, 'projects', c.req.param('id')!)
  const week = new Date(Date.now() - 7 * 864e5).toISOString()
  const finished = `from runs r join tasks t on t.id = r.task_id where t.project_id = ? and r.status in ('done', 'failed')`
  const cols = `count(*) as runs, sum(r.status = 'failed') as failed,
    avg((julianday(r.finished_at) - julianday(r.created_at)) * 86400) as avg_seconds, avg(coalesce(r.tokens, r.input_tokens + r.output_tokens)) as avg_tokens, sum(r.cost) as cost`
  return c.json({
    done_week: (db.prepare(`select count(distinct t.id) as n ${finished} and r.status = 'done' and r.finished_at >= ?`).get(p.id, week) as { n: number }).n,
    ...db.prepare(`select ${cols} ${finished}`).get(p.id) as object,
    agents: db.prepare(`select coalesce(r.agent, '') as agent, coalesce(r.model, '') as model, ${cols} ${finished}
      group by 1, 2 order by runs desc limit 20`).all(p.id),
  })
})

// the project page's "archive done": every done task (brainstorm: true, every done brainstorm) leaves the list; nothing is deleted
app.post('/api/projects/:id/archive-done', auth, async (c) => {
  const p = owned<any>(c, 'projects', c.req.param('id')!)
  const body = await c.req.json<{ brainstorm?: unknown }>().catch(() => null)
  const info = db.prepare(`update tasks set status = 'archived', updated_at = ? where project_id = ? and status = 'done' and brainstorm = ?`)
    .run(now(), p.id, Number(body?.brainstorm === true))
  return c.json({ archived: info.changes })
})

app.delete('/api/projects/:id', auth, (c) => {
  const p = owned<any>(c, 'projects', c.req.param('id')!)
  removeUploads([p.id, ...(db.prepare('select id from tasks where project_id = ? or note_project_id = ?').all(p.id, p.id) as { id: string }[]).map((t) => t.id)])
  db.prepare('delete from projects where id = ?').run(p.id)
  return c.json({ ok: true })
})

// ---------- a project's icon and files tab: uploads in DATA_DIR/uploads/<project id>/, capped like a task's ----------
const ICON_EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg',
  'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
}
const MAX_ICON = 512 * 1024

// The server fetches the website's icon for its owner, so only public addresses: each connection's address is checked
// (lookup), after DNS answered, so a name can't resolve to a public address for a check and a private one for the connect.
const PRIVATE = new net.BlockList()
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) PRIVATE.addSubnet(a, n, 'ipv4')
// IPv4-mapped IPv6 (::ffff:10.0.0.1) is checked against the IPv4 ranges by BlockList itself
for (const [a, n] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) PRIVATE.addSubnet(a, n, 'ipv6')
const isPrivate = (ip: string) => PRIVATE.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4')
const PRIVATE_ERROR = 'That website is on a private or local address'
const publicLookup = ((host: string, opts: dns.LookupOptions, cb: (...a: unknown[]) => void) => dns.lookup(host, opts, (err, addr, family) => {
  const all = Array.isArray(addr) ? addr : [{ address: addr, family }]
  if (!err && all.some((a) => isPrivate(a.address))) return cb(new HttpError(400, PRIVATE_ERROR))
  cb(err, addr, family)
})) as unknown as net.LookupFunction
// GET a public http(s) URL, following up to 3 redirects; max: bytes, more fails the request (cut: keeps the first max bytes
// instead, enough for a page's <head>). 10 s in all (a slow drip too)
function fetchPublic(url: string, max: number, cut = false, hops = 3): Promise<{ type: string; body: Buffer; url: URL }> {
  return new Promise((resolve, reject) => {
    const u = URL.parse(url)
    if (!u || !/^https?:$/.test(u.protocol)) return reject(new HttpError(400, 'Not an http(s) URL'))
    const ip = u.hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(ip) && isPrivate(ip)) return reject(new HttpError(400, PRIVATE_ERROR))
    // the first error wins: a destroy for size or time also aborts the response, which reports that as its own error
    let failed: HttpError | undefined
    const fail = (e: Error & { code?: string }) => {
      failed ??= e instanceof HttpError ? e : new HttpError(502, `Couldn’t load ${u.host}: ${e.code ?? e.message}`)
      reject(failed)
    }
    const stop = (e: HttpError) => { fail(e); req.destroy() }
    const req = (u.protocol === 'https:' ? https : http).get(u, { lookup: publicLookup, headers: { 'user-agent': 'specdrop (project icon)', accept: '*/*' } }, (res) => {
      const code = res.statusCode ?? 0
      res.on('error', fail)
      // parsed, not constructed: a throw in this callback would escape the promise and take the process down
      const next = code >= 300 && code < 400 && res.headers.location ? URL.parse(res.headers.location, u) : null
      if (next && hops) {
        res.resume()
        clearTimeout(deadline)
        return fetchPublic(next.href, max, cut, hops - 1).then(resolve, reject)
      }
      if (code !== 200) { res.resume(); return stop(new HttpError(502, `${u.host} answered ${code}`)) }
      const chunks: Buffer[] = []
      let n = 0
      const done = () => {
        clearTimeout(deadline)
        resolve({ type: String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase(), body: Buffer.concat(chunks).subarray(0, max), url: u })
      }
      res.on('data', (b: Buffer) => {
        n += b.length
        chunks.push(b)
        if (n > max) { if (cut) { done(); req.destroy() } else stop(new HttpError(413, 'The icon is too large')) }
      })
      res.on('end', done)
    })
    const deadline = setTimeout(() => stop(new HttpError(504, `${u.host} took too long`)), 10_000)
    req.on('error', fail)
    req.on('close', () => clearTimeout(deadline))
  })
}
// a page's <link rel="icon"> (also "shortcut icon", apple-touch-icon; not Safari's one-color mask-icon), as an absolute http(s) URL
export function iconHref(html: string, base: URL) {
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
    const href = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
    const h = href && (href[1] ?? href[2] ?? href[3]).trim().replaceAll('&amp;', '&')
    const u = h && /(^|\s)(icon|apple-touch-icon)(\s|$)/i.test((rel?.[1] ?? rel?.[2] ?? rel?.[3] ?? '')) ? URL.parse(h, base) : null
    if (u && /^https?:$/.test(u.protocol)) return u.href
  }
  return null
}
// ponytail: the first icon the page lists, whatever its size; /favicon.ico when it lists none or doesn't load
async function websiteIcon(site: string) {
  let href = new URL('/favicon.ico', site).href
  const page = await fetchPublic(site, MB, true).catch((e) => { if (e.message === PRIVATE_ERROR) throw e })
  if (page?.type.includes('html')) href = iconHref(page.body.toString('utf8'), page.url) ?? href
  const icon = await fetchPublic(href, MAX_ICON).catch((e: HttpError) => { throw e.status === 400 ? e : new HttpError(502, `No icon found on the website (${e.message})`) })
  const ext = ICON_EXT[icon.type] ?? (/\.ico$/i.test(icon.url.pathname) && icon.body.length ? 'ico' : undefined)
  if (!ext || !icon.body.length) throw new HttpError(502, 'No icon found on the website')
  return { ext, body: icon.body }
}

// multipart {file}: an image you upload; JSON {from: 'website'}: the one the project's website shows (its favicon)
app.post('/api/projects/:id/icon', auth, async (c) => {
  const p = owned<{ id: string; user_id: string; website: string }>(c, 'projects', c.req.param('id')!)
  let icon: { ext: string; body: Buffer }
  if ((c.req.header('content-type') ?? '').startsWith('multipart/')) {
    const { file } = await c.req.parseBody()
    if (!(file instanceof File)) return c.json({ error: 'Missing "file" field' }, 400)
    const ext = ICON_EXT[mimeOf(file)]
    if (!ext) return c.json({ error: 'The icon must be a PNG, JPEG, GIF, WebP, AVIF, SVG or ICO image' }, 400)
    if (file.size > MAX_ICON) return c.json({ error: `The icon must be under ${MAX_ICON / 1024}KB` }, 413)
    icon = { ext, body: Buffer.from(await file.arrayBuffer()) }
  } else {
    const { from } = await json<{ from?: unknown }>(c)
    if (from !== 'website') return c.json({ error: 'from: "website", or upload a file' }, 400)
    if (!p.website) return c.json({ error: 'Add the project’s website first' }, 400)
    icon = await websiteIcon(p.website)
  }
  // read after the awaits: a request that finished meanwhile set the icon this one replaces (sync from here on)
  const { icon: old } = db.prepare('select icon from projects where id = ?').get(p.id) as { icon: string }
  const url = store(p.id, `icon.${icon.ext}`, icon.body)
  db.prepare('update projects set icon = ? where id = ?').run(url, p.id)
  if (old) dropFile(old)
  return c.json({ icon: url })
})
app.delete('/api/projects/:id/icon', auth, (c) => {
  const p = owned<{ id: string; user_id: string; icon: string }>(c, 'projects', c.req.param('id')!)
  db.prepare(`update projects set icon = '' where id = ?`).run(p.id)
  if (p.icon) dropFile(p.icon)
  return c.json({ ok: true })
})

// the project's files tab: upload, rename, delete (the list comes with GET /api/projects/:id)
const projectFile = (c: Context) => {
  const p = owned<{ id: string; user_id: string }>(c, 'projects', c.req.param('id')!)
  const f = db.prepare('select * from project_files where id = ? and project_id = ?').get(c.req.param('fileId')!, p.id) as { id: string; url: string } | undefined
  if (!f) throw new HttpError(404, 'File not found')
  return f
}
app.post('/api/projects/:id/files', auth, async (c) => {
  const p = owned<{ id: string; user_id: string }>(c, 'projects', c.req.param('id')!)
  const { file } = await c.req.parseBody()
  if (!(file instanceof File)) return c.json({ error: 'Missing "file" field' }, 400)
  const f = await saveFile(p.id, file)
  const row = { id: randomUUID(), name: f.name.slice(0, 200), url: f.url, size: f.size, mime: f.mime, created_at: now(), updated_at: now() }
  db.prepare('insert into project_files (id, project_id, name, url, size, mime, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(row.id, p.id, row.name, row.url, row.size, row.mime, row.created_at, row.updated_at)
  return c.json(row)
})
// name: what it is listed and downloaded as; the stored file keeps its URL
app.put('/api/projects/:id/files/:fileId', auth, async (c) => {
  const f = projectFile(c)
  const { name } = await json<{ name?: unknown }>(c)
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 200) return c.json({ error: 'name: 1 to 200 characters' }, 400)
  db.prepare('update project_files set name = ?, updated_at = ? where id = ?').run(name.trim(), now(), f.id)
  return c.json({ ok: true, name: name.trim() })
})
app.delete('/api/projects/:id/files/:fileId', auth, (c) => {
  const f = projectFile(c)
  db.prepare('delete from project_files where id = ?').run(f.id)
  dropFile(f.url)
  return c.json({ ok: true })
})

// A project's public page (/pub/:sid): its notes and brainstorms, read-only, each through its own share link. None until
// the owner turns it on in settings. No ids that write, no project id: share ids and titles only.
app.get('/api/pub/:sid', (c) => {
  const p = db.prepare('select id, title, description from projects where share_id = ?').get(c.req.param('sid')!) as { id: string; title: string; description: string } | undefined
  if (!p) throw new HttpError(404, 'Not found')
  return c.json({
    project: { title: p.title, description: p.description },
    notes: db.prepare(`select share_id as id, title, updated_at from tasks where note_project_id = ? and share_id is not null order by updated_at desc`).all(p.id),
    brainstorms: db.prepare(`select share_id as id, title, status, updated_at from tasks where project_id = ? and brainstorm = 1 and status != 'archived'
      order by created_at desc, rowid desc`).all(p.id),
  })
})

// New task row; the count check sits inside the insert so parallel posts can't pass the cap.
type Extra = { brainstorm?: boolean; makes_tasks?: boolean; parent?: string }
function insertTask(id: string, userId: string, projectId: string, title: string, input: string, x: Extra = {}) {
  const info = db.prepare(`insert into tasks (id, user_id, project_id, title, input, brainstorm, makes_tasks, parent_id, share_id, created_at, updated_at)
    select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? where (select count(*) from tasks where project_id = ?) < ?`)
    .run(id, userId, projectId, title, input, Number(!!x.brainstorm), Number(!!x.makes_tasks), x.parent ?? null, randomUUID().replaceAll('-', ''),
      now(), now(), projectId, MAX_PROJECT_TASKS)
  if (!info.changes) throw new HttpError(409, `Task limit reached (${MAX_PROJECT_TASKS} per project)`)
  db.prepare('update projects set updated_at = ? where id = ?').run(now(), projectId)
}
const txt = (text: string) => [{ type: 'text', text, styles: {} }]
const blk = (type: string, content?: unknown[], props: Record<string, unknown> = {}, children: Block[] = []) =>
  ({ type, props, ...(content && { content }), children }) as Block
// An agent's spec: {title, text} with text as Markdown; lead: blocks the server puts in front
function agentSpec(title: unknown, text: unknown, lead: Block[] = []) {
  if (title != null && typeof title !== 'string' || text != null && typeof text !== 'string') throw new HttpError(400, 'title and text must be strings')
  // short lines expand ~20x into block JSON: cap blocks, not just the body size
  const blocks = markdownToBlocks(text ?? '')
  if (countBlocks(blocks) > MAX_TASK_BLOCKS) throw new HttpError(413, `Spec too long (${MAX_TASK_BLOCKS} blocks max)`)
  return { title: (title ?? '').trim().slice(0, 200), input: JSON.stringify([...lead, ...blocks]) }
}

// body.template: id of one of your templates to copy title, blocks and files from; otherwise {title, text} (agents).
// brainstorm: true makes a brainstorm (never from a template)
app.post('/api/projects/:id/tasks', agentAuth, async (c) => {
  const p = owned<any>(c, 'projects', c.req.param('id')!)
  type Body = { template?: string; suffix?: string; title?: unknown; text?: unknown; brainstorm?: unknown }
  const body: Body = (await c.req.json<Body>().catch(() => null)) || {}
  const id = randomUUID()
  let { title, input } = body.template ? { title: '', input: '[]' } : agentSpec(body.title, body.text)
  const tpl = typeof body.template === 'string' ? getTask(body.template) : null
  if (body.template) {
    if (!tpl?.template || tpl.note || tpl.user_id !== me(c).id) return c.json({ error: 'Template not found' }, 404)
    // suffix: client-local date, e.g. "Bug report · Sep 23"
    const suffix = String(body.suffix ?? now().slice(0, 10)).slice(0, 40)
    title = tpl.title && `${tpl.title} · ${suffix}`
    input = JSON.stringify(tpl.input).replaceAll(`/files/${tpl.id}/`, `/files/${id}/`)
  }
  insertTask(id, me(c).id, p.id, title, input, { brainstorm: !body.template && body.brainstorm === true, makes_tasks: !!tpl?.makes_tasks })
  // files after the row: a dir without its task is swept on boot (db.ts)
  const src = tpl && path.join(UPLOADS, tpl.id)
  if (src && fs.existsSync(src)) fs.cpSync(src, path.join(UPLOADS, id), { recursive: true })
  return c.json({ id, url: `${baseUrl(c)}/t/${id}` })
})

// ---------- templates, and notes (rows like templates with note = 1: owner-only, edited on their own page) ----------
// /notes lists your own notes; a project's notes (note_project_id) come with the project (its notes tab)
for (const [route, note] of [['templates', 0], ['notes', 1]] as const) {
  app.get(`/api/${route}`, auth, (c) => {
    const q = `%${c.req.query('q') ?? ''}%`
    return c.json(db.prepare(`select id, title, status, snippet, created_at, updated_at from tasks
      where template = 1 and note = ? and note_project_id is null and user_id = ? and title like ? order by ${note ? 'updated_at' : 'created_at'} desc`).all(note, me(c).id, q))
  })
  // title: ⌘K's query becomes a new note's title; project (notes): the project whose notes tab it goes to
  app.post(`/api/${route}`, auth, async (c) => {
    const id = randomUUID()
    const body = await c.req.json<{ title?: unknown; project?: unknown }>().catch(() => null)
    const project = note && body?.project != null ? owned<{ id: string; user_id: string }>(c, 'projects', String(body.project)).id : null
    // a note has a read-only share link, like a task (a template has none)
    db.prepare('insert into tasks (id, user_id, title, template, note, note_project_id, share_id, created_at, updated_at) values (?, ?, ?, 1, ?, ?, ?, ?, ?)')
      .run(id, me(c).id, typeof body?.title === 'string' ? body.title.trim().slice(0, 200) : '', note, project, note ? randomUUID().replaceAll('-', '') : null, now(), now())
    return c.json({ id })
  })
}

// ---------- search (⌘K): your projects, tasks, templates, notes; recent first when q is empty ----------
// recent=<ids>: the tasks last visited in this browser, listed first in that order
// a task matches by title or by words in its spec (text runs only, not block JSON keys like type); title hits rank first
// ponytail: json_tree scans every spec on each search; an FTS5 table when it gets slow
app.get('/api/search', auth, (c) => {
  const text = (c.req.query('q') ?? '').trim()
  const q = `%${text}%`
  const uid = me(c).id
  // json_valid first: one malformed spec would make json_tree fail the whole search
  const match = `(t.title like ?${text ? ` or (json_valid(t.input) and exists(select 1 from json_tree(t.input) where key = 'text' and type = 'text' and value like ?))` : ''})`
  const mq = text ? [q, q] : [q]
  const ids = (c.req.query('recent') ?? '').split(',').filter(Boolean).slice(0, 3)
  const one = db.prepare(`select t.id, t.title, p.title as sub, case t.brainstorm when 1 then 'brainstorm' else 'task' end as type, t.status, 1 as recent
    from tasks t join projects p on p.id = t.project_id where t.id = ? and t.user_id = ? and t.template = 0 and ${match}`)
  const recent = ids.map((id) => one.get(id, uid, ...mq)).filter(Boolean) as { id: string }[]
  const projects = db.prepare(`select id, title, description as sub, 'project' as type, case archived when 1 then 'archived' end as status from projects
    where user_id = ? and (title like ? or description like ?) order by updated_at desc limit 6`).all(uid, q, q)
  const tasks = db.prepare(`select t.id, t.title, p.title as sub,
    case when t.note = 1 then 'note' when t.template = 1 then 'template' when t.brainstorm = 1 then 'brainstorm' else 'task' end as type,
    case t.template when 1 then null else t.status end as status
    from tasks t left join projects p on p.id = coalesce(t.project_id, t.note_project_id)
    where t.user_id = ? and ${match} order by t.title like ? desc, t.updated_at desc limit 12`).all(uid, ...mq, q) as { id: string }[]
  return c.json([...recent, ...projects, ...tasks.filter((t) => !recent.some((r) => r.id === t.id))])
})

// header quick access: every task an agent is working on right now; waiting = a run asks you something; progress = the
// agent's latest estimate in a live run (log lines starting "40% · …"), null without one, 5 less for each comment of
// yours since (more work for the agent), never below 0.
// Tasks whose runs all went stale drop out (the task page offers to mark them failed).
// For the pill's hover card: its project, the live run's start and last activity, the agent's latest word (log, write-up or
// question) and the question it waits on, clipped.
const PERCENT = /^\s*(\d{1,3})\s*%/
const clipped = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 240) : null)
app.get('/api/active', auth, (c) => c.json((db.prepare(`select t.id, t.title, p.title as project,
    exists(select 1 from runs r where r.task_id = t.id and r.status = 'waiting') as waiting,
    (select json_array(r.created_at, r.last_activity_at) from runs r where r.task_id = t.id and r.status in ('in_progress', 'waiting')
      order by r.created_at desc limit 1) as run,
    (select json_extract(i.data, '$.text') from items i join runs r on r.id = i.run_id
      where r.task_id = t.id and i.kind in ('log', 'markdown', 'question') order by i.id desc limit 1) as last,
    (select json_extract(i.data, '$.text') from items i join runs r on r.id = i.run_id
      where r.task_id = t.id and r.status = 'waiting' and i.kind = 'question' and json_extract(i.data, '$.answer') is null order by i.id desc limit 1) as question,
    (select json_group_array(json_array(text, comments)) from (select json_extract(i.data, '$.text') as text,
        (select count(*) from items c where c.run_id = i.run_id and c.kind = 'comment' and c.id > i.id) as comments
      from items i join runs r on r.id = i.run_id
      where r.task_id = t.id and r.status in ('in_progress', 'waiting') and i.kind = 'log' and ltrim(json_extract(i.data, '$.text')) glob '[0-9]*%*'
      order by i.id desc limit 5)) as logs
  from tasks t join projects p on p.id = t.project_id
  where t.user_id = ? and t.template = 0 and t.status = 'in_progress' and (
    not exists(select 1 from runs r where r.task_id = t.id and r.status in ('in_progress', 'waiting'))
    or exists(select 1 from runs r where r.task_id = t.id and r.status in ('in_progress', 'waiting') and not ${STALE_SQL}))
  order by t.updated_at desc limit 20`).all(me(c).id, staleCutoff()) as { logs: string; run: string | null; last: unknown; question: unknown }[]).map(({ logs, run, last, question, ...t }) => {
    const log = (JSON.parse(logs) as [unknown, number][]).map(([l, comments]) => ({ m: String(l).match(PERCENT), comments })).find((l) => l.m)
    const [started, activity] = run ? JSON.parse(run) as [string, string | null] : [null, null]
    return { ...t, progress: log ? Math.max(0, Math.min(100, Number(log.m![1])) - 5 * log.comments) : null,
      started, activity: activity ?? started, last: clipped(last), question: clipped(question) }
  })))

// ---------- task edits (owner) ----------
app.put('/api/tasks/:id', auth, async (c) => {
  const t = owned<any>(c, 'tasks', c.req.param('id')!)
  const body = await json<{ title?: string; input?: unknown[]; status?: string; snippet?: unknown; makes_tasks?: unknown; labels?: unknown }>(c)
  if (body.status && !TASK_STATUSES.includes(body.status)) return c.json({ error: 'Bad status' }, 400)
  if (body.input !== undefined && !Array.isArray(body.input)) return c.json({ error: 'input must be an array' }, 400)
  if (body.snippet != null && (!t.template || t.note)) return c.json({ error: 'Only templates can be snippets' }, 400)
  const bad = (['snippet', 'makes_tasks'] as const).find((k) => body[k] != null && typeof body[k] !== 'boolean')
  if (bad) return c.json({ error: `${bad} must be true or false` }, 400)
  const flag = (v: unknown) => (v == null ? null : Number(v))
  // before the update: a bad list fails the whole request
  const labels = body.labels == null ? undefined : setLabels(t, body.labels)
  db.prepare(`update tasks set title = coalesce(?, title), input = coalesce(?, input), status = coalesce(?, status),
    snippet = coalesce(?, snippet), makes_tasks = coalesce(?, makes_tasks), updated_at = ? where id = ?`).run(
    body.title ?? null, body.input ? JSON.stringify(body.input) : null, body.status ?? null,
    flag(body.snippet), flag(body.makes_tasks), now(), t.id)
  return c.json({ ok: true, ...(labels && { labels }) })
})

// a block copied into another document without its id (and its children's): the editor gives it a new one
const freshBlock = ({ id, ...b }: any): Block => ({ ...b, children: Array.isArray(b.children) ? b.children.map(freshBlock) : [] })

// /snippet in the editor: blocks of your snippet templates, in the order asked, to insert into this task (or template).
// Their files are copied into this task's upload dir, like a task made from a template; block ids are dropped (new ones per insert).
app.post('/api/tasks/:id/snippets', auth, async (c) => {
  const t = owned<any>(c, 'tasks', c.req.param('id')!)
  const { ids } = await json<{ ids?: unknown }>(c)
  if (!Array.isArray(ids) || !ids.length || ids.length > 20) return c.json({ error: 'ids: 1 to 20 snippet ids' }, 400)
  const snips = ids.map((id) => getTask(String(id)))
  if (snips.some((s) => !s?.template || !s.snippet || s.user_id !== me(c).id)) return c.json({ error: 'Snippet not found' }, 404)
  const dirs = [...new Set(snips.map((s) => s!.id))].filter((id) => id !== t.id).map((id) => path.join(UPLOADS, id)).filter((d) => fs.existsSync(d))
  // ponytail: counts a snippet's files again when they were copied in before (the copy overwrites them); near the quota that's a 413 too early
  if (dirSize(path.join(UPLOADS, t.id)) + dirs.reduce((n, d) => n + dirSize(d), 0) > MAX_TASK) return c.json({ error: 'Task storage quota exceeded' }, 413)
  for (const d of dirs) fs.cpSync(d, path.join(UPLOADS, t.id), { recursive: true })
  const blocks = snips.flatMap((s) => JSON.parse(JSON.stringify(s!.input).replaceAll(`/files/${s!.id}/`, `/files/${t.id}/`)).map(freshBlock))
  return c.json({ blocks })
})

// the upload dirs of task `from` that a spec (JSON) links to: they go along when the spec is copied into another task
const specDirs = (spec: string, from: string) => [...new Set([...spec.matchAll(new RegExp(`/files/${from}/([\\w-]+)/`, 'g'))].map((m) => m[1]))]
  .map((d) => path.join(UPLOADS, from, d)).filter((d) => fs.existsSync(d))
const copyDirs = (dirs: string[], to: string) => { for (const d of dirs) fs.cpSync(d, path.join(UPLOADS, to, path.basename(d)), { recursive: true }) }

// a fresh draft from one of your tasks: its title + " (copy)", spec, labels and the files the spec shows; no runs
app.post('/api/tasks/:id/duplicate', auth, (c) => {
  const t = owned<any>(c, 'tasks', c.req.param('id')!)
  if (!t.project_id) return c.json({ error: 'Templates have no project' }, 400)
  const id = randomUUID()
  insertTask(id, me(c).id, t.project_id, `${t.title || `Untitled ${t.brainstorm ? 'brainstorm' : 'task'}`} (copy)`,
    t.input.replaceAll(`/files/${t.id}/`, `/files/${id}/`), { brainstorm: !!t.brainstorm, makes_tasks: !!t.makes_tasks })
  db.prepare('insert into task_labels (task_id, label_id) select ?, label_id from task_labels where task_id = ?').run(id, t.id)
  // files after the row: a dir without its task is swept on boot (db.ts)
  copyDirs(specDirs(t.input, t.id), id)
  return c.json({ id, url: `${baseUrl(c)}/t/${id}` })
})

// into another of your projects, with its runs, files and labels (by name: labels are per project)
app.post('/api/tasks/:id/move', auth, async (c) => {
  const t = owned<any>(c, 'tasks', c.req.param('id')!)
  const { project } = await json<{ project?: unknown }>(c)
  if (!t.project_id) return c.json({ error: 'Templates and notes have no project' }, 400)
  const p = owned<any>(c, 'projects', String(project ?? ''))
  if (p.id === t.project_id) return c.json({ error: 'Already in that project' }, 400)
  const names = taskLabels(t.id)
  db.exec('begin')
  try {
    const info = db.prepare('update tasks set project_id = ?, updated_at = ? where id = ? and (select count(*) from tasks where project_id = ?) < ?')
      .run(p.id, now(), t.id, p.id, MAX_PROJECT_TASKS)
    if (!info.changes) throw new HttpError(409, `Task limit reached (${MAX_PROJECT_TASKS} per project)`)
    setLabels({ id: t.id, project_id: p.id }, names)
    db.prepare('update projects set updated_at = ? where id in (?, ?)').run(now(), p.id, t.project_id)
    db.exec('commit')
  } catch (e) {
    try { db.exec('rollback') } catch {} // SQLite may have rolled back already (disk full, I/O): keep the first error
    throw e
  }
  return c.json({ ok: true, project: p.id })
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

// tasks created from this one (by its agent or from its picks), oldest first
const childTasks = (id: string) =>
  db.prepare('select id, title, status from tasks where parent_id = ? order by created_at').all(id) as { id: string; title: string; status: string }[]

// ← / → in the owner's task header: the project's drafts and in-progress tasks and brainstorms, in the project page's
// order, wrapping around; this task counts for its place whatever its status, except done or archived: those get none.
// all (?nav=all, a profile setting): the owner's other projects too (not archived ones), in the projects page's order;
// a neighbour from another project carries that project's title
// byName (?sort=name): the projects page sorted by name
function neighbours(id: string, projectId: string, status: string, user: string, all: boolean, byName = false) {
  if (['done', 'archived'].includes(status)) return null
  const ts = (db.prepare(`select t.id, t.title, p.id as pid, p.title as project from tasks t join projects p on p.id = t.project_id
    where ${all ? '(p.id = $project or p.user_id = $user and p.archived = 0)' : 'p.id = $project'} and (t.status in ('draft', 'in_progress') or t.id = $id)
    order by ${all ? byName ? `trim(p.title) = '', p.title collate nocase, p.rowid, ` : 'p.updated_at desc, p.rowid desc, ' : ''}t.created_at desc, t.rowid desc`)
    .all(all ? { project: projectId, user, id } : { project: projectId, id }) as { id: string; title: string; pid: string; project: string }[])
    .map(({ pid, project, ...t }) => (pid === projectId ? t : { ...t, project }))
  const i = ts.findIndex((t) => t.id === id), n = ts.length
  return n < 2 ? null : { prev: ts[(i - 1 + n) % n], next: ts[(i + 1) % n] }
}

app.get('/api/tasks/:id', async (c) => {
  const t = await task(c)
  const owner = !!t.user_id && t.user_id === (await currentUser(c))?.id
  // a project's note: its project, for the breadcrumbs
  const pid = t.project_id ?? t.note_project_id
  const project = owner && pid ? db.prepare('select id, title from projects where id = ?').get(pid) : null
  // other tasks' ids are write keys: the created tasks and the neighbours go to the owner only
  const { user_id, project_id, parent_id, note_project_id, ...pub } = t
  return c.json({ task: pub, runs: getRuns(t.id), owner, project, children: owner ? childTasks(t.id) : [],
    nav: owner && t.project_id ? neighbours(t.id, t.project_id, t.status, t.user_id!, c.req.query('nav') === 'all', c.req.query('sort') === 'name') : null,
    // labels are the owner's way to sort their tasks: not for the task link or a share
    labels: owner && t.project_id ? taskLabels(t.id) : [], project_labels: owner && t.project_id ? projectLabels(t.project_id) : [] })
})

// Read-only share. A task id grants writes, so none may reach a share viewer: this task's id becomes the share id
// (file URLs keep working), @mentions become plain text, and mentioned ids plus any task link in the output are blanked.
// ponytail: literal string replacement, so an id percent-encoded or split up inside HTML output slips through;
// and a share link can't be revoked (add a reset that writes a new share_id if links leak)
// tasks, brainstorms and notes have one; templates don't
const SHAREABLE = '(template = 0 or note = 1)'
const shareTaskId = (sid: string) =>
  (db.prepare(`select id from tasks where share_id = ? and ${SHAREABLE}`).get(sid) as { id: string } | undefined)?.id
const TASK_LINK = /(\/t\/|\/api\/tasks\/|\/files\/)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
// @mentions → plain `@title` text; the mentioned ids go into `mentioned`
const unmention = <T>(x: T, mentioned: string[] = []): T => JSON.parse(JSON.stringify(x), (_, v) => {
  if (v?.type !== 'mention') return v
  if (v.props?.id) mentioned.push(String(v.props.id))
  return { type: 'text', text: `@${v.props?.title ?? ''}`, styles: {} }
})
// text for someone without the write key (share page, its link preview, the plain .md): this task's id becomes the share
// id, links to any task and the ids of the tasks it mentions are blanked
const scrubIds = (text: string, id: string, sid: string, mentioned: string[]) =>
  mentioned.reduce((s, m) => s.replaceAll(m, 'hidden'), text.replaceAll(`/t/${id}`, `/s/${sid}`).replaceAll(id, sid).replace(TASK_LINK, '$1hidden'))
app.get('/api/share/:sid', (c) => {
  const id = shareTaskId(c.req.param('sid')!)
  const t = id && getTask(id)
  if (!t) throw new HttpError(404, 'Task not found')
  const { user_id, project_id, share_id, parent_id, note_project_id, ...pub } = t
  // what each run cost and which agent/model ran it is the owner's business
  const runs = getRuns(t.id).map(({ agent, model, tokens, cost, input_tokens, output_tokens, ...r }) => r)
  // mentions sit in the spec and in the owner's mind map notes; other item data is the agent's, shown as it is
  const mentioned: string[] = []
  pub.input = unmention(t.input, mentioned)
  const items = (r: (typeof runs)[number]) => r.items.map((i) => (i.kind === 'mindmap' ? { ...i, data: unmention(i.data, mentioned) } : i))
  const body = JSON.stringify({ task: pub, runs: runs.map((r) => ({ ...r, items: items(r) })), owner: false, project: null })
  return c.json(JSON.parse(scrubIds(body, t.id, share_id!, mentioned)))
})

const agentContext = (projectId: string | null) =>
  (db.prepare('select agent_context from projects where id = ?').get(projectId) as { agent_context: string } | undefined)?.agent_context ?? ''
const markdown = (c: Context, t: NonNullable<ReturnType<typeof getTask>>) => {
  c.header('content-type', 'text/markdown; charset=utf-8')
  return c.body(taskToMarkdown(t, getRuns(t.id), baseUrl(c), agentContext(t.project_id), childTasks(t.id)))
}
// ?plain=1: only the spec, as a file for repo docs or other tools: no API section and no write keys (scrubbed like a
// share: mentions become text, this task's files go through its share id). Templates have no share id and no key to hide
app.get('/api/tasks/:id/md', async (c) => {
  const t = await task(c)
  if (c.req.query('plain') !== '1') return markdown(c, t)
  const mentioned: string[] = []
  const md = `# ${t.title || 'Untitled task'}\n\n${blocksToMarkdown(unmention(t.input, mentioned), baseUrl(c))}\n`
  c.header('content-type', 'text/markdown; charset=utf-8')
  return c.body(t.share_id ? scrubIds(md, t.id, t.share_id, mentioned) : md)
})

app.post('/api/tasks/:id/files', async (c) => {
  const t = await task(c)
  const { file } = await c.req.parseBody()
  if (!(file instanceof File)) return c.json({ error: 'Missing "file" field' }, 400)
  return c.json(await saveFile(t.id, file))
})

// An agent adds a file to a draft's spec: multipart {file, caption?}, or JSON {url, name?, caption?, kind?} for a file
// hosted elsewhere. The URL is linked, not downloaded: a server-side fetch would let anyone with a task link make this
// server call internal hosts. Drafts only: once a task is ready, only its owner changes the spec.
// ponytail: appended in SQL, so an editor already open on the draft doesn't see it and its next save drops the block
const MEDIA = ['image', 'video', 'audio']
const guessKind = (ext: string) =>
  VIDEO_EXT[ext] ? 'video' : /^(png|jpe?g|gif|webp|avif|svg)$/.test(ext) ? 'image' : /^(mp3|m4a|wav|ogg)$/.test(ext) ? 'audio' : 'file'
const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')
app.post('/api/tasks/:id/attachments', async (c) => {
  const t = await task(c)
  if (t.status !== 'draft') return c.json({ error: 'Only draft tasks take attachments' }, 409)
  let kind: string, props: { url: string; name: string; caption: string }
  const uploaded = (c.req.header('content-type') ?? '').startsWith('multipart/')
  if (uploaded) {
    const body = await c.req.parseBody()
    if (!(body.file instanceof File)) return c.json({ error: 'Missing "file" field' }, 400)
    const f = await saveFile(t.id, body.file)
    kind = MEDIA.find((k) => f.mime.startsWith(`${k}/`)) ?? 'file'
    props = { url: f.url, name: f.name, caption: clip(body.caption, 500) }
  } else {
    const b = await json<{ url?: unknown; name?: unknown; caption?: unknown; kind?: unknown }>(c)
    if (typeof b.url !== 'string' || !/^https?:\/\/[^\s]+$/.test(b.url)) return c.json({ error: 'url must be http(s)' }, 400)
    const last = b.url.split(/[?#]/)[0].split('/').pop()!
    const file = (() => { try { return decodeURIComponent(last) } catch { return last } })()
    kind = [...MEDIA, 'file'].includes(String(b.kind)) ? String(b.kind) : guessKind(file.split('.').pop()!.toLowerCase())
    props = { url: b.url, name: clip(b.name, 200) || file.slice(0, 200) || 'file', caption: clip(b.caption, 500) }
  }
  const info = db.prepare(`update tasks set input = json_insert(input, '$[#]', json(?)), updated_at = ?
    where id = ? and status = 'draft' and json_array_length(input) < ?`).run(JSON.stringify({ type: kind, props, children: [] }), now(), t.id, MAX_TASK_BLOCKS)
  if (!info.changes) {
    if (uploaded) dropFile(props.url)
    return getTask(t.id)?.status === 'draft'
      ? c.json({ error: `Spec too long (${MAX_TASK_BLOCKS} blocks max)` }, 413)
      : c.json({ error: 'Only draft tasks take attachments' }, 409)
  }
  return c.json({ kind, ...props })
})

// a run with a question nobody answered yet stays `waiting`; for a runs row
const OPEN_QUESTION = `exists(select 1 from items where run_id = runs.id and kind = 'question' and json_extract(data, '$.answer') is null)`

// Optional run metrics from the agent: who ran it and what it cost. Duration comes from created_at → finished_at.
type RunBody = { status?: string; summary?: string; agent?: unknown; model?: unknown; tokens?: unknown; cost?: unknown; input_tokens?: unknown; output_tokens?: unknown }
function runMetrics(b: RunBody) {
  const name = (v: unknown) => {
    if (v == null) return null
    if (typeof v !== 'string' || v.length > 100) throw new HttpError(400, 'agent and model are strings up to 100 characters')
    return v.trim() || null // blank: keep what the run already has
  }
  const count = (v: unknown, int: boolean) => {
    if (v == null) return null
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (int && !Number.isSafeInteger(v))) throw new HttpError(400, 'tokens and cost are non-negative numbers')
    return v
  }
  return { agent: name(b.agent), model: name(b.model), tokens: count(b.tokens, true), cost: count(b.cost, false),
    input_tokens: count(b.input_tokens, true), output_tokens: count(b.output_tokens, true) }
}

app.post('/api/tasks/:id/runs', async (c) => {
  const t = await task(c)
  // a body that isn't a JSON object (none, invalid, `null`) starts a run without summary or metrics
  const body = await c.req.json<RunBody>().then((b) => (b && typeof b === 'object' ? b : {}), () => ({} as RunBody))
  const m = runMetrics(body)
  const { n } = db.prepare('select count(*) n from runs where task_id = ?').get(t.id) as { n: number }
  if (n >= MAX_RUNS) return c.json({ error: `Run limit reached (${MAX_RUNS} per task)` }, 409)
  const id = randomUUID()
  db.prepare(`insert into runs (id, task_id, summary, created_at, last_activity_at, agent, model, tokens, cost, input_tokens, output_tokens)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, t.id, String(body.summary ?? ''), now(), now(), m.agent, m.model, m.tokens, m.cost, m.input_tokens, m.output_tokens)
  setTaskStatus(t.id, 'in_progress')
  return c.json({ id })
})

// Follow-up tasks from an agent: a new draft in the same project and for the same owner, who edits it on the web.
// It opens with an @mention of this task (context for its agent) and this task lists it (parent_id).
app.post('/api/tasks/:id/tasks', async (c) => {
  const t = await task(c)
  if (!t.project_id) return c.json({ error: 'Templates have no project' }, 400)
  const { title, text } = await json<{ title?: unknown; text?: unknown }>(c)
  const noun = t.brainstorm ? 'brainstorm' : 'task'
  const spec = agentSpec(title, text, [blk('paragraph', [...txt(`From ${noun} `), { type: 'mention', props: { id: t.id, title: t.title || `Untitled ${noun}` } }])])
  const id = randomUUID()
  insertTask(id, t.user_id!, t.project_id, spec.title, spec.input, { parent: t.id })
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
  const body = await json<RunBody>(c)
  if (body.status && !RUN_STATUSES.includes(body.status)) return c.json({ error: `status must be one of ${RUN_STATUSES}` }, 400)
  const m = runMetrics(body)
  // any PATCH (even `{}`) is a heartbeat. finished_at: the first done/failed wins (a later summary PATCH doesn't stretch
  // the run's duration); going back to in_progress clears it
  // an open question keeps the run waiting through an in_progress PATCH (the quick bar keeps asking the owner)
  const status = body.status ?? null
  db.prepare(`update runs set status = case when status = 'waiting' and ? = 'in_progress' and ${OPEN_QUESTION} then status else coalesce(?, status) end,
    summary = coalesce(?, summary),
    finished_at = case when ? is null then finished_at when ? = 'in_progress' then null else coalesce(finished_at, ?) end,
    agent = coalesce(?, agent), model = coalesce(?, model), tokens = coalesce(?, tokens), cost = coalesce(?, cost),
    input_tokens = coalesce(?, input_tokens), output_tokens = coalesce(?, output_tokens), last_activity_at = ? where id = ?`)
    .run(status, status, body.summary == null ? null : String(body.summary), status, status, now(), m.agent, m.model, m.tokens, m.cost,
      m.input_tokens, m.output_tokens, now(), r.id)
  if (body.status) setTaskStatus(t.id, body.status)
  // a run that ends here (the agent finishing, or the owner's "mark failed") leaves them unseen: listed for the next run
  return c.json({ ok: true, ...(LIVE.includes(body.status ?? r.status) && deliver(r.id)) })
})

// Agents poll this while waiting for an answer: question items carry `answer` once the owner replies.
app.get('/api/tasks/:id/runs/:runId', async (c) => {
  const t = await task(c)
  return c.json(getRuns(t.id, run(c, t.id).id)[0])
})

// An html item's page as plain text, so a later run can pick a prototype up again (Previous runs lists them).
// text/plain + sandbox like /files: the page must never run on this origin
app.get('/api/tasks/:id/items/:itemId/html', async (c) => {
  const t = await task(c)
  const i = db.prepare(`select items.data from items join runs r on r.id = items.run_id
    where items.id = ? and r.task_id = ? and items.kind = 'html'`).get(Number(c.req.param('itemId')), t.id) as { data: string } | undefined
  if (!i) throw new HttpError(404, 'Item not found')
  c.header('content-type', 'text/plain; charset=utf-8')
  c.header('content-security-policy', 'sandbox')
  return c.body(String(JSON.parse(i.data).html ?? ''))
})

// The task owner answers a question item; the run goes back to in_progress once nothing is left unanswered.
app.post('/api/tasks/:id/runs/:runId/items/:itemId/answer', auth, async (c) => {
  const t = owned<any>(c, 'tasks', c.req.param('id')!)
  const r = run(c, t.id)
  const { text } = await json<{ text?: unknown }>(c)
  if (typeof text !== 'string' || !text.trim()) return c.json({ error: 'text required' }, 400)
  const info = db.prepare(`update items set data = json_set(data, '$.answer', ?, '$.answered_at', ?)
    where id = ? and run_id = ? and kind = 'question'`).run(text.trim(), now(), Number(c.req.param('itemId')), r.id)
  if (!info.changes) return c.json({ error: 'Question not found' }, 404)
  // an answer is activity too: the agent was waiting on us, not dead
  db.prepare(`update runs set last_activity_at = ?, status = case when status = 'waiting' and not ${OPEN_QUESTION}
    then 'in_progress' else status end where id = ?`).run(now(), r.id)
  touch(t.id)
  return c.json({ ok: true })
})

// A JSON item's fields, checked: agents (anyone with the link) write them, the owner edits them.
function itemData(kind: string, data: Record<string, unknown>, owner = false): Record<string, unknown> {
  if (!ITEM_KINDS.includes(kind)) throw new HttpError(400, `kind must be one of ${ITEM_KINDS}`)
  if (['link', 'file', 'image', 'video'].includes(kind) && !/^(https?:\/\/|\/files\/)/.test(String(data.url))) throw new HttpError(400, 'url must be http(s)')
  if (kind === 'diagram') {
    const d = normalizeDiagram(data.diagram)
    if (!d) throw new HttpError(400, 'diagram.nodes required')
    data.diagram = d
  }
  if (kind === 'mindmap') {
    const root = normalizeMindmap(data.root, owner)
    if (!root) throw new HttpError(400, 'mindmap.root required')
    return { title: typeof data.title === 'string' ? data.title.slice(0, 200) : '', root }
  }
  // only the owner's answer may carry these
  if (kind === 'question') {
    if (typeof data.text !== 'string' || !data.text.trim()) throw new HttpError(400, 'question text required')
    // options: short answers the owner taps instead of typing
    const options = [...new Set((Array.isArray(data.options) ? data.options : []).filter((o) => typeof o === 'string' && o.trim()).map((o: string) => o.trim().slice(0, 200)))].slice(0, 10)
    return options.length ? { text: data.text, options } : { text: data.text }
  }
  return data
}

// count + insert in one statement: parallel posts can't all pass the cap. null: the task is full
const addItem = (taskId: string, runId: string, kind: string, data: object) => {
  const info = db.prepare(`insert into items (run_id, kind, data, created_at) select ?, ?, ?, ?
    where (select count(*) from items join runs on runs.id = run_id where task_id = ?) < ?`)
    .run(runId, kind, JSON.stringify(data), now(), taskId, MAX_ITEMS)
  return info.changes ? Number(info.lastInsertRowid) : null
}
const FULL = `Output limit reached (${MAX_ITEMS} items per task)`

// The owner's comments reach the agent in the response to its next item post or PATCH (`comments`), marked seen then.
// ponytail: delivered once; an agent that discards that response (`-o /dev/null`) never reads them. Add a
// `GET …/comments?since=` if agents need to re-read
const LIVE = ['in_progress', 'waiting']
const deliver = (runId: string) => {
  const rows = db.prepare(`update items set data = json_set(data, '$.seen_at', ?) where run_id = ? and kind = 'comment'
    and json_extract(data, '$.seen_at') is null returning id, data`).all(now(), runId) as { id: number; data: string }[]
  return rows.length ? { comments: rows.sort((a, b) => a.id - b.id).map((r) => ({ id: r.id, text: JSON.parse(r.data).text })) } : {}
}

// The owner adds something while the agent works (a run that is in progress or waiting on a question)
app.post('/api/tasks/:id/runs/:runId/comments', auth, async (c) => {
  const t = owned<any>(c, 'tasks', c.req.param('id')!)
  const r = run(c, t.id)
  const { text } = await json<{ text?: unknown }>(c)
  if (typeof text !== 'string' || !text.trim()) return c.json({ error: 'text required' }, 400)
  if (!LIVE.includes(r.status)) return c.json({ error: 'This run is over: comments reach only a running agent' }, 409)
  const data = { text: text.trim() }
  const id = addItem(t.id, r.id, 'comment', data)
  if (id == null) return c.json({ error: FULL }, 409)
  touch(t.id)
  return c.json({ ...data, id, kind: 'comment' })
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
    data = itemData(kind, data)
  }
  const id = addItem(t.id, r.id, kind, data)
  if (id == null) {
    if (uploaded) dropFile(String(data.url))
    return c.json({ error: FULL }, 409)
  }
  db.prepare(`update runs set last_activity_at = ?, status = case when ? and status = 'in_progress' then 'waiting' else status end where id = ?`)
    .run(now(), Number(kind === 'question'), r.id)
  touch(t.id)
  return c.json({ ...data, id, kind, ...deliver(r.id) })
})

// ---------- brainstorms: the owner reworks the output, then turns picks into tasks ----------
const ownItem = (c: Context) => {
  const t = owned<any>(c, 'tasks', c.req.param('id')!)
  const item = db.prepare('select id, run_id, kind from items where id = ? and run_id = ?').get(Number(c.req.param('itemId')), run(c, t.id).id) as
    { id: number; run_id: string; kind: string } | undefined
  if (!item) throw new HttpError(404, 'Item not found')
  return { t, item }
}

// the body is the item's fields as an agent posts them; the kind stays. Questions get answers, not edits.
app.put('/api/tasks/:id/runs/:runId/items/:itemId', auth, async (c) => {
  const { t, item } = ownItem(c)
  if (item.kind === 'question' || item.kind === 'comment') return c.json({ error: 'Questions and comments can’t be edited' }, 400)
  const { kind: _, ...body } = await json<Record<string, unknown>>(c)
  const data = itemData(item.kind, body, true)
  db.prepare('update items set data = ? where id = ?').run(JSON.stringify(data), item.id)
  touch(t.id)
  return c.json({ ...data, id: item.id, kind: item.kind })
})

// ponytail: an uploaded file stays on disk (and in the task's quota) until the task goes: the spec or another item may use it too
app.delete('/api/tasks/:id/runs/:runId/items/:itemId', auth, (c) => {
  const { t, item } = ownItem(c)
  db.prepare('delete from items where id = ?').run(item.id)
  // its last open question gone, the run stops waiting
  db.prepare(`update runs set status = 'in_progress' where id = ? and status = 'waiting' and not ${OPEN_QUESTION}`).run(item.run_id)
  touch(t.id)
  return c.json({ ok: true })
})

const branch = (n: MindNode): Block => blk('bulletListItem', txt(n.label), {}, [...(n.blocks ?? []).map(freshBlock), ...n.children.map(branch)])
const findNode = (n: MindNode, id: string, path: string[] = []): { node: MindNode; path: string[] } | undefined =>
  n.id === id ? { node: n, path } : n.children.reduce<ReturnType<typeof findNode>>((hit, k) => hit ?? findNode(k, id, [...path, n.label]), undefined)

// picks: [{item, node?}]: output items, or one mind map node (with its branch). One new draft in the same project gets them
// all under an @mention of this task; HTML pages become attached .html files and this task's files are copied over.
app.post('/api/tasks/:id/promote', auth, async (c) => {
  const t = owned<any>(c, 'tasks', c.req.param('id')!)
  if (!t.project_id) return c.json({ error: 'Templates have no project' }, 400)
  const body = await json<{ title?: unknown; picks?: unknown }>(c)
  const picks = Array.isArray(body.picks) ? body.picks : []
  if (!picks.length || picks.length > 50) return c.json({ error: 'picks: 1 to 50 of {item, node?}' }, 400)
  const items = new Map(getRuns(t.id).flatMap((r) => r.items).map((i) => [i.id, i]))
  const id = randomUUID()
  const s = (v: unknown) => (v == null ? '' : String(v))
  const blocks = [blk('paragraph', [...txt('From brainstorm '), { type: 'mention', props: { id: t.id, title: t.title || 'Untitled brainstorm' } }])]
  const pages: { dir: string; name: string; html: string }[] = []
  let title = ''
  for (const p of picks) {
    const it = items.get(Number(p?.item))
    if (!it) return c.json({ error: 'Item not found' }, 404)
    const d = it.data ?? {}
    let label = ''
    if (it.kind === 'mindmap') {
      const hit = p.node == null ? { node: d.root as MindNode, path: [] } : findNode(d.root, String(p.node))
      if (!hit) return c.json({ error: 'Node not found' }, 404)
      label = (p.node == null && s(d.title)) || hit.node.label
      blocks.push(blk('heading', txt(label || 'Untitled'), { level: 2 }))
      if (hit.path.length) blocks.push(blk('paragraph', txt(`In: ${hit.path.join(' › ')}`)))
      // no block ids: the same notes may come in twice (a node and its whole map)
      blocks.push(...(hit.node.blocks ?? []).map(freshBlock), ...hit.node.children.map(branch))
    } else if (it.kind === 'html') {
      label = s(d.title)
      const name = `${(label || 'page').replace(/[^\w.-]+/g, '_').replace(/^\.+/, '_').slice(0, 60)}.html`
      pages.push({ dir: randomUUID(), name, html: s(d.html) })
      blocks.push(blk('file', undefined, { url: `/files/${id}/${pages.at(-1)!.dir}/${name}`, name, caption: label }))
    } else if (['image', 'video', 'file'].includes(it.kind)) {
      label = s(d.caption)
      blocks.push(blk(it.kind, undefined, { url: s(d.url), name: s(d.name), caption: s(d.caption) }))
    } else if (it.kind === 'link') {
      label = s(d.title)
      blocks.push(blk('paragraph', [{ type: 'link', href: s(d.url), content: txt(s(d.title) || s(d.url)) }]))
    } else if (it.kind === 'diagram') {
      blocks.push(blk('diagram', undefined, { kind: s(d.diagram?.kind) || 'flowchart', data: JSON.stringify(d.diagram ?? {}), png: '' }))
    } else if (it.kind === 'markdown') blocks.push(...markdownToBlocks(s(d.text)))
    else if (it.kind === 'question') blocks.push(blk('quote', txt(s(d.text))), ...(d.answer ? [blk('paragraph', txt(s(d.answer)))] : []))
    else blocks.push(blk('paragraph', txt(s(d.text))))
    title ||= label
  }
  // no MAX_TASK_BLOCKS: like the owner's own edits, only this owner's items go in
  let spec = JSON.stringify(blocks)
  const dirs = specDirs(spec, t.id)
  if (dirs.reduce((n, d) => n + dirSize(d), 0) + pages.reduce((n, p) => n + Buffer.byteLength(p.html), 0) > MAX_TASK)
    return c.json({ error: 'Task storage quota exceeded' }, 413)
  spec = spec.replaceAll(`/files/${t.id}/`, `/files/${id}/`)
  insertTask(id, me(c).id, t.project_id, (typeof body.title === 'string' && body.title.trim().slice(0, 200)) || title.slice(0, 200) || t.title, spec, { parent: t.id })
  // files after the row: a dir without its task is swept on boot (db.ts)
  copyDirs(dirs, id)
  for (const p of pages) {
    fs.mkdirSync(path.join(UPLOADS, id, p.dir), { recursive: true })
    fs.writeFileSync(path.join(UPLOADS, id, p.dir, p.name), p.html)
  }
  return c.json({ id, url: `${baseUrl(c)}/t/${id}` })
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
  return markdown(c, t)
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
  const m = p.match(/^\/(t|s|templates|notes|p|pub)\/([\w-]+)$/) ?? p.match(/^\/(p)\/([\w-]+)\/settings$/)
  // a share page carries its link preview; '' is no such share
  const meta = m?.[1] === 's' ? shareMeta(m[2]) : ''
  const exists = (kind: string, id: string) => {
    if (kind === 'p') return !!db.prepare('select 1 from projects where id = ?').get(id)
    if (kind === 's') return !!meta
    if (kind === 'pub') return !!db.prepare('select 1 from projects where share_id = ?').get(id)
    const t = getTask(id)
    return !!t && t.template === Number(kind !== 't') && t.note === Number(kind === 'notes')
  }
  const found = ['/', '/login', '/templates', '/notes', '/admin', '/docs', '/archived', '/profile'].includes(p) || (m && exists(m[1], m[2]))
  let html = fs.existsSync(path.join(DIST, 'index.html')) ? fs.readFileSync(path.join(DIST, 'index.html'), 'utf8') : '<!doctype html><head></head>'
  if (meta) html = html.replace('</head>', `${meta}</head>`)
  c.header('cache-control', 'no-cache')
  return c.html(html, found ? 200 : 404)
})

// A share link unfurls in Slack or Telegram with the title, status and last run summary. Share pages only: a /t/ page
// would hand the unfurler (and whoever reads its cache) a write key. Scrubbed like /api/share: the summary is the agent's text.
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)
// '' when sid is no task's share link. ponytail: only the spec's mentions are blanked, not those in mind map notes (/api/share does both)
function shareMeta(sid: string) {
  const t = db.prepare(`select id, title, status, note, input from tasks where share_id = ? and ${SHAREABLE}`).get(sid) as
    { id: string; title: string; status: string; note: number; input: string } | undefined
  if (!t) return ''
  const run = db.prepare('select summary from runs where task_id = ? order by created_at desc limit 1').get(t.id) as { summary: string } | undefined
  const mentioned: string[] = []
  try { unmention(JSON.parse(t.input), mentioned) } catch {}
  const scrub = (s: string) => esc(scrubIds(s, t.id, sid, mentioned).slice(0, 300))
  const about = t.note ? 'note' : [t.status.replace('_', ' '), run?.summary].filter(Boolean).join(' · ')
  return `<meta property="og:title" content="${scrub(t.title || `Untitled ${t.note ? 'note' : 'task'}`)}" />\n  <meta property="og:description" content="${scrub(about)}" />\n  ` +
    '<meta property="og:site_name" content="specdrop" />\n'
}
