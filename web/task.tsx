import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { InputEditor } from './editor.tsx'
import { DiagramView } from './diagram.tsx'
import { api, aiPrompt, fmtDate, shareLink } from './api.ts'
import { CopyButton, ErrorBoundary, ErrorPage, SaveState, Status, useAutosave, useLightbox } from './ui.tsx'
import { Shell, visitTask } from './shell.tsx'

type Item = { id: number; kind: string; data: any; created_at: string }
type Run = { id: string; status: string; summary: string; created_at: string; finished_at: string | null; items: Item[] }
type Task = { id: string; title: string; status: string; input: unknown[]; share_id?: string }

const STATUSES = ['draft', 'ready', 'in_progress', 'done', 'failed', 'archived']
// an agent is on it, finished, or the task is archived: editing the spec needs an explicit unlock (also stops a stale tab overwriting it)
const LOCKED = ['in_progress', 'done', 'archived']
// input | output side by side, remembered per task with the input's share of the width (drag the line between them);
// negative while stacked, so the width survives turning columns off and on
// ponytail: per browser (localStorage), like the theme; a tasks column if it should follow you across devices
const COLS = (id: string) => `specdrop:cols:${id}`
const clampSplit = (n: number) => Math.round(Math.min(80, Math.max(20, n)))
const gridColumns = (n: number) => `minmax(0, ${n}fr) 40px minmax(0, ${100 - n}fr)`
const readSplit = (id: string) => {
  try {
    const n = Number(localStorage.getItem(COLS(id)))
    return !n ? 0 : n === 1 ? 50 : Math.sign(n) * clampSplit(Math.abs(n)) // '1': saved before the splitter
  } catch { return 0 }
}

// template: same editor for /templates/:id — no status, sharing or output. share: read-only /s/:id view
export function TaskPage({ id, template = false, share = false }: { id: string; template?: boolean; share?: boolean }) {
  const [task, setTask] = useState<Task | null>(null)
  const [runs, setRuns] = useState<Run[]>([])
  const [owner, setOwner] = useState(false)
  const [project, setProject] = useState<{ id: string; title: string } | null>(null)
  const [error, setError] = useState<{ status?: number; message: string } | null>(null)
  const [unlockedFor, setUnlockedFor] = useState<string | null>(null) // unlock holds for one status only
  const [split, setSplit] = useState(() => readSplit(id)) // ≤ 0: input above output
  const cols = split > 0
  const loaded = useRef(false)
  const { save, state } = useAutosave(`/api/tasks/${id}`)
  const [inputPics, inputLightbox] = useLightbox('[data-content-type="image"] img')
  const [outputPics, outputLightbox] = useLightbox('.out-image img')

  useEffect(() => {
    let alive = true
    const load = () => api<{ task: Task; runs: Run[]; owner: boolean; project: typeof project }>(share ? `/api/share/${id}` : `/api/tasks/${id}`).then((d) => {
      if (!alive) return
      loaded.current = true
      setRuns(d.runs)
      setOwner(d.owner)
      setProject(d.project)
      // keep local edits; only status comes from the server after first load
      setTask((t) => (t ? { ...t, status: d.task.status } : d.task))
    }).catch((e) => { if (alive && !loaded.current) setError(e) }) // later poll failures: keep showing the page
    load()
    const t = template ? undefined : setInterval(() => !document.hidden && load(), 5000)
    return () => { alive = false; clearInterval(t) }
  }, [id, template, share])

  useEffect(() => { if (owner && !template && !share) visitTask(id) }, [owner, id, template, share])

  const patch = (p: Partial<Task>, delay?: number) => {
    // the editor owns its document; keeping input out of state avoids re-rendering outputs per keystroke
    if (!p.input) setTask((t) => (t ? { ...t, ...p } : t))
    save(p, delay)
  }

  if (error) return <ErrorPage code={error.status === 404 ? 404 : 500} detail={error.status === 404 ? 'no such task' : error.message} />
  if (!task) return <Shell><p className="muted">Loading…</p></Shell>

  const lockable = owner && !template && LOCKED.includes(task.status)
  const unlocked = unlockedFor === task.status
  const editable = owner && (!lockable || unlocked)
  const saveSplit = (n: number) => {
    setSplit(n)
    try { localStorage.setItem(COLS(id), String(n)) } catch {}
  }
  const sideBySide = cols && !template
  const title = task.title || (template ? 'Untitled template' : 'Untitled task')
  const crumbs = template
    ? [{ label: 'templates', href: '/templates' }, { label: title }]
    : project ? [{ label: project.title || 'Untitled project', href: `/p/${project.id}` }, { label: title }] : []
  return (
    <Shell crumbs={crumbs} actions={<>
      {owner && <SaveState state={state} />}
      {!template && <button className={`lock${cols ? ' on' : ''}`} aria-pressed={cols} onClick={() => saveSplit(-split || 50)}
        title={cols ? 'Input above output' : 'Input and output side by side (this task)'}>columns</button>}
      {!template && task.share_id && <CopyButton label="share" title="Copy a read-only link: people see the spec and output, and can't post to it" text={shareLink(task.share_id)} />}
    </>}>
      {template && <p className="eyebrow template-tag">template · start tasks from it with + new task in a project</p>}
      <header className="task-head">
        {editable
          ? <input className="title-input" placeholder={template ? 'Untitled template' : 'Untitled task'} value={task.title} onChange={(e) => patch({ title: e.target.value })} />
          : <h1>{title}</h1>}
        {lockable && (
          <button className={`lock${unlocked ? ' on' : ''}`} aria-pressed={unlocked} onClick={() => setUnlockedFor(unlocked ? null : task.status)}
            title={unlocked ? 'Lock the spec again' : `Spec is locked while the task is ${task.status.replace('_', ' ')}. Click to edit`}>
            <LockIcon open={unlocked} />{unlocked ? 'editing' : 'locked'}
          </button>
        )}
        {!template && (owner
          ? <select className="status-select" value={task.status} onChange={(e) => patch({ status: e.target.value }, 0)}>
              {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
            </select>
          : <Status value={task.status} />)}
        {task.status === 'draft' && !template && !share && <CopyButton label="copy prompt for ai" text={aiPrompt(id)} primary />}
      </header>

      <div className={sideBySide ? 'task-cols' : undefined} style={sideBySide ? { gridTemplateColumns: gridColumns(split) } : undefined}>
      <section>
        <p className="eyebrow section-label">input</p>
        {/* big images show as a capped preview (styles.css); a click opens the full one in the viewer */}
        <div className="editor-wrap" onClick={inputPics}>
          <InputEditor taskId={id} initial={task.input} editable={editable} onChange={(input) => patch({ input })} />
        </div>
        {editable && <SlashHint />}
        {inputLightbox}
      </section>

      {sideBySide && <Splitter value={split} onDone={saveSplit} />}
      {!template && <section onClick={outputPics}>
        <p className="eyebrow section-label">output</p>
        {runs.length === 0
          ? <div className="empty">no runs yet{!share && task.status === 'draft' && ' — copy the prompt for ai above and give it to your agent'}</div>
          : [...runs].reverse().map((r) => <RunView key={r.id} run={r} />)}
        {outputLightbox}
      </section>}
      </div>
    </Shell>
  )
}

// dismissed once for every task and template (per browser), like the theme
const HINT = 'specdrop:slash-hint'
function SlashHint() {
  const [shown, setShown] = useState(() => { try { return localStorage.getItem(HINT) !== 'hidden' } catch { return true } })
  if (!shown) return null
  return (
    <p className="hint slash-hint">
      <span>type <kbd>/</kbd> for blocks — headings, checklists, code, images, files, diagrams, sketch; <kbd>@</kbd> to link another task</span>
      <button className="x" aria-label="Hide this tip" title="Hide this tip (all tasks)"
        onClick={() => { try { localStorage.setItem(HINT, 'hidden') } catch {} setShown(false) }}>×</button>
    </p>
  )
}

// the line between input and output: drag it, or focus it and use ←/→; double-click evens it out
// while dragging only the grid's style changes: re-rendering the editor and outputs per move would jank
function Splitter({ value, onDone }: { value: number; onDone: (n: number) => void }) {
  const drag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const grid = e.currentTarget.parentElement!
    const box = grid.getBoundingClientRect()
    let last = value
    const move = (m: PointerEvent) => { last = clampSplit(((m.clientX - box.left) / box.width) * 100); grid.style.gridTemplateColumns = gridColumns(last) }
    const up = () => {
      for (const t of ['pointerup', 'pointercancel'] as const) removeEventListener(t, up)
      removeEventListener('pointermove', move)
      document.body.classList.remove('resizing')
      onDone(last)
    }
    e.preventDefault()
    document.body.classList.add('resizing')
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', up)
  }
  return (
    <div className="splitter" role="separator" aria-orientation="vertical" aria-label="Resize input and output" tabIndex={0}
      aria-valuenow={value} aria-valuemin={20} aria-valuemax={80} title="Drag to resize · double-click to even out"
      onPointerDown={drag} onDoubleClick={() => onDone(50)}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowLeft' ? -5 : e.key === 'ArrowRight' ? 5 : 0
        if (step) { e.preventDefault(); onDone(clampSplit(value + step)) }
      }} />
  )
}

const LockIcon = ({ open }: { open: boolean }) => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
    <rect x="3" y="7" width="10" height="7" rx="1.5" />
    <path d={open ? 'M5.5 7V4.5a2.5 2.5 0 0 1 4.9-.6' : 'M5.5 7V4.5a2.5 2.5 0 0 1 5 0V7'} />
  </svg>
)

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
        {/* one malformed item (written by anyone with the link) must not take down the whole task page */}
        {/* links first: the PR, deploy or published artifact is what the reader came for */}
        {groupImages([...run.items.filter((it) => it.kind === 'link'), ...run.items.filter((it) => it.kind !== 'link')]).map((g) => {
          const items = g.map((it) => (
            <ErrorBoundary key={it.id} fallback={<div className="log muted">Couldn't render this {str(it.kind)} item.</div>}>
              <OutputItem item={it} />
            </ErrorBoundary>
          ))
          return g[0].kind === 'image' ? <div key={g[0].id} className="out-grid">{items}</div> : items
        })}
      </div>
    </article>
  )
}

// images posted back to back share one thumbnail grid
function groupImages(items: Item[]) {
  const groups: Item[][] = []
  for (const it of items) {
    const last = groups.at(-1)
    if (it.kind === 'image' && last?.[0].kind === 'image') last.push(it)
    else groups.push([it])
  }
  return groups
}

// untrusted JSON: an object where text belongs would crash the whole page
const str = (v: unknown) => (v == null ? '' : String(v))

function OutputItem({ item: { kind, data, created_at } }: { item: Item }) {
  switch (kind) {
    case 'log':
      return <div className="log"><time>{new Date(created_at).toLocaleTimeString()}</time>{str(data.text)}</div>
    case 'markdown':
      return <div className="md"><Markdown remarkPlugins={[remarkGfm]}>{str(data.text)}</Markdown></div>
    case 'link':
      return <a className="out-link" href={data.url} target="_blank" rel="noopener noreferrer">↗ {str(data.title) || str(data.url)}</a>
    case 'image':
      return (
        <figure className="out-image">
          <a className="thumb" href={data.url} target="_blank" rel="noopener noreferrer"><img src={data.url} alt={str(data.caption) || str(data.name)} loading="lazy" /></a>
          {(data.caption || data.name) && <figcaption>{str(data.caption) || str(data.name)}</figcaption>}
        </figure>
      )
    case 'video':
      return (
        <figure className="out-video">
          <video src={data.url} controls preload="metadata" />
          {(data.caption || data.name) && <figcaption>{str(data.caption) || str(data.name)}</figcaption>}
        </figure>
      )
    case 'file':
      return <a className="out-file" href={data.url} download={str(data.name)}>⤓ {str(data.name)} <span className="muted">{data.size < 1024 ? `${data.size} B` : `${Math.round(data.size / 1024)} KB`}</span></a>
    case 'diagram':
      return <div className="out-diagram"><DiagramView value={data.diagram} /></div>
    case 'html':
      return (
        <details className="out-html" open>
          <summary>{str(data.title) || 'HTML'}</summary>
          {/* no allow-same-origin: AI-written HTML can't touch this site's cookies or API */}
          <iframe sandbox="allow-scripts allow-popups" srcDoc={str(data.html)} title={str(data.title) || 'HTML output'} />
        </details>
      )
    default:
      return null
  }
}
