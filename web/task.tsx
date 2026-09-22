import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { InputEditor } from './editor.tsx'
import { DiagramView } from './diagram.tsx'
import { api, aiPrompt, copy, createTask, fmtDate, taskLink } from './api.ts'
import { CopyButton, ErrorPage, Logo, Status } from './ui.tsx'

type Item = { id: number; kind: string; data: any; created_at: string }
type Run = { id: string; status: string; summary: string; created_at: string; finished_at: string | null; items: Item[] }
type Task = { id: string; title: string; status: string; input: unknown[] }

const STATUSES = ['draft', 'ready', 'in_progress', 'done', 'failed']

// template: same editor for /templates/:id — no status, sharing or output
export function TaskPage({ id, template = false }: { id: string; template?: boolean }) {
  const [task, setTask] = useState<Task | null>(null)
  const [runs, setRuns] = useState<Run[]>([])
  const [admin, setAdmin] = useState(false)
  const [error, setError] = useState<{ status?: number; message: string } | null>(null)
  const loaded = useRef(false)
  const [save, setSave] = useState<'saved' | 'saving' | 'error'>('saved')
  const pending = useRef<Partial<Task>>({})
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    let alive = true
    const load = () => api<{ task: Task; runs: Run[]; admin: boolean }>(`/api/tasks/${id}`).then((d) => {
      if (!alive) return
      loaded.current = true
      setRuns(d.runs)
      setAdmin(d.admin)
      // keep local edits; only status comes from the server after first load
      setTask((t) => (t ? { ...t, status: d.task.status } : d.task))
    }).catch((e) => { if (alive && !loaded.current) setError(e) }) // later poll failures: keep showing the page
    load()
    const t = template ? undefined : setInterval(() => !document.hidden && load(), 5000)
    return () => { alive = false; clearInterval(t) }
  }, [id, template])

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (Object.keys(pending.current).length) e.preventDefault() }
    addEventListener('beforeunload', warn)
    return () => removeEventListener('beforeunload', warn)
  }, [])

  const patch = (p: Partial<Task>, delay = 700) => {
    // the editor owns its document; keeping input out of state avoids re-rendering outputs per keystroke
    if (!p.input) setTask((t) => (t ? { ...t, ...p } : t))
    pending.current = { ...pending.current, ...p }
    setSave('saving')
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      const body = pending.current
      pending.current = {}
      try { await api(`/api/tasks/${id}`, { method: 'PUT', body }); setSave('saved') } catch { pending.current = { ...body, ...pending.current }; setSave('error') }
    }, delay)
  }

  if (error) return <ErrorPage code={error.status === 404 ? 404 : 500} detail={error.status === 404 ? 'no such task' : error.message} />
  if (!task) return <main className="page"><p className="muted">Loading…</p></main>

  return (
    <main className="page">
      <nav className="topbar">
        <Logo href={admin ? '/' : undefined} />
        {template && <a href="/templates" className="eyebrow">← templates</a>}
        <span className="grow" />
        {admin && <span className={`save-state ${save}`}>{save === 'saving' ? 'saving…' : save === 'error' ? 'save failed' : 'saved'}</span>}
        {template
          ? <button className="primary" onClick={() => createTask(id)}>use template →</button>
          : <>
              <CopyButton label="copy link" text={taskLink(id)} />
              <CopyButton label="copy prompt for ai" text={aiPrompt(id)} primary />
            </>}
      </nav>

      {template && <p className="eyebrow template-tag">template · new tasks copy its title and blocks</p>}
      <header className="task-head">
        {admin
          ? <input className="title-input" placeholder={template ? 'Untitled template' : 'Untitled task'} value={task.title} onChange={(e) => patch({ title: e.target.value })} />
          : <h1>{task.title || 'Untitled task'}</h1>}
        {!template && (admin
          ? <select className="status-select" value={task.status} onChange={(e) => patch({ status: e.target.value }, 0)}>
              {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
            </select>
          : <Status value={task.status} />)}
      </header>

      <section>
        <p className="eyebrow section-label">input</p>
        <div className="editor-wrap">
          <InputEditor taskId={id} initial={task.input} editable={admin} onChange={(input) => patch({ input })} />
        </div>
        {admin && <p className="hint">type <kbd>/</kbd> for blocks — headings, checklists, code, images, files, diagrams, sketch</p>}
      </section>

      {!template && <section>
        <p className="eyebrow section-label">output</p>
        {runs.length === 0
          ? <div className="empty">
              no runs yet. give your agent this prompt:
              <pre onClick={() => copy(aiPrompt(id))}>{aiPrompt(id)}</pre>
            </div>
          : [...runs].reverse().map((r) => <RunView key={r.id} run={r} />)}
      </section>}
    </main>
  )
}

function RunView({ run }: { run: Run }) {
  return (
    <article className="run">
      <header>
        <span className="run-id">run {run.id.slice(0, 7)}</span>
        <Status value={run.status} />
        <span className="grow" />
        <span className="mono muted">{fmtDate(run.created_at)}{run.finished_at && ` → ${fmtDate(run.finished_at)}`}</span>
      </header>
      <div className="run-body">
        {run.summary && <p className="run-summary">{run.summary}</p>}
        {run.items.map((it) => <OutputItem key={it.id} item={it} />)}
      </div>
    </article>
  )
}

function OutputItem({ item: { kind, data, created_at } }: { item: Item }) {
  switch (kind) {
    case 'log':
      return <div className="log"><time>{new Date(created_at).toLocaleTimeString()}</time>{data.text}</div>
    case 'markdown':
      return <div className="md"><Markdown remarkPlugins={[remarkGfm]}>{String(data.text ?? '')}</Markdown></div>
    case 'link':
      return <a className="out-link" href={data.url} target="_blank" rel="noopener noreferrer">↗ {data.title || data.url}</a>
    case 'image':
      return (
        <figure className="out-image">
          <a href={data.url} target="_blank" rel="noopener noreferrer"><img src={data.url} alt={data.caption || data.name} /></a>
          {(data.caption || data.name) && <figcaption>{data.caption || data.name}</figcaption>}
        </figure>
      )
    case 'file':
      return <a className="out-file" href={data.url} download={data.name}>⤓ {data.name} <span className="muted">{data.size < 1024 ? `${data.size} B` : `${Math.round(data.size / 1024)} KB`}</span></a>
    case 'diagram':
      return <div className="out-diagram"><DiagramView value={data.diagram} /></div>
    case 'html':
      return (
        <details className="out-html" open>
          <summary>{data.title || 'HTML'}</summary>
          {/* no allow-same-origin: AI-written HTML can't touch this site's cookies or API */}
          <iframe sandbox="allow-scripts allow-popups" srcDoc={String(data.html ?? '')} title={data.title || 'HTML output'} />
        </details>
      )
    default:
      return null
  }
}
