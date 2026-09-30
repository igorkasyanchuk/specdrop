export async function api<T = any>(url: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(url, {
    method: opts.method ?? 'GET',
    headers: opts.body ? { 'content-type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(data.error ?? r.statusText), { status: r.status })
  return data
}

export const upload = (taskId: string, file: File) => uploadTo<{ url: string; name: string; size: number }>(`/api/tasks/${taskId}/files`, file)
// a multipart {file} POST: a task's upload, a project's icon or files tab
export async function uploadTo<T>(url: string, file: File): Promise<T> {
  const form = new FormData()
  form.append('file', file)
  const r = await fetch(url, { method: 'POST', body: form })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data.error ?? r.statusText)
  return data
}

// template id → new task with its title, blocks and files
export async function createTask(projectId: string, template?: string) {
  const suffix = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const { id } = await api<{ id: string }>(`/api/projects/${projectId}/tasks`, { method: 'POST', body: template ? { template, suffix } : undefined })
  location.href = `/t/${id}`
}

// a new draft with a task's spec and files, without its runs; opens it
export async function duplicateTask(id: string) {
  const { id: copy } = await api<{ id: string }>(`/api/tasks/${id}/duplicate`, { method: 'POST' })
  location.href = `/t/${copy}`
}

export const installCommand = () => `curl -fsSL ${location.origin}/install.sh | sh`
export const taskLink = (id: string) => `${location.origin}/t/${id}`
export const shareLink = (shareId: string) => `${location.origin}/s/${shareId}`
export const aiPrompt = (id: string) => `Use the specdrop skill to do this task and report results back to it: ${taskLink(id)}`
// never throws: the toast says whether it worked (clipboard access can be denied)
export async function copy(text: string) {
  const ok = await navigator.clipboard.writeText(text).then(() => true, () => false)
  toast(text, ok)
  return ok
}

// Plain DOM so any copy (buttons, ⌘C in the page) can confirm itself; one toast at a time.
let toastTimer: ReturnType<typeof setTimeout> | undefined
export function toast(copied: string, ok = true) {
  document.querySelector('.toast')?.remove()
  const el = document.createElement('div')
  el.className = ok ? 'toast' : 'toast failed'
  el.setAttribute('role', 'status')
  const text = copied.replace(/\s+/g, ' ').trim()
  el.innerHTML = `<b>${ok ? 'copied to clipboard' : "couldn't copy: select the text and press ⌘C"}</b><span></span>`
  el.lastChild!.textContent = text.length > 80 ? `${text.slice(0, 80)}…` : text
  document.body.append(el)
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.remove(), 2200)
}

// Date/time format (profile → preferences), per browser like the theme: the locale's, forced 24h or 12h (am/pm), EU, US or ISO.
export const DATE_FORMATS = { auto: 'browser default', '24h': '24-hour', '12h': '12-hour (am/pm)', eu: 'EU', us: 'US', iso: 'ISO' } as const
export type DateFormat = keyof typeof DATE_FORMATS
const DATEFMT = 'specdrop:datefmt'
export function getDateFormat(): DateFormat {
  try { const f = localStorage.getItem(DATEFMT) ?? ''; return Object.hasOwn(DATE_FORMATS, f) ? (f as DateFormat) : 'auto' } catch { return 'auto' }
}
export function setDateFormat(f: DateFormat) { try { localStorage.setItem(DATEFMT, f) } catch {} }
const hours = (f: DateFormat): Intl.DateTimeFormatOptions => (f === '24h' ? { hourCycle: 'h23' } : f === '12h' ? { hour12: true } : {})
const pad = (n: number) => String(n).padStart(2, '0')
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
// US: 9/26/2026 2:05 PM
const ampm = (d: Date, s = '') => `${d.getHours() % 12 || 12}:${pad(d.getMinutes())}${s} ${d.getHours() < 12 ? 'AM' : 'PM'}`
export const fmtDate = (iso: string, f = getDateFormat()) => {
  const d = new Date(iso), y = d.getFullYear(), m = d.getMonth() + 1, day = d.getDate()
  return f === 'iso' ? `${y}-${pad(m)}-${pad(day)} ${hm(d)}`
    : f === 'eu' ? `${pad(day)}.${pad(m)}.${y} ${hm(d)}`
    : f === 'us' ? `${m}/${day}/${y} ${ampm(d)}`
    : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', ...hours(f) })
}
export const fmtTime = (iso: string, f = getDateFormat()) => {
  const d = new Date(iso)
  return f === 'iso' || f === 'eu' ? `${hm(d)}:${pad(d.getSeconds())}` : f === 'us' ? ampm(d, `:${pad(d.getSeconds())}`) : d.toLocaleTimeString(undefined, hours(f))
}
// "12m 5s", "1h 3m"
export const duration = (ms: number) => {
  const s = Math.round(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60)
  return h ? `${h}h ${m % 60}m` : m ? `${m}m ${s % 60}s` : `${s}s`
}
