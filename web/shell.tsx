import { Fragment, createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from './api.ts'
import { Logo, PasswordDialog, Popover, ProfileDialog, TokenDialog, fullName, getQuick, getTheme, getWidth, setQuick, setTheme, setWidth, THEMES } from './ui.tsx'
import type { Theme, Width } from './ui.tsx'

export type Me = { id: string; email: string; first_name?: string; last_name?: string; admin: number } | null
export const MeContext = createContext<Me>(null)
export type Crumb = { label: string; href?: string }

// Page frame: logo + breadcrumbs, page actions, account menu, ⌘K search.
export function Shell({ crumbs = [], actions, children }: { crumbs?: Crumb[]; actions?: ReactNode; children: ReactNode }) {
  const me = useContext(MeContext)
  const [search, setSearch] = useState(false)
  const [dialog, setDialog] = useState<'password' | 'profile' | 'token' | null>(null)
  const [theme, pickTheme] = useState(getTheme)
  const [width, pickWidth] = useState(getWidth)
  const [quick, pickQuick] = useState(getQuick)

  useEffect(() => {
    if (!me) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); setSearch((s) => !s) }
    }
    addEventListener('keydown', onKey, true) // capture: beats the editor's own ⌘K
    return () => removeEventListener('keydown', onKey, true)
  }, [me])

  return (
    <main className="page">
      <nav className="topbar">
        <Logo href={me ? '/' : undefined} />
        <ol className="crumbs" aria-label="Breadcrumb">
          {crumbs.map((c, i) => (
            <Fragment key={i}>
              <li className="crumb-sep" aria-hidden>/</li>
              <li>{c.href ? <a className="crumb" href={c.href}>{c.label}</a> : <span className="crumb current" aria-current="page">{c.label}</span>}</li>
            </Fragment>
          ))}
        </ol>
        <span className="grow" />
        {me && quick && <QuickAccess />}
        <span className="grow" />
        {actions}
        {me && (
          <>
            <button className="search-btn" onClick={() => setSearch(true)} title="Search (⌘K)">search <kbd>⌘K</kbd></button>
            <Popover label={(me.first_name || me.email)[0].toUpperCase()} title={me.email} className="account">
              <p className="menu-head">{fullName(me) ? `${fullName(me)} · ${me.email}` : me.email}</p>
              <a href="/">projects</a>
              <a href="/templates">templates</a>
              {!!me.admin && <a href="/admin">admin</a>}
              <label className="menu-row">theme
                <select value={theme} onChange={(e) => { const t = e.target.value as Theme; setTheme(t); pickTheme(t) }}>
                  {(Object.keys(THEMES) as Theme[]).map((t) => <option key={t} value={t}>{t.replace('-', ' ')}</option>)}
                </select>
              </label>
              <label className="menu-row">page width
                <select value={width} onChange={(e) => { const w = e.target.value as Width; setWidth(w); pickWidth(w) }}>
                  <option value="normal">normal</option>
                  <option value="wide">wide</option>
                  <option value="full">full screen</option>
                </select>
              </label>
              <label className="menu-row">quick access bar
                <input type="checkbox" checked={quick} onChange={(e) => { setQuick(e.target.checked); pickQuick(e.target.checked) }} />
              </label>
              <a href="/docs">docs · how to use specdrop</a>
              <button onClick={() => setDialog('profile')}>profile</button>
              <button onClick={() => setDialog('password')}>change password</button>
              <button onClick={() => setDialog('token')}>agent token</button>
              <button onClick={async () => { await api('/api/logout', { method: 'POST' }); location.href = '/login' }}>log out</button>
              <button title="End every session of your account, on all devices and browsers, and revoke its agent token"
                onClick={() => api('/api/logout-all', { method: 'POST' }).catch(() => {}).then(() => { location.href = '/login' })}>log out everywhere</button>
            </Popover>
          </>
        )}
      </nav>
      {children}
      {search && <SearchPalette onClose={() => setSearch(false)} />}
      {me && dialog === 'password' && <PasswordDialog userId={me.id} title="change your password" onClose={() => setDialog(null)} />}
      {me && dialog === 'token' && <TokenDialog onClose={() => setDialog(null)} />}
      {me && dialog === 'profile' && <ProfileDialog user={me} title="your profile" onSaved={() => location.reload()} onClose={() => setDialog(null)} />}
    </main>
  )
}

// center of the header: one click to any task an agent is working on (account menu → quick access bar)
function QuickAccess() {
  const [tasks, setTasks] = useState<{ id: string; title: string; waiting?: number }[]>([])
  useEffect(() => {
    const load = () => api<typeof tasks>('/api/active').then(setTasks).catch(() => {})
    load()
    const t = setInterval(() => !document.hidden && load(), 15000) // agents start and finish while a page stays open
    return () => clearInterval(t)
  }, [])
  return (
    <div className="quick" aria-label="In-progress tasks">
      {tasks.length ? tasks.map((t) => (
        <a key={t.id} href={`/t/${t.id}`} className={t.waiting ? 'waiting' : undefined} aria-current={location.pathname === `/t/${t.id}` ? 'page' : undefined}
          title={t.waiting ? `${t.title || 'Untitled task'} — the agent asks you something` : t.title || 'Untitled task'}>
          <span className={`status status-${t.waiting ? 'waiting' : 'in_progress'}`} aria-hidden /><span>{t.title || 'Untitled task'}</span>
          {!!t.waiting && <span className="quick-ask">asks you</span>}
        </a>
      )) : <span className="muted">nothing in progress</span>}
    </div>
  )
}

// the last tasks you opened in this browser, newest first; ⌘K lists them on top
// ponytail: per browser (localStorage), like the theme
const RECENT = 'specdrop:recent'
export function recentTasks(): string[] {
  try { const r = JSON.parse(localStorage.getItem(RECENT) ?? '[]'); return Array.isArray(r) ? r.filter((x) => typeof x === 'string') : [] } catch { return [] }
}
export function visitTask(id: string) {
  try { localStorage.setItem(RECENT, JSON.stringify([id, ...recentTasks().filter((x) => x !== id)].slice(0, 3))) } catch {}
}

type Hit = { id: string; title: string; sub: string | null; type: 'project' | 'task' | 'template'; status?: string | null; recent?: number }
const hitUrl = (h: Hit) => (h.type === 'project' ? `/p/${h.id}` : h.type === 'template' ? `/templates/${h.id}` : `/t/${h.id}`)

// projects and templates have no status: a folder / a dashed page fills the dot column
function HitIcon({ type, archived }: { type: 'project' | 'template'; archived: boolean }) {
  const label = archived ? `archived ${type}` : type
  return (
    <svg className={archived ? 'hit-icon archived' : 'hit-icon'} viewBox="0 0 16 16" role="img" aria-label={label}>
      <title>{label}</title>
      {type === 'project'
        ? <path d="M1.5 3.5h4.5l1.5 1.5h7v8.5h-13z" />
        : <><rect x="3" y="1.5" width="10" height="13" rx="1" strokeDasharray="2.2 1.6" /><path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" /></>}
    </svg>
  )
}

export function SearchPalette({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [active, setActive] = useState(0)

  useEffect(() => { ref.current?.showModal() }, [])
  useEffect(() => {
    const t = setTimeout(() => api<Hit[]>(`/api/search?q=${encodeURIComponent(q)}&recent=${encodeURIComponent(recentTasks().join(','))}`)
      .then((h) => { setHits(h); setActive(0) }).catch(() => setHits([])), q ? 120 : 0)
    return () => clearTimeout(t)
  }, [q])

  const go = (h?: Hit) => { if (h) location.href = hitUrl(h) }
  const list = hits ?? []
  return (
    <dialog ref={ref} className="palette" aria-label="Search"
      onCancel={(e) => { e.preventDefault(); onClose() }}
      onClick={(e) => { if (e.target === ref.current) onClose() }}>
      <div className="palette-input">
        <span aria-hidden>&gt;</span>
        <input autoFocus placeholder="search projects, tasks, templates…" value={q} onChange={(e) => setQ(e.target.value)}
          role="combobox" aria-expanded aria-controls="palette-results" aria-activedescendant={list[active] && `hit-${active}`}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, list.length - 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
            if (e.key === 'Enter') go(list[active])
          }} />
      </div>
      <ul id="palette-results" role="listbox">
        {list.map((h, i) => (
          <li key={h.type + h.id} id={`hit-${i}`} role="option" aria-selected={i === active} className={i === active ? 'on' : ''}
            onMouseEnter={() => setActive(i)} onClick={() => go(h)}>
            <span className="hit-type">{h.recent ? 'recent' : h.type}</span>
            <span className="hit-status">{h.type === 'task'
              ? h.status && <span className={`status status-${h.status}`} role="img" title={h.status.replace('_', ' ')} aria-label={h.status.replace('_', ' ')} />
              : <HitIcon type={h.type} archived={h.status === 'archived'} />}</span>
            <span className="hit-title">{h.title || `Untitled ${h.type}`}</span>
            {h.sub && <span className="hit-sub">{h.sub}</span>}
          </li>
        ))}
      </ul>
      {hits && !list.length && <p className="menu-note">nothing matches “{q}”</p>}
      <p className="palette-foot"><kbd>↑</kbd><kbd>↓</kbd> move · <kbd>↵</kbd> open · <kbd>esc</kbd> close</p>
    </dialog>
  )
}
