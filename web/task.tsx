import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { InputEditor } from './editor.tsx'
import { DiagramView, DiagramViewer } from './diagram.tsx'
import type { Diagram } from './diagram.tsx'
import { api, aiPrompt, copy, duration, fmtDate, fmtTime, shareLink } from './api.ts'
import { ConfirmDialog, CopyButton, ErrorBoundary, ErrorPage, Modal, SaveState, Status, TASK_ARCHIVE, getDebug, useAutosave, useLightbox, useVoice } from './ui.tsx'
import { Shell, visitTask } from './shell.tsx'

type Item = { id: number; kind: string; data: any; created_at: string }
type Run = {
  id: string; status: string; summary: string; created_at: string; finished_at: string | null; stale?: boolean
  agent?: string | null; model?: string | null; tokens?: number | null; cost?: number | null
  input_tokens?: number | null; output_tokens?: number | null; items: Item[]
}
type Task = { id: string; title: string; status: string; input: unknown[]; share_id?: string; snippet?: number | boolean }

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
  const [refresh, setRefresh] = useState(0) // bumped after an answer or "mark failed" to reload at once
  const [confirm, setConfirm] = useState<'archive' | 'rerun' | 'prompt' | null>(null)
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
      // unchanged output keeps its objects: no re-render (diagram layout, Markdown) every poll
      setRuns((old) => (JSON.stringify(old) === JSON.stringify(d.runs) ? old : d.runs))
      setOwner(d.owner)
      setProject(d.project)
      // keep local edits; only status comes from the server after first load
      setTask((t) => (t ? { ...t, status: d.task.status } : d.task))
    }).catch((e) => { if (alive && !loaded.current) setError(e) }) // later poll failures: keep showing the page
    load()
    const t = template ? undefined : setInterval(() => !document.hidden && load(), 5000)
    return () => { alive = false; clearInterval(t) }
  }, [id, template, share, refresh])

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
      {!template && <button className={`lock cols-toggle${cols ? ' on' : ''}`} aria-pressed={cols} onClick={() => saveSplit(-split || 50)}
        title={cols ? 'Input above output' : 'Input and output side by side (this task)'}>columns</button>}
      {!template && !share && getDebug() && <button className="lock" title="Debug mode (profile): what the agent receives" onClick={() => setConfirm('prompt')}>prompt</button>}
      {!template && task.share_id && <CopyButton label="share" title="Copy a read-only link: people see the spec and output, and can't post to it" text={shareLink(task.share_id)} />}
    </>}>
      {template && <p className="eyebrow template-tag">template · start tasks from it with + new task in a project
        {owner && <label className="check" title="Also offer it under /snippet in any task, to insert its blocks where the cursor is">
          <input type="checkbox" checked={!!task.snippet} onChange={(e) => patch({ snippet: e.target.checked }, 0)} /> snippet (insert with /snippet)
        </label>}</p>}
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
          ? <select className="status-select" value={task.status}
              onChange={(e) => (e.target.value === 'archived' ? setConfirm('archive') : patch({ status: e.target.value }, 0))}>
              {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
            </select>
          : <Status value={task.status} />)}
        {task.status === 'draft' && !template && !share && <CopyButton label="copy prompt for ai" text={aiPrompt(id)} primary />}
        {/* the agent reads "Previous runs" in the spec and picks up from there */}
        {owner && !template && ['done', 'failed'].includes(task.status) &&
          <button title="Copy the prompt for your agent again and set the task to ready" onClick={() => setConfirm('rerun')}>run again</button>}
      </header>
      {confirm === 'archive' && <ConfirmDialog plain title={`archive “${title}”?`} body={TASK_ARCHIVE} action="archive task"
        onConfirm={() => patch({ status: 'archived' }, 0)} onClose={() => setConfirm(null)} />}
      {/* the copy runs inside the confirm click: clipboard writes need one */}
      {confirm === 'rerun' && <ConfirmDialog plain title="run again?" action="copy prompt, set ready"
        body="Copies the prompt for your agent again and sets the task back to ready. The agent reads the previous runs and picks up from there."
        onConfirm={async () => { if (await copy(aiPrompt(id))) patch({ status: 'ready' }, 0) }} onClose={() => setConfirm(null)} />}

      {confirm === 'prompt' && <PromptDialog id={id} saved={state !== 'saving'} onClose={() => setConfirm(null)} />}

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
          : [...runs].reverse().map((r) => <RunView key={r.id} run={r} taskId={id} owner={owner && !share} onChange={() => setRefresh((n) => n + 1)} />)}
        {outputLightbox}
      </section>}
      </div>
    </Shell>
  )
}

// debug mode: the prompt the owner copies and the Markdown the skill then fetches, once pending edits are saved
function PromptDialog({ id, saved, onClose }: { id: string; saved: boolean; onClose: () => void }) {
  const [md, setMd] = useState<string | null>(null)
  const [error, setError] = useState('')
  const url = `${location.origin}/api/tasks/${id}/md`
  useEffect(() => {
    if (!saved) return
    let alive = true
    fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.statusText || `request failed (${r.status})`)))) // HTTP/2 has no statusText
      .then((t) => { if (alive) { setMd(t); setError('') } }, (e) => { if (alive) setError(e.message) })
    return () => { alive = false }
  }, [url, saved])
  return (
    <Modal className="confirm prompt-debug" label="What the agent receives" onClose={onClose}>
      <p className="confirm-title plain">what the agent receives</p>
      <p className="confirm-body">1. the prompt you copy; it loads the <a href="/skill/SKILL.md" target="_blank" rel="noopener noreferrer">specdrop skill</a></p>
      <pre>{aiPrompt(id)}</pre>
      <p className="confirm-body">2. the skill reads the task from <code>{url}</code></p>
      {error ? <p className="error">{error}</p> : <pre className="prompt-md">{md ?? 'loading…'}</pre>}
      <div className="confirm-actions">
        {md && <CopyButton label="copy markdown" text={md} />}
        <button className="primary" autoFocus onClick={onClose}>close</button>
      </div>
    </Modal>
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

function RunView({ run, taskId, owner, onChange }: { run: Run; taskId: string; owner: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState(false)
  const fail = () => {
    setBusy(true)
    api(`/api/tasks/${taskId}/runs/${run.id}`, { method: 'PATCH', body: { status: 'failed', summary: run.summary || 'No activity from the agent: marked failed' } })
      .then(onChange, () => {}).finally(() => setBusy(false)) // failed: the button comes back, try again
  }
  const tin = num(run.input_tokens), tout = num(run.output_tokens), cost = num(run.cost)
  const tokens = num(run.tokens) ?? (tin != null && tout != null ? tin + tout : null)
  const split = [tin != null && `${tin.toLocaleString()} in`, tout != null && `${tout.toLocaleString()} out`].filter(Boolean).join(' / ')
  const metrics = [
    str(run.agent), str(run.model), run.finished_at && duration(Date.parse(run.finished_at) - Date.parse(run.created_at)),
    tokens != null ? `${tokens.toLocaleString()} tokens${split && ` (${split})`}` : split, cost != null && `$${cost.toFixed(2)}`,
  ].filter(Boolean).join(' · ')
  return (
    <article className="run">
      <header>
        <span className="run-id">run {run.id.slice(0, 7)}</span>
        <Status value={run.stale ? 'stale' : run.status} />
        {run.stale && owner && <button disabled={busy} onClick={fail} title="No output from the agent for a while: it probably stopped">mark failed</button>}
        <span className="grow" />
        <span className="mono muted">{fmtDate(run.created_at)}{run.finished_at && ` → ${fmtDate(run.finished_at)}`}</span>
      </header>
      {metrics && <p className="run-metrics">{metrics}</p>}
      <div className="run-body">
        {run.summary && <p className="run-summary">{run.summary}</p>}
        {/* one malformed item (written by anyone with the link) must not take down the whole task page */}
        {/* links first: the PR, deploy or published artifact is what the reader came for */}
        {groupImages([...run.items.filter((it) => it.kind === 'link'), ...run.items.filter((it) => it.kind !== 'link')]).map((g) => {
          const items = g.map((it) => (
            <ErrorBoundary key={it.id} fallback={<div className="log muted">Couldn't render this {str(it.kind)} item.</div>}>
              {it.kind === 'question' ? <Question item={it} url={`/api/tasks/${taskId}/runs/${run.id}/items/${it.id}/answer`} owner={owner && !run.finished_at} onChange={onChange} /> : <OutputItem item={it} />}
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

// the agent asks, the task owner answers here while the run is open; the agent polls the run for data.answer
function Question({ item: { data }, url, owner, onChange }: { item: Item; url: string; owner: boolean; onChange: () => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const voice = useVoice((words) => setText((t) => (t && !/\s$/.test(t) ? `${t} ` : t) + words))
  const answered = data.answer != null
  return (
    <div className={`question${!answered && owner ? ' open' : ''}`}>
      <p className="question-q"><span className="eyebrow">agent asks</span>{str(data.text)}</p>
      {answered
        ? <p className="question-a"><span className="eyebrow">answer</span>{str(data.answer)}</p>
        : owner && (
          <form onSubmit={(e) => {
            e.preventDefault()
            if (!text.trim() || busy) return
            if (voice?.on) voice.toggle() // the form goes away once answered: don't leave the mic open
            setBusy(true)
            api(url, { method: 'POST', body: { text } }).then(() => { setText(''); onChange() }, (err) => setError(err.message)).finally(() => setBusy(false))
          }}>
            <textarea className="field" rows={3} aria-label="Your answer" placeholder="your answer — the agent picks it up within a minute"
              value={text} onChange={(e) => setText(e.target.value)} />
            <span className="row-actions">
              <button className="primary" disabled={!text.trim() || busy}>answer</button>
              {voice && <button type="button" className={voice.on ? 'dictating' : 'dictate-btn'} aria-pressed={voice.on} onClick={voice.toggle}
                title="Answer by voice: the words go into the box, then press answer">{voice.on ? '■ stop' : '● dictate'}</button>}
              {voice?.on && <span className="hint">listening…</span>}
            </span>
            {(error || voice?.error) && <span className="error">{error || voice?.error}</span>}
          </form>
        )}
    </div>
  )
}

// untrusted JSON: an object where text belongs would crash the whole page
const str = (v: unknown) => (v == null ? '' : String(v))
const num = (v: unknown) => (typeof v === 'number' ? v : null)

// click (or Enter) opens the diagram in read mode; the viewer is a sibling so its clicks can't reopen it
function OutputDiagram({ value }: { value: Diagram }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <div className="out-diagram" role="button" tabIndex={0} title="Open in read mode" onClick={() => setOpen(true)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(true) } }}>
        <DiagramView value={value} />
      </div>
      {open && <DiagramViewer value={value} onClose={() => setOpen(false)} />}
    </>
  )
}

function OutputItem({ item: { kind, data, created_at } }: { item: Item }) {
  switch (kind) {
    case 'log':
      return <div className="log"><time>{fmtTime(created_at)}</time>{str(data.text)}</div>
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
      return <OutputDiagram value={data.diagram} />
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
