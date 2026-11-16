import { Component, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent, MouseEvent, ReactNode } from 'react'
import { api, copy, fmtDate } from './api.ts'

export function Logo({ href }: { href?: string }) {
  const inner = <><span className="tilde">~/</span>specdrop<span className="cursor" /></>
  return href ? <a href={href} className="logo">{inner}</a> : <span className="logo">{inner}</span>
}

export const STATUSES = ['draft', 'ready', 'in_progress', 'done', 'failed', 'archived']
export function Status({ value }: { value: string }) {
  return <span className={`status status-${value}`}>{value.replace('_', ' ')}</span>
}

export function CopyButton({ label, text, primary, title, onCopy }: { label: string; text: string; primary?: boolean; title?: string; onCopy?: () => void }) {
  const [done, setDone] = useState(false)
  return (
    <button className={primary ? 'copy primary' : 'copy'} title={title} onClick={async () => {
      if (!(await copy(text))) return
      onCopy?.()
      setDone(true)
      setTimeout(() => setDone(false), 1500)
    }}>{done ? 'copied ✓' : label}</button>
  )
}

// the browser tab: `page · specdrop` (the Shell adds the agent marks in front)
export const tabTitle = (page = '', mark = '') => [mark, [page, 'specdrop'].filter(Boolean).join(' · ')].filter(Boolean).join(' ')
export const useTitle = (page: string) => useEffect(() => { document.title = tabTitle(page) }, [page])

export function ErrorPage({ code, detail }: { code: 404 | 500; detail?: string }) {
  const notFound = code === 404
  useTitle(String(code))
  return (
    <main className="page error-page">
      <nav className="topbar"><Logo href="/" /></nav>
      <p className="error-code">{code}</p>
      <pre className="error-term">
        <span className="prompt">$</span> {notFound ? `cd ${location.pathname}` : 'specdrop --render'}{'\n'}
        <span className="err">{notFound ? `cd: ${detail ?? 'no such page'}` : `error: ${detail ?? 'something broke on our side'}`}</span>
      </pre>
      <p className="muted">
        {notFound
          ? 'The link may be mistyped, or the task was deleted.'
          : 'Try again in a moment. If it keeps happening, the server logs will say why.'}
      </p>
      <div className="error-actions">
        <a className="btn primary" href="/">← home</a>
        {notFound
          ? history.length > 1 && <button onClick={() => history.back()}>go back</button>
          : <button onClick={() => location.reload()}>reload</button>}
      </div>
    </main>
  )
}

// Render crash anywhere → 500 view (or `fallback`) instead of a blank page.
export class ErrorBoundary extends Component<{ children: ReactNode; fallback?: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    if (!this.state.error) return this.props.children
    return this.props.fallback ?? <ErrorPage code={500} detail={this.state.error.message} />
  }
}

export type Pic = { url: string; caption: string }

// Full-screen image viewer: ← → or the strip to move, Esc or a click outside the image to close.
export function Lightbox({ pics, start, onClose }: { pics: Pic[]; start: number; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [i, setI] = useState(start)
  const touch = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  useEffect(() => { ref.current?.querySelector('.lb-strip .on')?.scrollIntoView({ block: 'nearest', inline: 'center' }) }, [i])
  const go = (d: number) => setI((i + d + pics.length) % pics.length)
  const pic = pics[i]
  const many = pics.length > 1
  return (
    <dialog ref={ref} className="lightbox" aria-label="Image viewer" onCancel={(e) => { e.preventDefault(); onClose() }}
      onClick={(e) => { if (e.target === e.currentTarget || (e.target as Element).classList.contains('lb-stage')) onClose() }}
      onKeyDown={(e) => { if (many && e.key === 'ArrowRight') go(1); if (many && e.key === 'ArrowLeft') go(-1) }}>
      <header>
        <span className="mono">{i + 1} / {pics.length}</span>
        <span className="grow lb-caption">{pic.caption}</span>
        <a href={pic.url} target="_blank" rel="noopener noreferrer">open ↗</a>
        <button aria-label="Close" onClick={onClose}>✕</button>
      </header>
      {/* phones: swipe left / right; two fingers are a pinch zoom, not a swipe */}
      <div className="lb-stage"
        onTouchStart={(e) => { const t = e.touches[0]; touch.current = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null }}
        onTouchEnd={(e) => {
          const from = touch.current, t = e.changedTouches[0]
          touch.current = null
          const dx = from ? t.clientX - from.x : 0
          if (many && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(t.clientY - from!.y)) go(dx < 0 ? 1 : -1)
        }}>
        {many && <button className="lb-nav" aria-label="Previous" onClick={() => go(-1)}>‹</button>}
        <img src={pic.url} alt={pic.caption} />
        {many && <button className="lb-nav" aria-label="Next" onClick={() => go(1)}>›</button>}
      </div>
      {many && <div className="lb-strip">
        {pics.map((p, j) => <button key={j} className={j === i ? 'on' : ''} aria-label={`Image ${j + 1}`} onClick={() => setI(j)}><img src={p.url} alt="" /></button>)}
      </div>}
    </dialog>
  )
}

// Click handler for a container: an image matching `selector` (or a link/button around one) opens every match in a Lightbox.
// Modified clicks (⌘, ctrl, shift, middle) keep the browser's own behavior, e.g. open in a new tab.
export function useLightbox(selector: string) {
  const [open, setOpen] = useState<{ pics: Pic[]; start: number } | null>(null)
  const onClick = (e: MouseEvent<Element>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return
    const hit = (e.target as Element).closest?.('a, button')?.querySelector('img') ?? e.target
    const imgs = [...e.currentTarget.querySelectorAll<HTMLImageElement>(selector)]
    const start = imgs.indexOf(hit as HTMLImageElement)
    if (start < 0) return
    e.preventDefault()
    setOpen({ pics: imgs.map((img) => ({ url: img.getAttribute('src') ?? '', caption: img.alt })), start })
  }
  return [onClick, open && <Lightbox {...open} onClose={() => setOpen(null)} />] as const
}

export const TASK_ARCHIVE = 'It leaves the project’s list (the “archived” status filter shows it) and its spec locks. Runs, files and links are kept.'

// In-page confirm: window.confirm() is silently suppressed in some embedded browsers (returns false, no dialog).
// plain: nothing is lost (archive, run again), so no red
export function ConfirmDialog({ title, body, action, plain, onConfirm, onClose }: {
  title: string; body: string; action: string; plain?: boolean; onConfirm: () => Promise<void> | void; onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { ref.current?.showModal() }, [])
  const confirm = async () => {
    setBusy(true)
    try { await onConfirm(); onClose() } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  return (
    <dialog ref={ref} className="confirm" onCancel={(e) => { e.preventDefault(); if (!busy) onClose() }}
      onClick={(e) => { if (e.target === ref.current && !busy) onClose() }}>
      <p className={plain ? 'confirm-title plain' : 'confirm-title'}>{title}</p>
      <p className="confirm-body">{body}</p>
      {error && <p className="error">{error}</p>}
      <div className="confirm-actions">
        <button autoFocus disabled={busy} onClick={onClose}>cancel</button>
        <button className={plain ? 'primary' : 'danger'} disabled={busy} onClick={confirm}>{busy ? 'working…' : action}</button>
      </div>
    </dialog>
  )
}

// ⋯ → move to…: one of your other projects (archived ones last); the task keeps its runs, files and labels
export function MoveDialog({ id, from, onMoved, onClose }: { id: string; from: string; onMoved: () => void; onClose: () => void }) {
  const [projects, setProjects] = useState<{ id: string; title: string; archived: number }[] | null>(null)
  const [to, setTo] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api<{ id: string; title: string; archived: number }[]>('/api/projects').then((ps) => {
      const rest = ps.filter((p) => p.id !== from).sort((a, b) => a.archived - b.archived)
      setProjects(rest)
      setTo(rest[0]?.id ?? '')
    }, (e) => setError((e as Error).message))
  }, [from])
  const move = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try { await api(`/api/tasks/${id}/move`, { method: 'POST', body: { project: to } }); onMoved(); onClose() } catch (err) { setError((err as Error).message); setBusy(false) }
  }
  return (
    <Modal label="Move to project" onClose={() => { if (!busy) onClose() }}>
      <form onSubmit={move}>
        <p className="confirm-title plain">move to project</p>
        {projects && (projects.length
          ? <select className="field" autoFocus aria-label="Project" value={to} onChange={(e) => setTo(e.target.value)}>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.title || 'Untitled project'}{p.archived ? ' (archived)' : ''}</option>)}
            </select>
          : <p className="confirm-body">no other projects yet.</p>)}
        {error && <p className="error">{error}</p>}
        <div className="confirm-actions">
          <button type="button" onClick={onClose}>cancel</button>
          <button className="primary" disabled={busy || !to}>{busy ? 'moving…' : 'move'}</button>
        </div>
      </form>
    </Modal>
  )
}

// Button + dropdown panel; closes on outside click and Esc.
export function Popover({ label, title, className = '', onToggle, children }: {
  label: ReactNode; title?: string; className?: string; onToggle?: (open: boolean) => void; children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    // a letter clicks the item it is shown on (not while typing in a field of the menu)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); return }
      const el = e.target as HTMLElement
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || !/^[a-z]$/.test(e.key) || el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return
      const item = pop.current?.querySelector<HTMLElement>(`[data-hint="${e.key}"]`)
      if (!item) return
      e.preventDefault()
      item.click()
    }
    addEventListener('pointerdown', outside)
    addEventListener('keydown', key)
    return () => { removeEventListener('pointerdown', outside); removeEventListener('keydown', key) }
  }, [open])
  // every item gets a letter, shown on its right: its data-key, else the first free letter of its text
  useEffect(() => {
    const items = [...pop.current?.querySelectorAll<HTMLElement>(':scope > :is(a, button, label)') ?? []]
    const taken = new Set(items.map((el) => el.dataset.key))
    for (const el of items) {
      const k = el.dataset.key ?? [...(el.textContent ?? '').toLowerCase()].find((ch) => /[a-z]/.test(ch) && !taken.has(ch))
      if (k) { taken.add(k); el.dataset.hint = k } else delete el.dataset.hint
    }
  })
  return (
    <div className={`menu ${className}`} ref={ref}>
      <button aria-label={title} title={title} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(!open); onToggle?.(!open) }}>{label}</button>
      {/* a copy button keeps it open: its "copied ✓" is the only sign the copy worked */}
      {open && <div className="menu-pop" role="menu" ref={pop} onClick={(e) => { if ((e.target as Element).closest('a, button:not(.copy)')) setOpen(false) }}>{children}</div>}
    </div>
  )
}

// outside: a click on the backdrop closes it too (a drag that only ends there doesn't)
export function Modal({ onClose, children, className = 'confirm', label, outside }: {
  onClose: () => void; children: ReactNode; className?: string; label?: string; outside?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const down = useRef(false)
  useEffect(() => { ref.current?.showModal() }, [])
  // the dialog is the target for clicks on its padding and on its backdrop: only the backdrop lies outside its box
  const backdrop = (e: MouseEvent) => {
    const r = ref.current!.getBoundingClientRect()
    return e.target === ref.current && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
  }
  return <dialog ref={ref} className={className} aria-label={label} onCancel={(e) => { e.preventDefault(); onClose() }}
    onMouseDown={outside ? (e) => { down.current = backdrop(e) } : undefined}
    onClick={outside ? (e) => { if (down.current && backdrop(e)) onClose() } : undefined}>{children}</dialog>
}

// PATCH /api/users/:id with a form's fields
function useUserPatch(userId: string, done: () => void) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = (body: object) => async (e: { preventDefault(): void }) => {
    e.preventDefault()
    setBusy(true)
    try { await api(`/api/users/${userId}`, { method: 'PATCH', body }); setError(''); done() } catch (err) { setError((err as Error).message) }
    setBusy(false)
  }
  return { submit, busy, error }
}

const FormEnd = ({ error, busy, onCancel }: { error: string; busy: boolean; onCancel?: () => void }) => <>
  {error && <p className="error">{error}</p>}
  <div className="confirm-actions">
    {onCancel && <button type="button" onClick={onCancel}>cancel</button>}
    <button className="primary" disabled={busy}>{busy ? 'saving…' : 'save'}</button>
  </div>
</>

// yourself on /profile, anyone (as an admin) from /admin
export function PasswordForm({ userId, title, onDone, onCancel }: { userId: string; title?: string; onDone: () => void; onCancel?: () => void }) {
  const [password, setPassword] = useState('')
  const { submit, busy, error } = useUserPatch(userId, () => { setPassword(''); onDone() })
  return (
    <form onSubmit={submit({ password })}>
      {title && <p className="confirm-title plain">{title}</p>}
      <input className="field" type="password" autoFocus={!!onCancel} minLength={8} required placeholder="new password (8+ chars)" aria-label="new password"
        autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <FormEnd error={error} busy={busy} onCancel={onCancel} />
    </form>
  )
}
export const PasswordDialog = ({ userId, title, onClose }: { userId: string; title: string; onClose: () => void }) =>
  <Modal onClose={onClose}><PasswordForm userId={userId} title={title} onDone={onClose} onCancel={onClose} /></Modal>

export type Profile = { id: string; email: string; first_name?: string; last_name?: string }
export const fullName = (u: Omit<Profile, 'id'>) => [u.first_name, u.last_name].filter(Boolean).join(' ')

// Name + email of a user: yourself on /profile, anyone from /admin.
export function ProfileForm({ user, title, onSaved, onCancel }: { user: Profile; title?: string; onSaved: () => void; onCancel?: () => void }) {
  const [form, setForm] = useState({ first_name: user.first_name ?? '', last_name: user.last_name ?? '', email: user.email })
  const { submit, busy, error } = useUserPatch(user.id, onSaved)
  const field = (key: keyof typeof form, placeholder: string, autoComplete: string) => (
    <input className="field" placeholder={placeholder} aria-label={placeholder} autoComplete={autoComplete} maxLength={key === 'email' ? undefined : 100}
      required={key === 'email'} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
  )
  return (
    <form onSubmit={submit(form)}>
      {title && <p className="confirm-title plain">{title}</p>}
      {field('first_name', 'first name', 'given-name')}
      {field('last_name', 'last name', 'family-name')}
      {field('email', 'email', 'email')}
      <FormEnd error={error} busy={busy} onCancel={onCancel} />
    </form>
  )
}
export const ProfileDialog = ({ user, title, onSaved, onClose }: { user: Profile; title: string; onSaved: () => void; onClose: () => void }) =>
  <Modal onClose={onClose}><ProfileForm user={user} title={title} onSaved={() => { onSaved(); onClose() }} onCancel={onClose} /></Modal>

// Agent tokens (on /profile): each lets an agent list your projects and add tasks to them without a task link.
// One per computer, named (blank: the server's "computer N"); a token is shown once, when it is made.
type Token = { id: string; name: string; created_at: string; last_used_at: string | null }
// what the server names a token left blank (defaultTokenName in server/app.ts)
const defaultName = (ts: Token[]) => {
  let n = ts.length + 1
  while (ts.some((t) => t.name === `computer ${n}`)) n++
  return `computer ${n}`
}
export function TokenPanel() {
  const [tokens, setTokens] = useState<Token[] | null>(null)
  const [made, setMade] = useState<{ id: string; name: string; line: string } | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { api<Token[]>('/api/tokens').then((ts) => setTokens(Array.isArray(ts) ? ts : []), (e) => setError((e as Error).message)) }, [])
  // one request at a time: a second click can't make or revoke twice
  const act = (p: () => Promise<void>) => {
    setBusy(true)
    p().then(() => setError(''), (e) => setError((e as Error).message)).finally(() => setBusy(false))
  }
  const create = (e: FormEvent) => {
    e.preventDefault()
    act(() => api<Token & { token: string }>('/api/tokens', { method: 'POST', body: { name } }).then(({ token, ...t }) => {
      setTokens((ts) => [...(ts ?? []), t])
      setMade({ id: t.id, name: t.name, line: `export SPECDROP_TOKEN=${token}` })
      setName('')
    }))
  }
  const revoke = (t: Token) => act(() => api(`/api/tokens/${t.id}`, { method: 'DELETE' }).then(() => {
    setTokens((ts) => ts!.filter((x) => x.id !== t.id))
    if (made?.id === t.id) setMade(null)
  }))
  return <>
    <p className="hint">Lets your agent list your projects and add tasks to them (“add a specdrop task: …”) without a task link.
      It can’t read or change anything else. Make one per computer and revoke it alone; log out everywhere or a password change revokes them all.</p>
    {tokens?.length ? (
      <ul className="tokens">
        {tokens.map((t) => (
          <li key={t.id}>
            <span className="grow">{t.name}</span>
            <span className="mono muted">{fmtDate(t.created_at)} · {t.last_used_at ? `used ${fmtDate(t.last_used_at)}` : 'never used'}</span>
            <button disabled={busy} aria-label={`revoke ${t.name}`} onClick={() => revoke(t)}>revoke</button>
          </li>
        ))}
      </ul>
    ) : tokens && <p className="hint">No tokens yet.</p>}
    {made && <>
      <p className="hint">“{made.name}”, shown once. Put it in that computer’s shell profile (<code>~/.zshrc</code>) or a gitignored <code>.env</code> of the project:</p>
      <pre>{made.line}</pre>
      <div className="row-actions"><CopyButton label="copy" text={made.line} primary /></div>
    </>}
    {error && <p className="error">{error}</p>}
    <form className="row-actions token-new" onSubmit={create}>
      <input className="field" aria-label="token name" maxLength={100} placeholder={defaultName(tokens ?? [])}
        value={name} onChange={(e) => setName(e.target.value)} />
      <button className={made ? '' : 'primary'} disabled={busy || !tokens}>+ new token</button>
    </form>
  </>
}

// Debounced PUT of partial fields; failed saves are kept and retried with the next change.
export function useAutosave(url: string) {
  const [state, setState] = useState<'saved' | 'saving' | 'error'>('saved')
  const pending = useRef<Record<string, unknown>>({})
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (Object.keys(pending.current).length) e.preventDefault() }
    addEventListener('beforeunload', warn)
    return () => removeEventListener('beforeunload', warn)
  }, [])
  const save = (patch: Record<string, unknown>, delay = 700) => {
    pending.current = { ...pending.current, ...patch }
    setState('saving')
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      const body = pending.current
      pending.current = {}
      try { await api(url, { method: 'PUT', body }); setState('saved') } catch {
        pending.current = { ...body, ...pending.current }
        setState('error')
      }
    }, delay)
  }
  return { save, state }
}

export const SaveState = ({ state }: { state: 'saved' | 'saving' | 'error' }) => (
  <span className={`save-state ${state}`}>{state === 'saving' ? 'saving…' : state === 'error' ? 'save failed' : 'saved'}</span>
)

// Theme: 'system' follows the OS. The resolved light/dark sits on <html data-theme>, an editor palette on top of it
// on <html data-palette> (both set before paint in index.html, which keeps its own copy of THEMES).
// ponytail: stored per browser (localStorage), not on the account; move to the users table if it should follow you across devices
export const THEMES = {
  system: '', light: 'light', dark: 'dark',
  'one-dark': 'dark', dracula: 'dark', 'tokyo-night': 'dark', nord: 'dark', 'gruvbox-dark': 'dark', 'catppuccin-mocha': 'dark', monokai: 'dark',
  'solarized-light': 'light', 'github-light': 'light', 'catppuccin-latte': 'light', 'rose-pine-dawn': 'light', 'one-light': 'light',
  'synthwave-84': 'dark', sakura: 'light', matrix: 'dark', blueprint: 'dark', newsprint: 'light', aurora: 'dark',
  risograph: 'light', 'deep-sea': 'dark', 'amber-crt': 'dark', dune: 'light', cyberpunk: 'dark', notebook: 'light',
} as const
export type Theme = keyof typeof THEMES
const THEME = 'specdrop:theme'
export function getTheme(): Theme {
  try { const t = localStorage.getItem(THEME) ?? ''; return Object.hasOwn(THEMES, t) ? (t as Theme) : 'system' } catch { return 'system' }
}
export function applyTheme(t = getTheme()) {
  const root = document.documentElement
  root.dataset.theme = THEMES[t] || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  if (THEMES[t] && THEMES[t] !== t) root.dataset.palette = t
  else delete root.dataset.palette
  // browser chrome / PWA status bar follows the page
  const paper = getComputedStyle(root).getPropertyValue('--paper').trim()
  if (paper) document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => { m.content = paper })
  dispatchEvent(new Event('themechange'))
}
export function setTheme(t: Theme) {
  try { localStorage.setItem(THEME, t) } catch {}
  applyTheme(t)
}
// Page width, also per browser: 'wide' lifts the reading-width cap on every page, 'full' drops it.
export type Width = 'normal' | 'wide' | 'full'
const WIDTH = 'specdrop:width'
export function getWidth(): Width {
  try { const w = localStorage.getItem(WIDTH); return w === 'wide' || w === 'full' ? w : 'normal' } catch { return 'normal' }
}
export function setWidth(w: Width) {
  try { localStorage.setItem(WIDTH, w) } catch {}
  document.documentElement.dataset.width = w
}
// Text size, per browser: scales every rem font size from the root.
export type FontSize = 'small' | 'normal' | 'large'
const FONT = 'specdrop:font'
export function getFontSize(): FontSize {
  try { const f = localStorage.getItem(FONT); return f === 'small' || f === 'large' ? f : 'normal' } catch { return 'normal' }
}
export function setFontSize(f: FontSize) {
  try { localStorage.setItem(FONT, f) } catch {}
  document.documentElement.dataset.font = f
}
// an on / off preference of this browser, `def` until it is changed
const flag = (key: string, def: boolean) => [
  () => { try { const v = localStorage.getItem(key); return v ? v === 'on' : def } catch { return def } },
  (on: boolean) => { try { localStorage.setItem(key, on ? 'on' : 'off') } catch {} },
] as const
// Quick access bar in the header (in-progress tasks); on by default.
export const [getQuick, setQuick] = flag('specdrop:quick', true)
// the agent's progress fills its quick access pill from the left
export const [getQuickFill, setQuickFill] = flag('specdrop:quick-fill', true)
// a task that starts while you look at it (draft / ready → in progress) switches to columns with the output wide, once
export const [getMaximize, setMaximize] = flag('specdrop:maximize', false)
// ← / → on a task also step into your other projects' drafts and in-progress tasks
export const [getNavAll, setNavAll] = flag('specdrop:nav-all', false)
// the projects page by name (A→Z) instead of the last updated first
export const [getSortByName, setSortByName] = flag('specdrop:sort-name', false)
const onTheme = (cb: () => void) => { addEventListener('themechange', cb); return () => removeEventListener('themechange', cb) }
export const useColorScheme = () => useSyncExternalStore(onTheme, () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'))

// Chime when an agent asks you something (Web Audio, no file to ship), per browser; on by default.
// Browsers keep audio muted until the page got a click or key press: primeAudio() runs on the first one (main.tsx).
export const [getSound, setSound] = flag('specdrop:sound', true)
// Desktop notifications (done, failed, asks you), per browser; off by default: the browser has to allow them first.
// ponytail: `new Notification` only, no service worker (no-SW decision), so desktop browsers while a specdrop tab is open
const NOTIFY = 'specdrop:notify'
export const canNotify = () => typeof Notification !== 'undefined'
export function getNotify() { try { return localStorage.getItem(NOTIFY) === 'on' && Notification.permission === 'granted' } catch { return false } }
export function setNotify(on: boolean) { try { localStorage.setItem(NOTIFY, on ? 'on' : 'off') } catch {} }
// not while you look at a specdrop tab (the title and chime cover it, and it may be your own click). One tag per task and
// event: every open tab posts the same one and the browser shows it once, while a finish doesn't silently replace a question
// ponytail: a second question on the same task replaces the first one's notification without alerting if it's still unread
export function notify(title: string, body: string, taskId: string, event: string) {
  if (!getNotify() || document.hasFocus()) return
  try {
    const n = new Notification(title, { body: body || 'Untitled task', tag: `${taskId}:${event}`, icon: '/icon-192.png' })
    n.onclick = () => { focus(); location.href = `/t/${taskId}` }
  } catch {} // Android Chrome: only through a service worker
}
// a first one when you turn them on: shows they work (Android Chrome allows them, then throws here)
export function notifyWorks() {
  try { new Notification('notifications are on', { body: 'specdrop tells you when a task finishes or an agent asks you', tag: 'specdrop:on', icon: '/icon-192.png' }); return true } catch { return false }
}
// Debug mode, per browser; off by default: a "prompt" button on tasks shows what the agent reads.
export const [getDebug, setDebug] = flag('specdrop:debug', false)
let audio: AudioContext | undefined
export function primeAudio() {
  try { audio ??= new AudioContext(); void audio.resume() } catch {}
  return audio
}
export function chime(force = false) {
  const a = (force || getSound()) && primeAudio()
  if (!a) return
  const t = a.currentTime
  ;[660, 990].forEach((hz, i) => {
    const o = a.createOscillator(), g = a.createGain(), at = t + i * 0.16
    o.frequency.value = hz
    g.gain.setValueAtTime(0.0001, at)
    g.gain.exponentialRampToValueAtTime(0.25, at + 0.02)
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.35)
    o.connect(g).connect(a.destination)
    o.start(at)
    o.stop(at + 0.4)
  })
}

export const LANG = 'specdrop:lang' // dictation language (editor ⚙), also used to answer by voice
export const SPEECH_ERRORS: Record<string, string> = {
  'not-allowed': 'microphone access was blocked: allow it from the address bar',
  'service-not-allowed': 'speech recognition is turned off in this browser (Safari: turn on Siri & Dictation in System Settings)',
  'audio-capture': 'no microphone found',
  'no-speech': 'heard nothing yet: wrong microphone or language? see ⚙',
  network: "this browser can't reach a speech service (Chrome, Edge and Safari can; Brave, Arc and in-app browsers often can't)",
  'language-not-supported': "speech in this language isn't supported here: pick another under ⚙",
}
// Speech → text with the browser's recognition (Chrome, Edge, Safari), in the dictation language picked in the editor (⚙).
// null where the browser has none (Firefox). The editor's own dictation (editor.tsx) adds a mic picker and restarts.
export function useVoice(onText: (text: string) => void) {
  const rec = useRef<any>(null)
  const [on, setOn] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => { if (rec.current) { rec.current.onend = null; rec.current.abort() } }, [])
  const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition
  if (!Recognition) return null
  const toggle = () => {
    if (rec.current) return rec.current.stop() // words still being recognized arrive before onend
    const r = new Recognition()
    let lang = ''
    try { lang = localStorage.getItem(LANG) ?? '' } catch {}
    Object.assign(r, { lang: lang || navigator.language, continuous: true, interimResults: false })
    r.onresult = (e: any) => {
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) onText(e.results[i][0].transcript.trim())
    }
    r.onerror = (e: any) => { if (e.error !== 'aborted') setError(SPEECH_ERRORS[e.error] ?? `voice input failed: ${e.error}`) }
    r.onend = () => { rec.current = null; setOn(false) }
    rec.current = r
    setError('')
    setOn(true)
    try { r.start() } catch (e) { rec.current = null; setOn(false); setError(`voice input failed: ${(e as Error).message}`) }
  }
  return { on, error, toggle }
}
