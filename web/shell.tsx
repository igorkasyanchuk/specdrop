import { Fragment, createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api, installCommand } from './api.ts'
import { CopyButton, Logo, PasswordDialog, Popover, ProfileDialog, fullName, getTheme, getWidth, setTheme, setWidth, THEMES } from './ui.tsx'
import type { Theme, Width } from './ui.tsx'

export type Me = { id: string; email: string; first_name?: string; last_name?: string; admin: number } | null
export const MeContext = createContext<Me>(null)
export type Crumb = { label: string; href?: string }

// Page frame: logo + breadcrumbs, page actions, account menu, ⌘K search.
export function Shell({ crumbs = [], actions, children }: { crumbs?: Crumb[]; actions?: ReactNode; children: ReactNode }) {
  const me = useContext(MeContext)
  const [search, setSearch] = useState(false)
  const [dialog, setDialog] = useState<'password' | 'profile' | 'help' | null>(null)
  const [theme, pickTheme] = useState(getTheme)
  const [width, pickWidth] = useState(getWidth)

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
              <button onClick={() => setDialog('help')}>how to use specdrop</button>
              <button onClick={() => setDialog('profile')}>profile</button>
              <button onClick={() => setDialog('password')}>change password</button>
              <button onClick={async () => { await api('/api/logout', { method: 'POST' }); location.href = '/login' }}>log out</button>
            </Popover>
          </>
        )}
      </nav>
      {children}
      {search && <SearchPalette onClose={() => setSearch(false)} />}
      {me && dialog === 'password' && <PasswordDialog userId={me.id} title="change your password" onClose={() => setDialog(null)} />}
      {me && dialog === 'profile' && <ProfileDialog user={me} title="your profile" onSaved={() => location.reload()} onClose={() => setDialog(null)} />}
      {dialog === 'help' && <HelpDialog onClose={() => setDialog(null)} />}
    </main>
  )
}

export function HelpDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  const install = installCommand()
  return (
    <dialog ref={ref} className="confirm help" aria-label="How to use specdrop" onCancel={(e) => { e.preventDefault(); onClose() }}
      onClick={(e) => { if (e.target === ref.current) onClose() }}>
      <p className="confirm-title plain">how to use specdrop</p>
      <ol>
        <li><b>install the agent skill</b> once per machine, for Claude Code, Codex, Cursor and other Agent Skills tools:
          <pre>{install}</pre><CopyButton label="copy" text={install} /></li>
        <li><b>make a project</b> for each app, repo or client, then <b>+ new task</b> in it.</li>
        <li><b>write the spec</b> like you would for a colleague. <kbd>/</kbd> adds blocks (checklists, code, images, files, diagrams, sketches),{' '}
          <kbd>@</kbd> links another task, paste or drop screenshots and files, <b>● dictate</b> types what you say at the cursor (<b>⚙</b> picks the microphone and language).</li>
        <li><b>copy prompt for ai</b> (shown while the task is a draft) and paste it into your agent. It reads the spec from the link and posts
          logs, results, links, files and screenshots into <b>output</b>; the page updates by itself.</li>
        <li><b>review</b> the output. The spec locks while the agent works or when it is done: click <b>locked</b> to edit anyway.</li>
      </ol>
      <p className="confirm-body"><b>share</b> copies a read-only link (no posting back). Reuse specs with <b>templates</b> (⋯ in a project).{' '}
        <b>columns</b> puts input and output side by side for a task (drag the line between them to resize); theme and page width (up to full screen) live in this menu. <kbd>⌘K</kbd> searches everything.</p>
      <div className="confirm-actions"><button autoFocus onClick={onClose}>close</button></div>
    </dialog>
  )
}

type Hit = { id: string; title: string; sub: string | null; type: 'project' | 'task' | 'template' }
const hitUrl = (h: Hit) => (h.type === 'project' ? `/p/${h.id}` : h.type === 'template' ? `/templates/${h.id}` : `/t/${h.id}`)

export function SearchPalette({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [active, setActive] = useState(0)

  useEffect(() => { ref.current?.showModal() }, [])
  useEffect(() => {
    const t = setTimeout(() => api<Hit[]>(`/api/search?q=${encodeURIComponent(q)}`)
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
            <span className="hit-type">{h.type}</span>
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
