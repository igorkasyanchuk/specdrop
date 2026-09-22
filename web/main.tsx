import { StrictMode, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { TaskPage } from './task.tsx'
import { ConfirmDialog, CopyButton, ErrorBoundary, ErrorPage, Logo, Status } from './ui.tsx'
import { api, createTask, fmtDate, taskLink } from './api.ts'
import './styles.css'

type Row = { id: string; title: string; status: string; updated_at: string }

function TemplateMenu() {
  const [open, setOpen] = useState(false)
  const [templates, setTemplates] = useState<Row[] | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    api<Row[]>('/api/templates').then(setTemplates)
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    addEventListener('pointerdown', outside)
    addEventListener('keydown', esc)
    return () => { removeEventListener('pointerdown', outside); removeEventListener('keydown', esc) }
  }, [open])
  return (
    <div className="menu" ref={ref}>
      <button aria-label="More options" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>⋯</button>
      {open && (
        <div className="menu-pop" role="menu">
          <p className="menu-head">create from template</p>
          {templates === null ? <p className="menu-note">loading…</p>
            : templates.length === 0 ? <p className="menu-note">no templates yet</p>
            : templates.map((t) => <button key={t.id} role="menuitem" onClick={() => createTask(t.id)}>{t.title || 'Untitled template'}</button>)}
          <a href="/templates" role="menuitem">manage templates →</a>
        </div>
      )}
    </div>
  )
}

// Task list (/) and template list (/templates): same page, different collection.
function List({ templates = false }: { templates?: boolean }) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [q, setQ] = useState('')
  const noun = templates ? 'template' : 'task'
  const href = (id: string) => (templates ? `/templates/${id}` : `/t/${id}`)

  useEffect(() => {
    const t = setTimeout(() => api<Row[]>(`/api/${noun}s?q=${encodeURIComponent(q)}`).then(setRows)
      .catch(() => { location.href = '/login' }), q ? 250 : 0)
    return () => clearTimeout(t)
  }, [q, noun])

  const create = async () => {
    if (!templates) return createTask()
    const { id } = await api<{ id: string }>('/api/templates', { method: 'POST' })
    location.href = href(id)
  }
  const [deleting, setDeleting] = useState<Row | null>(null)
  const remove = async (r: Row) => {
    await api(`/api/tasks/${r.id}`, { method: 'DELETE' })
    setRows((rs) => rs!.filter((x) => x.id !== r.id))
  }
  const install = `curl -fsSL ${location.origin}/install.sh | sh`

  return (
    <main className="page">
      <nav className="topbar">
        <Logo href="/" />
        {templates ? <a href="/" className="eyebrow">← tasks</a> : <span className="eyebrow">specs for ai agents</span>}
        <span className="grow" />
        {!templates && <a href="/templates" className="eyebrow">templates</a>}
        <button onClick={async () => { await api('/api/logout', { method: 'POST' }); location.href = '/login' }}>log out</button>
      </nav>
      <header className="task-head">
        <h1>{noun}s</h1>
        <button className="primary" onClick={create}>+ new {noun}</button>
        {!templates && <TemplateMenu />}
      </header>
      <div className="search-wrap">
        <input className="search" placeholder={`grep ${noun}s…`} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {rows === null ? <p className="muted">Loading…</p> : rows.length === 0 ? (
        <p className="empty">{templates
          ? 'no templates yet — create one with the blocks you reuse (checklists, sections, diagrams).'
          : 'no tasks yet — hit “new task”.'}</p>
      ) : (
        <ul className="task-list">
          {rows.map((r) => (
            <li key={r.id}>
              <a href={href(r.id)} className="task-title">{r.title || <span className="muted">Untitled {noun}</span>}</a>
              {!templates && <Status value={r.status} />}
              <span className="mono muted when">{fmtDate(r.updated_at)}</span>
              <span className="actions">
                {templates
                  ? <button onClick={() => createTask(r.id)}>use</button>
                  : <CopyButton label="copy link" text={taskLink(r.id)} />}
                <button onClick={() => setDeleting(r)}>delete</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {deleting && (
        <ConfirmDialog
          title={`delete “${deleting.title || `Untitled ${noun}`}”?`}
          body={`Its blocks and uploaded files are removed for good.${templates ? ' Tasks already created from it keep their copy.' : ' The shared link stops working.'}`}
          action={`delete ${noun}`}
          onConfirm={() => remove(deleting)}
          onClose={() => setDeleting(null)} />
      )}
      {!templates && (
        <section className="install">
          <p className="eyebrow section-label">install the agent skill</p>
          <pre>{install}</pre>
          <p className="hint">Installs into <code>~/.claude/skills/specdrop</code>. <a href="/skill/SKILL.md" target="_blank">View SKILL.md</a> <CopyButton label="copy" text={install} /></p>
        </section>
      )}
    </main>
  )
}

function Login() {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    try { await api('/api/login', { method: 'POST', body: { password } }); location.href = '/' } catch (err) { setError((err as Error).message) }
  }
  return (
    <main className="page login">
      <Logo />
      <p>admin login</p>
      <form onSubmit={submit}>
        <input type="password" autoFocus placeholder="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="primary" type="submit">log in</button>
      </form>
      {error && <p className="error">{error}</p>}
    </main>
  )
}

function App() {
  const p = location.pathname
  const task = p.match(/^\/t\/([\w-]+)$/)
  if (task) return <TaskPage id={task[1]} />
  const template = p.match(/^\/templates\/([\w-]+)$/)
  if (template) return <TaskPage id={template[1]} template />
  if (p === '/templates') return <List templates />
  if (p === '/login') return <Login />
  if (p === '/') return <List />
  return <ErrorPage code={404} />
}

createRoot(document.getElementById('root')!).render(<StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>)
