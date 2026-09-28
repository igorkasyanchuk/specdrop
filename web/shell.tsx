import { Fragment, createContext, useContext, useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { api } from './api.ts'
import { Logo, Modal, Popover, chime, fullName, getQuick, notify } from './ui.tsx'

export type Me = { id: string; email: string; first_name?: string; last_name?: string; admin: number } | null
export const MeContext = createContext<Me>(null)
export type Crumb = { label: string; href?: string }

// Page frame: logo + breadcrumbs, page actions, account menu, ⌘K search, keyboard shortcuts (? lists them).
// keys: the page's own single-key shortcuts (n on a project, c on a task)
// Phones (styles.css): logo, crumbs, search and account on one line; the quick access bar and page actions on the next.
export function Shell({ crumbs = [], actions, keys, children }: { crumbs?: Crumb[]; actions?: ReactNode; keys?: Record<string, () => void>; children: ReactNode }) {
  const me = useContext(MeContext)
  const [search, setSearch] = useState(false)
  const [help, setHelp] = useState(false)
  const active = useActive(!!me)
  const pageKeys = useRef(keys)
  pageKeys.current = keys

  useEffect(() => {
    if (!me) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); setSearch((s) => !s); return }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'd' && !e.repeat) { if (dictate()) { e.preventDefault(); e.stopPropagation() } return }
      // single keys: not while typing (fields, the editor) or with a dialog open
      const el = e.target as HTMLElement
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || document.querySelector('dialog[open]')) return
      const run = e.key === '?' ? () => setHelp(true) : e.key === 'j' || e.key === 'k' ? () => stepRow(e.key === 'j' ? 1 : -1) : pageKeys.current?.[e.key]
      if (!run) return
      e.preventDefault()
      run()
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
        {me && getQuick() && <QuickAccess tasks={active} />}
        <span className="grow" />
        {actions && <span className="topbar-actions">{actions}</span>}
        {me && (
          <>
            <button className="search-btn" onClick={() => setSearch(true)} title="Search (⌘K)" aria-label="Search">
              <svg className="search-icon" viewBox="0 0 16 16" aria-hidden><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></svg>
              <span className="search-label">search <kbd>⌘K</kbd></span>
            </button>
            <Popover label={(me.first_name || me.email)[0].toUpperCase()} title={me.email} className="account">
              <p className="menu-head">{fullName(me) ? `${fullName(me)} · ${me.email}` : me.email}</p>
              <a href="/">projects</a>
              <a href="/templates">templates</a>
              <a href="/notes">notes</a>
              {!!me.admin && <a href="/admin">admin</a>}
              <a href="/profile">profile &amp; settings</a>
              <a href="/docs">docs</a>
              <button className="menu-sep" onClick={async () => { await api('/api/logout', { method: 'POST' }); location.href = '/login' }}>log out</button>
            </Popover>
          </>
        )}
      </nav>
      {children}
      {search && <SearchPalette onClose={() => setSearch(false)} />}
      {help && <Shortcuts onClose={() => setHelp(false)} />}
    </main>
  )
}

// ⌘⇧D, also while typing: the dictate button that is listening, else the one in the focused form (a reply), else the page's first
function dictate() {
  if (document.querySelector('dialog[open]')) return false
  const q = (el?: Element | null) => el?.querySelector<HTMLButtonElement>('button[aria-keyshortcuts]') // a disabled one (asking for the mic) takes the key and does nothing
  const b = document.querySelector<HTMLButtonElement>('button[aria-keyshortcuts][aria-pressed="true"]') ?? q(document.activeElement?.closest('form')) ?? q(document.body)
  b?.click()
  return !!b
}

// j / k: focus the next / previous row of the page's list (Enter opens it), from the row that has the focus
function stepRow(by: number) {
  const rows = [...document.querySelectorAll<HTMLElement>('.task-list a.task-title')]
  const i = rows.findIndex((r) => r.parentElement!.contains(document.activeElement))
  rows[i < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, i + by))]?.focus()
}

const SHORTCUTS = [['⌘K', 'search'], ['n', 'new task (project page)'], ['c', 'copy prompt for ai (task page)'],
  ['⌘⇧D', 'start / stop dictation, also while typing'], ['⌘↵', 'send a comment or answer to the agent (task page)'],
  ['j / k', 'next / previous row in a list, ↵ opens it'], ['?', 'this list']] as const
function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <Modal label="Keyboard shortcuts" onClose={onClose} outside>
      <p className="confirm-title plain">keyboard shortcuts</p>
      <dl className="shortcuts">{SHORTCUTS.map(([k, what]) => <Fragment key={k}><dt><kbd>{k}</kbd></dt><dd>{what}</dd></Fragment>)}</dl>
      <div className="confirm-actions"><button className="primary" autoFocus onClick={onClose}>close</button></div>
    </Modal>
  )
}

type Active = { id: string; title: string; waiting?: number; progress?: number | null }
// every task an agent is working on (for the quick access bar). A chime and a desktop notification when one starts asking you
// something, a notification when one leaves the list done or failed, and the tab title shows it: `(2) specdrop` while two
// agents ask, `✓` / `✗` for a finish until the tab gets focus. Polled in background tabs too: it's for when you look elsewhere.
// Each list outlives the page (sessionStorage): every link is a page load, and a change in between still counts.
const ASKED = 'specdrop:asked', BUSY = 'specdrop:busy'
// the ids this tab saw last time; undefined on its first poll, which never alerts
function lastSeen(key: string, now: string[]) {
  let was: unknown
  try { was = JSON.parse(sessionStorage.getItem(key) ?? 'null'); sessionStorage.setItem(key, JSON.stringify(now)) } catch {}
  return Array.isArray(was) ? (was as string[]) : undefined
}
type Ended = 'done' | 'failed' | null
function useActive(on: boolean) {
  const [tasks, setTasks] = useState<Active[]>([])
  const [ended, setEnded] = useState<Ended>(null)
  useEffect(() => {
    if (!on) return
    const load = () => api<Active[]>('/api/active').then((ts) => {
      if (document.hasFocus()) setEnded(null)
      const asking = ts.filter((t) => t.waiting)
      const asked = lastSeen(ASKED, asking.map((t) => t.id))
      const fresh = asked ? asking.filter((t) => !asked.includes(t.id)) : []
      if (fresh.length) chime()
      for (const t of fresh) notify('an agent asks you', t.title, t.id, 'asks')
      // gone from the list: finished, or went stale / archived (still in progress / archived: no alert)
      for (const id of lastSeen(BUSY, ts.map((t) => t.id))?.filter((id) => !ts.some((t) => t.id === id)) ?? []) {
        api<{ task: { title: string; status: string } }>(`/api/tasks/${id}`).then(({ task }) => {
          if (task.status !== 'done' && task.status !== 'failed') return
          setEnded((e) => (e === 'failed' ? e : task.status as Ended))
          notify(task.status === 'done' ? '✓ done' : '✗ failed', task.title, id, task.status)
        }).catch(() => {})
      }
      setTasks(ts)
    }).catch(() => {})
    load()
    const t = setInterval(load, 15000) // agents start, ask and finish while a page stays open
    const seen = () => setEnded(null)
    addEventListener('focus', seen)
    return () => { clearInterval(t); removeEventListener('focus', seen) }
  }, [on])
  useEffect(() => {
    if (!on) return
    const asking = tasks.filter((t) => t.waiting).length
    const mark = [asking ? `(${asking})` : '', ended === 'failed' ? '✗' : ended ? '✓' : ''].filter(Boolean).join(' ')
    document.title = mark ? `${mark} specdrop` : 'specdrop'
  }, [on, tasks, ended])
  return tasks
}

// center of the header: one click to any task an agent is working on (profile → quick access bar)
function QuickAccess({ tasks }: { tasks: Active[] }) {
  return (
    <div className="quick" aria-label="In-progress tasks">
      {tasks.length ? tasks.map((t) => {
        // the agent's estimate fills the pill from the left
        const pct = typeof t.progress === 'number' ? t.progress : null
        return (
          <a key={t.id} href={`/t/${t.id}`} className={[t.waiting && 'waiting', pct != null && 'pct'].filter(Boolean).join(' ') || undefined} aria-current={location.pathname === `/t/${t.id}` ? 'page' : undefined}
            style={pct == null ? undefined : { '--pct': `${pct}%` } as CSSProperties}
            title={`${t.title || 'Untitled task'}${pct == null ? '' : ` · ${pct}% done`}${t.waiting ? ' — the agent asks you something' : ''}`}>
            <span className={`status status-${t.waiting ? 'waiting' : 'in_progress'}`} aria-hidden /><span>{t.title || 'Untitled task'}</span>
            {pct != null && <span className="quick-pct">{pct}%</span>}
            {!!t.waiting && <span className="quick-ask">asks you</span>}
          </a>
        )
      }) : <span className="muted">nothing in progress</span>}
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

type Hit = { id: string; title: string; sub: string | null; type: 'project' | 'task' | 'template' | 'note' | 'brainstorm'; status?: string | null; recent?: number }
const hitUrl = (h: Hit) => (h.type === 'project' ? `/p/${h.id}` : h.type === 'template' ? `/templates/${h.id}` : h.type === 'note' ? `/notes/${h.id}` : `/t/${h.id}`)

// projects, templates and notes have no status: a folder / a dashed page / a page fills the dot column
function HitIcon({ type, archived }: { type: 'project' | 'template' | 'note'; archived: boolean }) {
  const label = archived ? `archived ${type}` : type
  return (
    <svg className={archived ? 'hit-icon archived' : 'hit-icon'} viewBox="0 0 16 16" role="img" aria-label={label}>
      <title>{label}</title>
      {type === 'project'
        ? <path d="M1.5 3.5h4.5l1.5 1.5h7v8.5h-13z" />
        : <><rect x="3" y="1.5" width="10" height="13" rx="1" strokeDasharray={type === 'template' ? '2.2 1.6' : undefined} /><path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" /></>}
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
        <input autoFocus placeholder="search projects, tasks, templates, notes…" value={q} onChange={(e) => setQ(e.target.value)}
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
            <span className="hit-status">{h.type === 'task' || h.type === 'brainstorm'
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
