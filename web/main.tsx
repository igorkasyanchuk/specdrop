import { StrictMode, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { TaskPage } from './task.tsx'
import { CopyButton, ErrorBoundary, ErrorPage, Logo, Status } from './ui.tsx'
import { api, fmtDate, taskLink } from './api.ts'
import './styles.css'

type Row = { id: string; title: string; status: string; updated_at: string }

function Home() {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [q, setQ] = useState('')

  useEffect(() => {
    const t = setTimeout(() => api<Row[]>(`/api/tasks?q=${encodeURIComponent(q)}`).then(setRows)
      .catch(() => { location.href = '/login' }), q ? 250 : 0)
    return () => clearTimeout(t)
  }, [q])

  const create = async () => {
    const { id } = await api<{ id: string }>('/api/tasks', { method: 'POST' })
    location.href = `/t/${id}`
  }
  const remove = async (r: Row) => {
    if (!confirm(`Delete "${r.title || 'Untitled task'}" and all its files? This cannot be undone.`)) return
    await api(`/api/tasks/${r.id}`, { method: 'DELETE' })
    setRows((rs) => rs!.filter((x) => x.id !== r.id))
  }
  const install = `curl -fsSL ${location.origin}/install.sh | sh`

  return (
    <main className="page">
      <nav className="topbar">
        <Logo href="/" />
        <span className="eyebrow">specs for ai agents</span>
        <span className="grow" />
        <button onClick={async () => { await api('/api/logout', { method: 'POST' }); location.href = '/login' }}>log out</button>
      </nav>
      <header className="task-head">
        <h1>tasks</h1>
        <button className="primary" onClick={create}>+ new task</button>
      </header>
      <div className="search-wrap">
        <input className="search" placeholder="grep tasks…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {rows === null ? <p className="muted">Loading…</p> : rows.length === 0 ? <p className="empty">no tasks yet — hit “new task”.</p> : (
        <ul className="task-list">
          {rows.map((r) => (
            <li key={r.id}>
              <a href={`/t/${r.id}`} className="task-title">{r.title || <span className="muted">Untitled task</span>}</a>
              <Status value={r.status} />
              <span className="mono muted when">{fmtDate(r.updated_at)}</span>
              <span className="actions">
                <CopyButton label="copy link" text={taskLink(r.id)} />
                <button onClick={() => remove(r)}>delete</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <section className="install">
        <p className="eyebrow section-label">install the agent skill</p>
        <pre>{install}</pre>
        <p className="hint">Installs into <code>~/.claude/skills/specdrop</code>. <a href="/skill/SKILL.md" target="_blank">View SKILL.md</a> <CopyButton label="copy" text={install} /></p>
      </section>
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
  const task = location.pathname.match(/^\/t\/([\w-]+)/)
  if (task) return <TaskPage id={task[1]} />
  if (location.pathname === '/login') return <Login />
  if (location.pathname === '/') return <Home />
  return <ErrorPage code={404} />
}

createRoot(document.getElementById('root')!).render(<StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>)
