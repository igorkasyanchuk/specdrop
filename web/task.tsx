import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { InputEditor } from './editor.tsx'
import { DiagramView, DiagramViewer } from './diagram.tsx'
import type { Diagram } from './diagram.tsx'
import { api, aiPrompt, copy, duplicateTask, duration, fmtDate, fmtTime, shareLink } from './api.ts'
import { ConfirmDialog, CopyButton, ErrorBoundary, ErrorPage, Modal, MoveDialog, Popover, STATUSES, SaveState, Status, TASK_ARCHIVE, getDebug, getMaximize, getNavAll, getSortByName, useAutosave, useLightbox, useVoice } from './ui.tsx'
import { Shell, visitTask } from './shell.tsx'
import { MindmapItem, Picks } from './mindmap.tsx'
import type { Pick } from './mindmap.tsx'

type Item = { id: number; kind: string; data: any; created_at: string }
type Run = {
  id: string; status: string; summary: string; created_at: string; finished_at: string | null; last_activity_at?: string | null; stale?: boolean
  agent?: string | null; model?: string | null; tokens?: number | null; cost?: number | null
  input_tokens?: number | null; output_tokens?: number | null; items: Item[]
}
type Task = {
  id: string; title: string; status: string; input: unknown[]; share_id?: string; note?: number; snippet?: number | boolean; brainstorm?: number; makes_tasks?: number | boolean
}
type Child = { id: string; title: string; status: string }
type Near = { id: string; title: string; project?: string } // project: another project's title (profile → across projects)
type Nav = { prev: Near; next: Near } | null
const elsewhere = (n: Near) => (n.project != null ? ` (${n.project || 'Untitled project'})` : '')

// an agent is on it, finished, or the task is archived: editing the spec needs an explicit unlock (also stops a stale tab overwriting it)
const LOCKED = ['in_progress', 'done', 'archived']
const LIVE = ['in_progress', 'waiting'] // a run the agent is still on
// input | output side by side, remembered per task with the input's share of the width (drag the line between them);
// negative while stacked, so the width survives turning columns off and on
// ponytail: per browser (localStorage), like the theme; a tasks column if it should follow you across devices
const COLS = (id: string) => `specdrop:cols:${id}`
// the order of each run's items (logs, write-ups, comments): oldest or newest first, per project (per browser, like the filters)
const ORDER = (projectId: string) => `specdrop:order:${projectId}`
const clampSplit = (n: number) => Math.round(Math.min(80, Math.max(20, n)))
const gridColumns = (n: number) => `minmax(0, ${n}fr) 40px minmax(0, ${100 - n}fr)`
const writeSplit = (id: string, n: number) => { try { localStorage.setItem(COLS(id), String(n)) } catch {} }
const readSplit = (id: string) => {
  try {
    const n = Number(localStorage.getItem(COLS(id)))
    return !n ? 0 : n === 1 ? 50 : Math.sign(n) * clampSplit(Math.abs(n)) // '1': saved before the splitter
  } catch { return 0 }
}

// template: same editor for /templates/:id and /notes/:id — no status or output. share: read-only /s/:id view (of a task,
// brainstorm or note)
export function TaskPage({ id, template = false, share = false }: { id: string; template?: boolean; share?: boolean }) {
  const [task, setTask] = useState<Task | null>(null)
  const [runs, setRuns] = useState<Run[]>([])
  const [owner, setOwner] = useState(false)
  const [project, setProject] = useState<{ id: string; title: string } | null>(null)
  const [children, setChildren] = useState<Child[]>([]) // tasks created from this one (owner only)
  const [nav, setNav] = useState<Nav>(null) // ← / →: the project's drafts and in-progress tasks (owner only)
  const [labels, setLabels] = useState<string[]>([]) // owner only, like the project's labels offered to pick from
  const [known, setKnown] = useState<string[]>([])
  const [error, setError] = useState<{ status?: number; message: string } | null>(null)
  const [unlockedFor, setUnlockedFor] = useState<string | null>(null) // unlock holds for one status only
  const [split, setSplit] = useState(() => readSplit(id)) // ≤ 0: input above output
  const [newest, setNewest] = useState(false)
  const [refresh, setRefresh] = useState(0) // bumped after an answer or "mark failed" to reload at once
  const [confirm, setConfirm] = useState<'archive' | 'rerun' | 'prompt' | 'promote' | 'move' | null>(null)
  const [copying, setCopying] = useState(false)
  const [picks, setPicks] = useState<Map<string, Pick>>(() => new Map())
  const pickCtx = useMemo(() => ({
    has: (k: string) => picks.has(k),
    toggle: (k: string, p: Pick) => setPicks((m) => { const n = new Map(m); if (!n.delete(k)) n.set(k, p); return n }),
  }), [picks])
  // a pick whose item is gone (deleted here or in another tab) would fail the create
  useEffect(() => {
    const ids = new Set(runs.flatMap((r) => r.items.map((i) => i.id)))
    setPicks((m) => ([...m.values()].every((p) => ids.has(p.item)) ? m : new Map([...m].filter(([, p]) => ids.has(p.item)))))
  }, [runs])
  const cols = split > 0
  const loaded = useRef(false)
  const was = useRef<string | null>(null) // the status the last poll saw
  const { save, state } = useAutosave(`/api/tasks/${id}`)
  const [inputPics, inputLightbox] = useLightbox('[data-content-type="image"] img')
  const [outputPics, outputLightbox] = useLightbox('.out-image img')

  useEffect(() => {
    let alive = true
    const load = () => api<{ task: Task; runs: Run[]; owner: boolean; project: typeof project; children?: Child[]; nav?: Nav; labels?: string[]; project_labels?: string[] }>(share ? `/api/share/${id}` : `/api/tasks/${id}${getNavAll() ? `?nav=all${getSortByName() ? '&sort=name' : ''}` : ''}`).then((d) => {
      if (!alive) return
      // profile → maximize output: the first run starting while you look (draft / ready → in progress) makes the output wide, once
      // ponytail: seen by polling an open page only; a task that starts while no tab shows it keeps its layout
      if (d.owner && !template && getMaximize() && (was.current === 'draft' || was.current === 'ready') && d.task.status === 'in_progress' && d.runs.length === 1) {
        setSplit(clampSplit(0))
        writeSplit(id, clampSplit(0))
      }
      was.current = d.task.status
      // labels change on this page: a later poll (maybe sent before a change landed) must not put an older list back
      if (!loaded.current) setLabels(Array.isArray(d.labels) ? d.labels : [])
      loaded.current = true
      // unchanged output keeps its objects: no re-render (diagram layout, Markdown) every poll
      setRuns((old) => (JSON.stringify(old) === JSON.stringify(d.runs) ? old : d.runs))
      setOwner(d.owner)
      setProject(d.project)
      setChildren(Array.isArray(d.children) ? d.children : [])
      setNav(d.nav ?? null)
      setKnown(Array.isArray(d.project_labels) ? d.project_labels : [])
      // keep local edits; only status comes from the server after first load
      setTask((t) => (t ? { ...t, status: d.task.status } : d.task))
    }).catch((e) => { if (alive && !loaded.current) setError(e) }) // later poll failures: keep showing the page
    load()
    const t = template ? undefined : setInterval(() => !document.hidden && load(), 5000)
    return () => { alive = false; clearInterval(t) }
  }, [id, template, share, refresh])

  useEffect(() => { if (owner && !template && !share) visitTask(id) }, [owner, id, template, share])
  // the project is known to its owner only; others get the default and a toggle that isn't kept
  useEffect(() => { if (project) try { setNewest(localStorage.getItem(ORDER(project.id)) === 'desc') } catch {} }, [project?.id])
  const flipOrder = () => {
    setNewest(!newest)
    if (project) try { localStorage.setItem(ORDER(project.id), newest ? 'asc' : 'desc') } catch {}
  }

  const patch = (p: Partial<Task>, delay?: number) => {
    // the editor owns its document; keeping input out of state avoids re-rendering outputs per keystroke
    if (!p.input) setTask((t) => (t ? { ...t, ...p } : t))
    save(p, delay)
  }

  if (error) return <ErrorPage code={error.status === 404 ? 404 : 500} detail={error.status === 404 ? 'no such task' : error.message} />
  if (!task) return <Shell><p className="muted">Loading…</p></Shell>

  // a note's share page: no status, output or columns, like its own page
  const page = template || !!task.note
  const lockable = owner && !template && LOCKED.includes(task.status)
  const unlocked = unlockedFor === task.status
  const editable = owner && (!lockable || unlocked)
  const saveSplit = (n: number) => {
    setSplit(n)
    writeSplit(id, n)
  }
  const sideBySide = cols && !page
  const brainstorm = !!task.brainstorm && !template
  const makesTasks = !!task.makes_tasks && !task.brainstorm
  const note = !!task.note // the row says, whichever URL opened it
  // the owner reworks a brainstorm's output: edit or delete items, pick them (and mind map nodes) for a new task
  const rework = brainstorm && owner && !share
  const noun = note ? 'note' : template ? 'template' : brainstorm ? 'brainstorm' : 'task'
  const title = task.title || `Untitled ${noun}`
  const duplicate = () => { setCopying(true); duplicateTask(id).catch(() => setCopying(false)) }
  // the spec alone as a .md file (repo docs, other tools): no API section, no write keys
  const mdFile = `${title.replace(/[\\/:*?"<>|]+/g, '_')}.md`
  const crumbs = template
    ? note && project ? [{ label: project.title || 'Untitled project', href: `/p/${project.id}#notes` }, { label: title }] : [{ label: `${noun}s`, href: `/${noun}s` }, { label: title }]
    : project ? [{ label: project.title || 'Untitled project', href: `/p/${project.id}${brainstorm ? '#brainstorms' : ''}` }, { label: title }] : []
  return (
    <Shell crumbs={crumbs} title={crumbs.length ? undefined : title} keys={owner && !template && !share ? { c: () => copy(aiPrompt(id)) } : undefined} actions={<>
      {owner && <SaveState state={state} />}
      {!page && <button className={`lock cols-toggle${cols ? ' on' : ''}`} aria-pressed={cols} aria-label="columns" onClick={() => saveSplit(-split || 50)}
        title={cols ? 'Columns: input above output' : 'Columns: input and output side by side (this task)'}><ColumnsIcon /></button>}
      {!share && <Popover label="⋯" title="More">
        {lockable && <button onClick={() => setUnlockedFor(unlocked ? null : task.status)}
          title={unlocked ? 'Lock the spec again' : `The spec is locked while the task is ${task.status.replace('_', ' ')}`}>{unlocked ? 'lock spec' : 'unlock spec'}</button>}
        <a href={`/api/tasks/${id}/md?plain=1`} download={mdFile} title="The spec alone, for repo docs or other tools">download .md</a>
        {owner && !template && <button disabled={copying} onClick={duplicate} title="A new draft with this spec and its files, without the runs">duplicate</button>}
        {owner && !template && !note && project && <button onClick={() => setConfirm('move')} title="Into another of your projects, with its runs, files and labels">move to…</button>}
        {(!template || note) && task.share_id && <CopyButton label="copy share link" text={shareLink(task.share_id)}
          title={note ? 'A read-only link: people see the note, and can’t change it' : 'A read-only link: people see the spec and output, and can’t post to it'} />}
        {/* an agent reads it when it starts: past the draft, switching it changes nothing */}
        {owner && !task.brainstorm && !note && (template || task.status === 'draft') && <label className="check" title="The agent splits the spec into draft tasks in this project instead of doing the work">
          <input type="checkbox" checked={makesTasks} onChange={(e) => patch({ makes_tasks: e.target.checked }, 0)} /> creates tasks
        </label>}
        {!template && getDebug() && <button className="menu-sep" title="Debug mode (profile): what the agent receives" onClick={() => setConfirm('prompt')}>prompt</button>}
      </Popover>}
    </>}>
      {template && !note && <p className="eyebrow template-tag">template · start tasks from it with + new task in a project
        {owner && <label className="check" title="Also offer it under /snippet in any task, to insert its blocks where the cursor is">
          <input type="checkbox" checked={!!task.snippet} onChange={(e) => patch({ snippet: e.target.checked }, 0)} /> snippet (insert with /snippet)
        </label>}</p>}
      {brainstorm && <p className="eyebrow template-tag">brainstorm · your agent posts ideas, mockups and mind maps as output{owner && !share &&
        ': edit them, delete what you don’t like, pick the rest and create tasks'}</p>}
      {makesTasks && !template && <p className="eyebrow template-tag">creates tasks · your agent splits this spec into draft tasks in this project instead of doing the work</p>}
      <header className="task-head">
        {editable
          ? <input className="title-input" placeholder={`Untitled ${noun}`} value={task.title} onChange={(e) => patch({ title: e.target.value })} />
          : <h1>{title}</h1>}
        {/* the server sends none for a done or archived task; this hides them as soon as the owner picks that status */}
        {nav && !['done', 'archived'].includes(task.status) && <span className="task-nav">
          {(['prev', 'next'] as const).map((k) => (
            <a key={k} className="btn" href={`/t/${nav[k].id}`} aria-label={`${k === 'prev' ? 'previous' : 'next'}: ${nav[k].title || 'Untitled'}${elsewhere(nav[k])}`}
              title={`${k === 'prev' ? 'previous' : 'next'} draft or in-progress: ${nav[k].title || 'Untitled'}${elsewhere(nav[k])}`}>{k === 'prev' ? '←' : '→'}</a>
          ))}
        </span>}
        {!page && (owner
          ? <select className="status-select" aria-label="Status" value={task.status}
              onChange={(e) => (e.target.value === 'archived' ? setConfirm('archive') : patch({ status: e.target.value }, 0))}>
              {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
            </select>
          : <Status value={task.status} />)}
        {task.status === 'draft' && !template && !share && <CopyButton label="copy prompt for ai" text={aiPrompt(id)} primary />}
        {/* the agent reads "Previous runs" in the spec and picks up from there */}
        {owner && !template && ['done', 'failed'].includes(task.status) &&
          <button title="Copy the prompt for your agent again and set the task to ready" onClick={() => setConfirm('rerun')}>run again</button>}
      </header>
      {owner && !template && !share && project && <Labels id={id} value={labels} known={known}
        onChange={(ls) => { setLabels(ls); setKnown((k) => [...new Set([...k, ...ls])].sort((a, b) => a.localeCompare(b))) }} />}
      {/* crumbs, ← / → and the labels to pick from are the new project's; a reload could drop an edit still saving */}
      {confirm === 'move' && project && <MoveDialog id={id} from={project.id} onMoved={() => setRefresh((n) => n + 1)} onClose={() => setConfirm(null)} />}
      {confirm === 'archive' && <ConfirmDialog plain title={`archive “${title}”?`} body={TASK_ARCHIVE} action="archive task"
        onConfirm={() => patch({ status: 'archived' }, 0)} onClose={() => setConfirm(null)} />}
      {/* the copy runs inside the confirm click: clipboard writes need one */}
      {confirm === 'rerun' && <ConfirmDialog plain title="run again?" action="copy prompt, set ready"
        body="Copies the prompt for your agent again and sets the task back to ready. The agent reads the previous runs and picks up from there."
        onConfirm={async () => { if (await copy(aiPrompt(id))) patch({ status: 'ready' }, 0) }} onClose={() => setConfirm(null)} />}

      {confirm === 'prompt' && <PromptDialog id={id} saved={state !== 'saving'} onClose={() => setConfirm(null)} />}
      {confirm === 'promote' && <PromoteDialog id={id} picks={[...picks.values()]} onDone={() => setPicks(new Map())} onClose={() => setConfirm(null)} />}

      <div className={sideBySide ? 'task-cols' : undefined} style={sideBySide ? { gridTemplateColumns: gridColumns(split) } : undefined}>
      <section>
        <p className="eyebrow section-label"><span>input{lockable && !unlocked && <span className="muted" title="unlock spec in the ⋯ menu to edit it"> · locked</span>}</span></p>
        {/* big images show as a capped preview (styles.css); a click opens the full one in the viewer */}
        <div className="editor-wrap" onClick={inputPics}>
          <InputEditor taskId={id} initial={task.input} editable={editable} onChange={(input) => patch({ input })} />
        </div>
        {editable && <SlashHint />}
        {inputLightbox}
      </section>

      {sideBySide && <Splitter value={split} onDone={saveSplit} />}
      {!page && <section onClick={outputPics}>
        <p className="eyebrow section-label">output
          {runs.length > 0 && <button className={`order-toggle${newest ? ' on' : ''}`} aria-pressed={newest} aria-label="Newest first"
            title={newest ? 'Newest first in each run: click for oldest first' : 'Oldest first in each run: click for newest first'} onClick={flipOrder}><OrderIcon /></button>}
        </p>
        {children.length > 0 && <div className="made-tasks">
          <p className="eyebrow">created from this {noun} · {children.length}</p>
          <ul>{children.map((k) => <li key={k.id}><a href={`/t/${k.id}`}>{str(k.title) || 'Untitled task'}</a><Status value={str(k.status)} /></li>)}</ul>
        </div>}
        <Picks.Provider value={rework ? pickCtx : null}>
        {runs.length === 0
          ? <div className="empty">no runs yet{!share && task.status === 'draft' && ' — copy the prompt for ai above and give it to your agent'}</div>
          : [...runs].reverse().map((r) => <RunView key={r.id} run={r} taskId={id} shareId={share ? id : task.share_id} owner={owner && !share} rework={rework}
            newest={newest} onChange={() => setRefresh((n) => n + 1)} />)}
        </Picks.Provider>
        {outputLightbox}
      </section>}
      </div>
      {rework && picks.size > 0 && (
        <div className="picks-bar" role="region" aria-label="Picked for a task">
          <span>{picks.size} picked</span>
          <button className="primary" onClick={() => setConfirm('promote')}>create task</button>
          <button onClick={() => setPicks(new Map())}>clear</button>
        </div>
      )}
    </Shell>
  )
}

// the owner's labels for this task: × takes one off; type a name and Enter (or pick one of the project's): a new name makes a new label
function Labels({ id, value, known, onChange }: { id: string; value: string[]; known: string[]; onChange: (labels: string[]) => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false) // one change at a time: each sends the whole list, built from the last answer
  const has = (n: string) => value.some((v) => v.toLowerCase() === n.trim().toLowerCase())
  const set = (next: string[]) => {
    setBusy(true)
    return api<{ labels: string[] }>(`/api/tasks/${id}`, { method: 'PUT', body: { labels: next } })
      .then((r) => { setError(''); onChange(r.labels ?? next) }, (e) => setError(e.message)).finally(() => setBusy(false))
  }
  // while a change is saving, a pick stays in the box for Enter
  const add = (n: string) => { if (busy) return setText(n); setText(''); if (n.trim() && !has(n)) void set([...value, n.trim()]) }
  const offer = known.filter((k) => !has(k))
  return (
    <div className="labels">
      {value.map((l) => <span key={l} className="label">{l}<button aria-label={`remove label ${l}`} title="Remove this label" disabled={busy}
        onClick={() => set(value.filter((v) => v !== l))}>×</button></span>)}
      {value.length < 20 && <input className="label-input" list={`labels-${id}`} aria-label="Add a label" placeholder="+ label" maxLength={40} value={text}
        onChange={(e) => {
          // picked from the list, not typed (browsers report a replacement, or no input type): add it at once
          const type = (e.nativeEvent as InputEvent).inputType
          if ((!type || type === 'insertReplacementText') && offer.includes(e.target.value)) add(e.target.value)
          else setText(e.target.value)
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(text) } else if (e.key === 'Escape') setText('') }} />}
      <datalist id={`labels-${id}`}>{offer.map((k) => <option key={k} value={k} />)}</datalist>
      {error && <span className="error">{error}</span>}
    </div>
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

// lines getting shorter, an arrow down the side: which end the latest log is at
const OrderIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
    <path d="M2 4h7M2 8h5M2 12h3M12.5 3v10M10 10.5l2.5 2.5 2.5-2.5" />
  </svg>
)

const ColumnsIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" /><path d="M8 2.5v11" />
  </svg>
)

function RunView({ run, taskId, shareId, owner, rework = false, newest = false, onChange }: {
  run: Run; taskId: string; shareId?: string; owner: boolean; rework?: boolean; newest?: boolean; onChange: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [commenting, setCommenting] = useState(false)
  const draft = useRef('') // Esc or cancel closes the dialog, not the comment: it's there when it opens again
  const live = LIVE.includes(run.status)
  const running = owner && live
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
  const md = runMarkdown(run, taskId, shareId)
  return (
    <article className="run">
      <header>
        <span className="run-id">run {run.id.slice(0, 7)}</span>
        <Status value={run.stale ? 'stale' : run.status} />
        {live && <RunClock run={run} />}
        {run.stale && owner && <button disabled={busy} onClick={fail} title="No output from the agent for a while: it probably stopped">mark failed</button>}
        {running && <button onClick={() => setCommenting(true)} title="Add something while the agent works: it gets it with its next update">add comment</button>}
        <span className="grow" />
        {live && <Progress run={run} />}
        <span className="mono muted">{fmtDate(run.created_at)}{run.finished_at && ` → ${fmtDate(run.finished_at)}`}</span>
        {md && <Popover label="⋯" title="Run actions">
          <CopyButton label="copy md" title="Summary, links and write-ups as Markdown (for a PR description or Slack)" text={md} />
        </Popover>}
      </header>
      {metrics && <p className="run-metrics">{metrics}</p>}
      <div className="run-body">
        {run.summary && <p className="run-summary">{run.summary}</p>}
        {/* one malformed item (written by anyone with the link) must not take down the whole task page */}
        {/* links first: the PR, deploy or published artifact is what the reader came for */}
        {/* newest: the rest in reverse, links still first */}
        {groupImages([...run.items.filter((it) => it.kind === 'link'), ...(newest ? [...run.items].reverse() : run.items).filter((it) => it.kind !== 'link')]).map((g) => {
          const url = (it: Item) => `/api/tasks/${taskId}/runs/${run.id}/items/${it.id}`
          const items = g.map((it) => (
            <ErrorBoundary key={it.id} fallback={<div className="log muted">Couldn't render this {str(it.kind)} item.</div>}>
              {it.kind === 'question' ? <Question item={it} url={`${url(it)}/answer`} owner={owner && !run.finished_at} onChange={onChange} />
                : <ItemTools item={it} url={url(it)} on={rework && it.kind !== 'log'} onChange={onChange}>
                  {it.kind === 'mindmap' ? <MindmapItem id={it.id} data={it.data} url={url(it)} taskId={taskId} owner={rework} /> : <OutputItem item={it} live={live} />}
                </ItemTools>}
            </ErrorBoundary>
          ))
          return g[0].kind === 'image' ? <div key={g[0].id} className="out-grid">{items}</div> : items
        })}
      </div>
      {/* stays if the run ends while typing: the server's 409 says so instead of dropping the text */}
      {owner && commenting && <Modal className="confirm comment-dialog" label="Comment to the agent" onClose={() => setCommenting(false)}>
        <p className="confirm-title plain">comment to the agent</p>
        <Reply url={`/api/tasks/${taskId}/runs/${run.id}/comments`} label="Your comment" action="send" draft={draft}
          placeholder="add to the spec, change course… the agent gets it with its next update" onCancel={() => setCommenting(false)}
          onDone={() => { draft.current = ''; setCommenting(false); onChange() }} />
      </Modal>}
    </article>
  )
}

// the agent's latest estimate for a live run, on the right of its header: its log lines start with one ("40% · …");
// each comment of yours since takes 5 off (more work for the agent), down to 0, like the quick access bar
function Progress({ run }: { run: Run }) {
  const line = run.items.findLast((it) => it.kind === 'log' && /^\s*\d{1,3}\s*%/.test(str(it.data?.text)))
  if (!line) return null
  const text = str(line.data.text)
  const comments = run.items.filter((it) => it.kind === 'comment' && it.id > line.id).length
  const pct = Math.max(0, Math.min(100, parseInt(text)) - 5 * comments)
  return (
    <span className="progress" role="progressbar" aria-label="progress" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} title={text}>
      <span className="progress-bar"><span style={{ width: `${pct}%` }} /></span>{pct}%
    </span>
  )
}

// a live run: how long it has run and since the agent's last word; amber once it is quiet for 15 minutes (stale at 60)
const QUIET_MS = 15 * 60e3
function RunClock({ run }: { run: Run }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const ago = (iso: string) => Math.max(0, now - Date.parse(iso))
  const quiet = ago(str(run.last_activity_at) || run.created_at)
  return (
    <span className={`run-clock${run.status === 'in_progress' && quiet > QUIET_MS ? ' idle' : ''}`}>
      running {duration(ago(run.created_at))} · last update {duration(quiet)} ago
    </span>
  )
}

// a run as Markdown for a PR description or Slack: summary, links and write-ups; images and files as links, no logs.
// The task id is a write key, so this task's links go through its share id (like the share page)
function runMarkdown(run: Run, taskId: string, shareId?: string) {
  const abs = (u: unknown) => (str(u).startsWith('/') ? `${location.origin}${str(u)}` : str(u))
  const link = (label: unknown, url: unknown) => `[${str(label).replace(/[[\]]/g, '\\$&') || abs(url)}](${abs(url)})`
  const items = run.items.filter((it) => it.kind === 'link').map((it) => `- ${link(it.data?.title, it.data?.url)}`)
  const parts = [str(run.summary), items.join('\n')]
  for (const { kind, data } of run.items) {
    if (kind === 'markdown') parts.push(str(data?.text))
    else if (['image', 'video', 'file'].includes(kind)) parts.push(link(data?.caption || data?.name || kind, data?.url))
  }
  const md = parts.map((p) => p.trim()).filter(Boolean).join('\n\n')
  return shareId && shareId !== taskId ? md.replaceAll(`/t/${taskId}`, `/s/${shareId}`).replaceAll(taskId, shareId) : md
}

// what a pick is called in the picks list and the new task's default title
const itemLabel = ({ kind, data }: Item) =>
  str(data?.title || data?.caption || data?.name || (kind === 'mindmap' && data?.root?.label) || str(data?.text).split('\n').find((l) => l.trim())?.replace(/^\s*(#+|>|[-*](\s+\[[ xX]\])?|\d+\.)\s*/, '') || kind).slice(0, 120)

// a brainstorm's output, for its owner: pick an item for a new task, edit a write-up, delete what didn't work out
function ItemTools({ item, url, on, onChange, children }: { item: Item; url: string; on: boolean; onChange: () => void; children: ReactNode }) {
  const picks = useContext(Picks)
  const [confirm, setConfirm] = useState(false)
  const [text, setText] = useState<string | null>(null) // editing a markdown item
  const [error, setError] = useState('')
  if (!on || !picks) return children
  const key = String(item.id)
  const save = (e: FormEvent) => {
    e.preventDefault()
    api(url, { method: 'PUT', body: { text } }).then(() => { setText(null); setError(''); onChange() }, (err) => setError(err.message))
  }
  return (
    <div className="bs-item">
      <div className="bs-tools">
        <label className="check" title="Pick for a new task"><input type="checkbox" checked={picks.has(key)} onChange={() => picks.toggle(key, { item: item.id, label: itemLabel(item) })} /> pick</label>
        {item.kind === 'markdown' && text == null && <button onClick={() => setText(str(item.data.text))}>edit</button>}
        <button onClick={() => setConfirm(true)}>delete</button>
      </div>
      {text != null
        ? <form className="md-edit" onSubmit={save}>
            <textarea className="field mono-field" rows={Math.min(24, text.split('\n').length + 2)} aria-label="Markdown" value={text} onChange={(e) => setText(e.target.value)} />
            <span className="row-actions"><button className="primary">save</button><button type="button" onClick={() => setText(null)}>cancel</button></span>
            {error && <p className="error">{error}</p>}
          </form>
        : children}
      {confirm && <ConfirmDialog title={`delete this ${item.kind === 'mindmap' ? 'mind map' : item.kind}?`} action="delete"
        body="It goes from this brainstorm for good. Tasks already created from it keep their copy."
        onConfirm={async () => { await api(url, { method: 'DELETE' }); onChange() }}
        onClose={() => setConfirm(false)} />}
    </div>
  )
}

// picks → one new draft task in this project (the server copies the content and links back to the brainstorm)
function PromoteDialog({ id, picks, onDone, onClose }: { id: string; picks: Pick[]; onDone: () => void; onClose: () => void }) {
  const [title, setTitle] = useState(() => picks.find((p) => p.label)?.label ?? '')
  const [made, setMade] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const create = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const r = await api<{ id: string }>(`/api/tasks/${id}/promote`, { method: 'POST', body: { title, picks: picks.map(({ item, node }) => ({ item, node })) } })
      setMade(r.id)
      onDone()
    } catch (err) { setError((err as Error).message) }
    setBusy(false)
  }
  return (
    <Modal label="Create task" onClose={onClose}>
      {made ? <>
        <p className="confirm-title plain">task created</p>
        <p className="confirm-body">A draft in this project with what you picked and a link back to this brainstorm.</p>
        <div className="confirm-actions"><button autoFocus onClick={onClose}>stay here</button><a className="btn primary" href={`/t/${made}`}>open task →</a></div>
      </> : <form onSubmit={create}>
        <p className="confirm-title plain">create a task from {picks.length} pick{picks.length === 1 ? '' : 's'}</p>
        <ul className="pick-list">{picks.map((p) => <li key={`${p.item}:${p.node ?? ''}`}>{p.label || 'untitled'}</li>)}</ul>
        <input className="field" autoFocus aria-label="Task title" placeholder="task title" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
        {error && <p className="error">{error}</p>}
        <div className="confirm-actions"><button type="button" onClick={onClose}>cancel</button><button className="primary" disabled={busy}>{busy ? 'creating…' : 'create task'}</button></div>
      </form>}
    </Modal>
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
  const answered = data.answer != null
  const options = Array.isArray(data.options) ? data.options.map(str).filter(Boolean) : []
  return (
    <div className={`question${!answered && owner ? ' open' : ''}`}>
      <p className="question-q"><span className="eyebrow">agent asks</span>{str(data.text)}</p>
      {answered
        ? <p className="question-a"><span className="eyebrow">answer</span>{str(data.answer)}</p>
        : owner
          ? <Reply url={url} label="Your answer" action="answer" options={options} placeholder="your answer — the agent picks it up within a minute" onDone={onChange} />
          : !!options.length && <p className="muted">options: {options.join(' · ')}</p>}
    </div>
  )
}

// the owner writes to a running agent: a question's answer (or one of its options), or a comment
function Reply({ url, label, action, placeholder, options = [], onDone, onCancel, draft }: {
  url: string; label: string; action: string; placeholder: string; options?: string[]; onDone: () => void; onCancel?: () => void; draft?: { current: string }
}) {
  const [text, setText] = useState(draft?.current ?? '')
  useEffect(() => { if (draft) draft.current = text }, [draft, text])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const voice = useVoice((words) => setText((t) => (t && !/\s$/.test(t) ? `${t} ` : t) + words))
  const send = (value: string) => {
    if (!value.trim() || busy) return
    if (voice?.on) voice.toggle() // the form goes away once sent: don't leave the mic open
    setBusy(true)
    api(url, { method: 'POST', body: { text: value } }).then(() => { setText(''); onDone() }, (err) => setError(err.message)).finally(() => setBusy(false))
  }
  return (
    <form className="reply" onSubmit={(e) => { e.preventDefault(); send(text) }}>
      {!!options.length && <span className="row-actions">{options.map((o, i) => (
        <button key={i} type="button" disabled={busy} onClick={() => send(o)}>{o}</button>
      ))}</span>}
      <textarea className="field" rows={3} aria-label={label} placeholder={placeholder} autoFocus={!!onCancel}
        value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(text) } }} />
      <span className="row-actions">
        <button className="primary" disabled={!text.trim() || busy} title={`${action[0].toUpperCase()}${action.slice(1)} (⌘↵)`}>{action}</button>
        {voice && <button type="button" className={voice.on ? 'dictating' : 'dictate-btn'} aria-pressed={voice.on} onClick={voice.toggle}
          aria-keyshortcuts="Meta+Shift+D Control+Shift+D" title={`Dictate (⌘⇧D): the words go into the box, then press ${action}`}>{voice.on ? '■ stop' : '● dictate'}</button>}
        {onCancel && <button type="button" onClick={onCancel}>cancel</button>}
        {voice?.on && <span className="hint">listening…</span>}
      </span>
      {(error || voice?.error) && <span className="error">{error || voice?.error}</span>}
    </form>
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

function OutputItem({ item: { kind, data, created_at }, live }: { item: Item; live: boolean }) {
  switch (kind) {
    case 'log':
      return <div className="log"><time>{fmtTime(created_at)}</time>{str(data.text)}</div>
    case 'markdown':
      return <div className="md"><Markdown remarkPlugins={[remarkGfm]}>{str(data.text)}</Markdown></div>
    case 'comment':
      return (
        <div className="question comment">
          <p className="question-q"><span className="eyebrow">comment · {data.seen_at ? 'the agent has it'
            : live ? 'the agent gets it with its next update' : 'the run ended first: the next run reads it'}</span>{str(data.text)}</p>
        </div>
      )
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
