import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { InputEditor } from './editor.tsx'
import { DiagramView } from './diagram.tsx'
import { api, aiPrompt, copy, fmtDate, taskLink } from './api.ts'
import { CopyButton, Status } from './ui.tsx'

type Item = { id: number; kind: string; data: any; created_at: string }
type Run = { id: string; status: string; summary: string; created_at: string; finished_at: string | null; items: Item[] }
type Task = { id: string; title: string; status: string; input: unknown[] }

const STATUSES = ['draft', 'ready', 'in_progress', 'done', 'failed']

export function TaskPage({ id }: { id: string }) {
  const [task, setTask] = useState<Task | null>(null)
  const [runs, setRuns] = useState<Run[]>([])
  const [admin, setAdmin] = useState(false)
  const [error, setError] = useState('')
  const [save, setSave] = useState<'saved' | 'saving' | 'error'>('saved')
  const pending = useRef<Partial<Task>>({})
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    let alive = true
    const load = () => api<{ task: Task; runs: Run[]; admin: boolean }>(`/api/tasks/${id}`).then((d) => {
      if (!alive) return
      setRuns(d.runs)
      setAdmin(d.admin)
      // keep local edits; only status comes from the server after first load
      setTask((t) => (t ? { ...t, status: d.task.status } : d.task))
    }).catch((e) => alive && setError(e.message))
    load()
    const t = setInterval(() => !document.hidden && load(), 5000)
    return () => { alive = false; clearInterval(t) }
  }, [id])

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

  if (error) return <main className="page"><p className="muted">{error}</p></main>
  if (!task) return <main className="page"><p className="muted">Loading…</p></main>

  return (
    <main className="page">
      <nav className="topbar">
        {admin ? <a href="/" className="eyebrow">← specdrop</a> : <span className="eyebrow">specdrop</span>}
        <span className="grow" />
        {admin && <span className={`save-state ${save}`}>{save === 'saving' ? 'Saving…' : save === 'error' ? 'Save failed' : 'Saved'}</span>}
        <CopyButton label="Copy link" text={taskLink(id)} />
        <CopyButton label="Copy prompt for AI" text={aiPrompt(id)} primary />
      </nav>

      <header className="task-head">
        {admin
          ? <input className="title-input" placeholder="Untitled task" value={task.title} onChange={(e) => patch({ title: e.target.value })} />
          : <h1>{task.title || 'Untitled task'}</h1>}
        {admin
          ? <select className="status-select" value={task.status} onChange={(e) => patch({ status: e.target.value }, 0)}>
              {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
            </select>
          : <Status value={task.status} />}
      </header>

      <section>
        <p className="eyebrow section-label">Input</p>
        <div className="editor-wrap">
          <InputEditor taskId={id} initial={task.input} editable={admin} onChange={(input) => patch({ input })} />
        </div>
        {admin && <p className="hint">Type <kbd>/</kbd> for blocks: headings, checklists, code, images, files, diagrams.</p>}
      </section>

      <section>
        <p className="eyebrow section-label">Output</p>
        {runs.length === 0
          ? <div className="empty">
              No runs yet. Give your AI agent this prompt:
              <pre onClick={() => copy(aiPrompt(id))}>{aiPrompt(id)}</pre>
            </div>
          : [...runs].reverse().map((r) => <RunView key={r.id} run={r} />)}
      </section>
    </main>
  )
}

function RunView({ run }: { run: Run }) {
  return (
    <article className="run">
      <header>
        <Status value={run.status} />
        <span className="mono muted">{fmtDate(run.created_at)}{run.finished_at && ` → ${fmtDate(run.finished_at)}`}</span>
      </header>
      {run.summary && <p className="run-summary">{run.summary}</p>}
      {run.items.map((it) => <OutputItem key={it.id} item={it} />)}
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
