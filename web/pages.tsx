import { Fragment, useContext, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { DATE_FORMATS, api, createTask, duplicateTask, duration, fmtDate, getDateFormat, installCommand, setDateFormat, taskLink, uploadTo } from './api.ts'
import type { DateFormat } from './api.ts'
import { MeContext, Shell } from './shell.tsx'
import {
  ConfirmDialog, CopyButton, ErrorPage, Logo, Modal, MoveDialog, PasswordDialog, PasswordForm, Popover, ProfileDialog, ProfileForm, STATUSES, SaveState, Status, THEMES,
  TokenPanel, TASK_ARCHIVE, canNotify, chime, fullName, getDebug, getMaximize, getNavAll, getNotify, getQuick, getQuickFill, getSortByName, getSound, getTheme, getWidth, getFontSize, notifyWorks,
  setDebug, setMaximize, setNavAll, setNotify, setQuick, setQuickFill, setSortByName, setSound, setTheme,
  setWidth, setFontSize, useAutosave, useTitle,
} from './ui.tsx'
import type { FontSize, Theme, Width } from './ui.tsx'

type Row = {
  id: string; title: string; status?: string; updated_at: string; description?: string; tasks?: number; archived?: number; snippet?: number; brainstorm?: number
  // project page: the last run and the spec's checklist ([checked, all])
  summary?: string | null; cost?: number | null; run_at?: string | null; finished_at?: string | null; checks?: [number, number] | null
  labels?: string[]
  // projects page: its icon, and how many of its tasks an agent is on (waiting: asking you)
  icon?: string; in_progress?: number; waiting?: number
  // a project's files tab
  url?: string; size?: number; mime?: string
}

// Debounced list loader with `q` search; `undefined` while loading, `null` when missing/forbidden.
function useList<T>(url: (q: string) => string, q: string) {
  const [data, setData] = useState<T | null | undefined>(undefined)
  useEffect(() => {
    const t = setTimeout(() => api<T>(url(q)).then(setData).catch(() => setData(null)), q ? 250 : 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])
  return [data, setData] as const
}

function Search({ q, setQ, noun }: { q: string; setQ: (q: string) => void; noun: string }) {
  return (
    <div className="search-wrap">
      <input className="search" placeholder={`grep ${noun}…`} value={q} onChange={(e) => setQ(e.target.value)} />
    </div>
  )
}

// lead: before the title (an icon); when: the updated date; download: the link saves a file under this name
function Rows({ rows, noun, href, lead, sub, meta, actions, when = true, download }: {
  rows: Row[]; noun: string; href: (r: Row) => string; lead?: (r: Row) => ReactNode; sub?: (r: Row) => ReactNode; meta?: (r: Row) => ReactNode
  actions?: (r: Row) => ReactNode; when?: boolean; download?: (r: Row) => string
}) {
  return (
    <ul className="task-list">
      {rows.map((r) => (
        <li key={r.id}>
          {lead?.(r)}
          <a href={href(r)} className="task-title" download={download?.(r)}>
            <span className="name">{r.title || <span className="muted">Untitled {noun}</span>}</span>
            {r.description && <span className="row-sub">{r.description}</span>}
            {sub?.(r)}
          </a>
          {meta?.(r)}
          {when && <span className="mono muted when">{fmtDate(r.updated_at)}</span>}
          {actions && <span className="actions">{actions(r)}</span>}
        </li>
      ))}
    </ul>
  )
}

// delete or archive a row after a confirmation; archiving loses nothing, so no red (unarchiving needs no confirmation)
function useConfirmRow(verb: 'delete' | 'archive', noun: string, body: string, run: (r: Row) => Promise<void>) {
  const [row, setRow] = useState<Row | null>(null)
  const dialog = row && (
    <ConfirmDialog plain={verb === 'archive'} title={`${verb} “${row.title || `Untitled ${noun}`}”?`} body={body} action={`${verb} ${noun}`}
      onConfirm={() => run(row)} onClose={() => setRow(null)} />
  )
  return [setRow, dialog] as const
}

const archive = (id: string, archived: boolean) => api(`/api/projects/${id}`, { method: 'PUT', body: { archived } })

const PROJECT_ARCHIVE = 'It moves to projects → archived. Its tasks, runs and files are kept and task links keep working.'

// ---------- / : projects, /archived : archived projects ----------
// the project's icon, else the first letter of its name
function ProjectIcon({ p, big }: { p: { title: string; icon?: string }; big?: boolean }) {
  const cls = `project-icon${big ? ' big' : ''}`
  return p.icon ? <img className={cls} src={p.icon} alt="" /> : <span className={`${cls} blank`} aria-hidden>{(p.title.trim()[0] ?? '·').toUpperCase()}</span>
}
// untitled ones last
const byTitle = (a: Row, b: Row) => Number(!a.title.trim()) - Number(!b.title.trim()) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })

export function Projects({ archived = false }: { archived?: boolean }) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useList<Row[]>(() => '/api/projects', '')
  const [byName, setByName] = useState(getSortByName)
  const filtered = rows?.filter((r) => !!r.archived === archived && `${r.title} ${r.description}`.toLowerCase().includes(q.toLowerCase()))
  const shown = byName ? filtered && [...filtered].sort(byTitle) : filtered
  const archivedCount = rows?.filter((r) => r.archived).length
  const create = async () => {
    const { id } = await api<{ id: string }>('/api/projects', { method: 'POST', body: {} })
    location.href = `/p/${id}/settings` // name and describe it first
  }
  const toggle = async (r: Row) => { await archive(r.id, !archived); setRows((rs) => rs!.map((x) => (x.id === r.id ? { ...x, archived: archived ? 0 : 1 } : x))) }
  const [askArchive, archiveDialog] = useConfirmRow('archive', 'project', PROJECT_ARCHIVE, toggle)
  return (
    <Shell crumbs={archived ? [{ label: 'archived projects' }] : []} title={archived ? undefined : 'projects'}>
      <header className="task-head">
        <h1>{archived ? 'archived projects' : 'projects'}</h1>
        {archived ? <a className="btn" href="/">← projects</a> : <>
          {!!archivedCount && <a className="btn" href="/archived">archived ({archivedCount})</a>}
          <button className="primary" onClick={create}>+ new project</button>
        </>}
      </header>
      {archived && <p className="hint">Archived projects keep all their tasks, runs and files; task links keep working.</p>}
      <div className="list-tools">
        <Search q={q} setQ={setQ} noun="projects" />
        <select aria-label="Sort projects" title="Sort projects (remembered in this browser)" value={byName ? 'name' : 'recent'}
          onChange={(e) => { const name = e.target.value === 'name'; setSortByName(name); setByName(name) }}>
          <option value="recent">recently updated</option>
          <option value="name">name A→Z</option>
        </select>
      </div>
      {rows === undefined ? <p className="muted">Loading…</p> : rows === null ? <p className="error">couldn’t load projects — reload to retry.</p> : !shown?.length ? (
        <p className="empty">{q ? 'nothing matches.' : archived ? 'no archived projects.' : 'no projects yet — a project groups the tasks of one app, repo or client.'}</p>
      ) : (
        <Rows rows={shown} noun="project" href={(r) => `/p/${r.id}`} when={false} lead={(r) => <ProjectIcon p={r} />}
          meta={(r) => <>
            {!!r.in_progress && <span className="running" title="Tasks and brainstorms an agent is working on">
              <span className="status status-in_progress">{r.in_progress} in progress</span>
              {!!r.waiting && <span className="status status-waiting">{r.waiting} ask{r.waiting === 1 ? 's' : ''} you</span>}
            </span>}
            <span className="mono muted count">{r.tasks} task{r.tasks === 1 ? '' : 's'}</span>
          </>}
          actions={(r) => (
            <Popover label="⋯" title={`Actions: ${r.title || 'Untitled project'}`}>
              <a href={`/p/${r.id}/settings`}>settings</a>
              <button onClick={() => (archived ? toggle(r) : askArchive(r))}>{archived ? 'unarchive' : 'archive'}</button>
            </Popover>
          )} />
      )}
      {archiveDialog}
      {/* once there is a project the setup lives in the docs (account menu → docs) */}
      {!archived && rows?.length === 0 && <InstallSkill />}
    </Shell>
  )
}

const SkillDirs = ({ install }: { install: string }) => (
  <p className="hint">
    Writes <code>SKILL.md</code> to <code>~/.claude/skills</code> (Claude Code reads only this one), <code>~/.agents/skills</code>{' '}
    (Codex and other Agent Skills tools) and, when Cursor is installed, <code>~/.cursor/skills</code>.{' '}
    <a href="/skill/SKILL.md" target="_blank">View SKILL.md</a> <CopyButton label="copy" text={install} />
  </p>
)

function InstallSkill() {
  const install = installCommand()
  return (
    <section className="install">
      <p className="eyebrow section-label">install the agent skill</p>
      <pre>{install}</pre>
      <SkillDirs install={install} />
    </section>
  )
}

// ---------- /p/:id : project ----------
type ProjectData = {
  project: {
    id: string; title: string; description: string; archived: number; agent_context: string; website?: string; github?: string; link?: string; auto_archive?: number
    icon?: string; share_id?: string | null
  }
  tasks: Row[]
  labels: Label[]
  notes?: Row[]
  files?: FileRow[]
}
type FileRow = { id: string; name: string; url: string; size: number; mime: string; created_at: string; updated_at: string }
type Label = { id: number; name: string; tasks: number }
// the project's links, labelled by what they point at: the host, or owner/repo for GitHub
// [field, settings label, button label, placeholder]
const LINK_FIELDS = [
  ['website', 'website', 'site', 'https://myapp.com — shown on the project page'],
  ['github', 'GitHub repo', 'github', 'https://github.com/me/app'],
  ['link', 'other link', 'link', 'https://… (docs, Figma, staging)'],
] as const
function linkLabel(key: string, url: string) {
  try {
    const u = new URL(url)
    return (key === 'github' && u.pathname.replace(/^\/+|\/+$/g, '')) || u.host.replace(/^www\./, '')
  } catch { return url }
}
function ProjectLinks({ project }: { project: ProjectData['project'] }) {
  const links = LINK_FIELDS.filter(([k]) => project[k])
  if (!links.length) return null
  return (
    <p className="project-links">
      {links.map(([k, label, short]) => (
        <a key={k} className="btn" href={project[k]} target="_blank" rel="noopener noreferrer" title={`${label}: ${project[k]}`}>
          <span className="muted">{short}</span> {linkLabel(k, project[k]!)} ↗
        </a>
      ))}
    </p>
  )
}
type RunStats = { runs: number; failed: number | null; avg_seconds: number | null; avg_tokens: number | null; cost: number | null }
type ProjectStats = RunStats & { done_week: number; agents: (RunStats & { agent: string; model: string })[] }

// one muted line under a task: checklist progress, the last run's cost and duration, then its summary (clipped by .row-sub)
function RunLine({ r }: { r: Row }) {
  const line = [
    r.checks && `☑ ${r.checks[0]}/${r.checks[1]}`,
    r.cost != null && money(r.cost),
    r.run_at && r.finished_at && duration(Date.parse(r.finished_at) - Date.parse(r.run_at)),
    r.summary,
  ].filter(Boolean).join(' · ')
  return line ? <span className="row-sub" title={r.summary || undefined}>{line}</span> : null
}

// status and label filters behind the funnel next to search, remembered per project; "all" leaves archived ones out, which
// have an entry of their own. Tabs: tasks | brainstorms | notes | files (#brainstorms, #notes, #files: back and a breadcrumb land on them)
const VIEWS = ['tasks', 'brainstorms', 'notes', 'files'] as const
type View = (typeof VIEWS)[number]
const FILTER = (id: string) => `specdrop:filter:${id}`
const LABEL = (id: string) => `specdrop:label:${id}`
const stored = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const remember = (k: string, v: string) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k) } catch {} }
const CHIPS = ['all', ...STATUSES]
const FilterIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden>
    <path d="M2 3h12l-4.5 5.5V13l-3 1.5v-6z" />
  </svg>
)
export function ProjectPage({ id }: { id: string }) {
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState(() => stored(FILTER(id)) ?? 'all')
  const pick = (f: string) => { setFilter(f); remember(FILTER(id), f) }
  const [labelPick, setLabelPick] = useState(() => stored(LABEL(id)) ?? '')
  const pickLabel = (l: string) => { setLabelPick(l); remember(LABEL(id), l) }
  const [newTask, setNewTask] = useState(false)
  const [view, setView] = useState(() => VIEWS.find((v) => location.hash === `#${v}`) ?? 'tasks')
  const ideas = view === 'brainstorms', notes = view === 'notes', files = view === 'files'
  const noun = ideas ? 'brainstorm' : notes ? 'note' : files ? 'file' : 'task'
  const [data, setData] = useList<ProjectData>((q) => `/api/projects/${id}?q=${encodeURIComponent(q)}`, q)
  const [askDelete, dialog] = useConfirmRow('delete', noun, 'Its blocks, runs and uploaded files are removed for good. The shared link stops working.',
    async (r) => { await api(`/api/tasks/${r.id}`, { method: 'DELETE' }); setData((d) => d && { ...d, tasks: d.tasks.filter((x) => x.id !== r.id) }) })
  const setStatus = async (r: Row, status: string) => {
    await api(`/api/tasks/${r.id}`, { method: 'PUT', body: { status } })
    setData((d) => d && { ...d, tasks: d.tasks.map((x) => (x.id === r.id ? { ...x, status } : x)) })
  }
  const [askArchive, archiveDialog] = useConfirmRow('archive', noun, TASK_ARCHIVE, (r) => setStatus(r, 'archived'))
  const [askDeleteNote, noteDialog] = useConfirmRow('delete', 'note', 'Its blocks and uploaded files are removed for good.',
    async (r) => { await api(`/api/tasks/${r.id}`, { method: 'DELETE' }); setData((d) => d && { ...d, notes: d.notes?.filter((x) => x.id !== r.id) }) })
  const [archivingDone, setArchivingDone] = useState(false)
  const archiveDone = async () => {
    await api(`/api/projects/${id}/archive-done`, { method: 'POST', body: { brainstorm: ideas } })
    setData((d) => d && { ...d, tasks: d.tasks.map((x) => (!!x.brainstorm === ideas && x.status === 'done' ? { ...x, status: 'archived' } : x)) })
  }
  const [busy, setBusy] = useState(false)
  const duplicate = (r: Row) => { setBusy(true); duplicateTask(r.id).catch(() => setBusy(false)) }
  const brainstorm = () => {
    setBusy(true)
    api<{ id: string }>(`/api/projects/${id}/tasks`, { method: 'POST', body: { brainstorm: true } })
      .then((r) => { location.href = `/t/${r.id}` }, () => setBusy(false))
  }
  const newNote = () => {
    setBusy(true)
    api<{ id: string }>('/api/notes', { method: 'POST', body: { project: id } }).then((r) => { location.href = `/notes/${r.id}` }, () => setBusy(false))
  }
  const tab = (v: View) => { setView(v); history.replaceState(null, '', v === 'tasks' ? location.pathname : `#${v}`) }
  // files tab: upload (button, or drop onto the list), rename, delete
  const picker = useRef<HTMLInputElement>(null)
  const [uploadError, setUploadError] = useState('')
  const [over, setOver] = useState(false)
  const [renaming, setRenaming] = useState<Row | null>(null)
  const [moving, setMoving] = useState<Row | null>(null)
  const upload = async (list: FileList | null) => {
    if (!list?.length || busy) return
    setBusy(true)
    setUploadError('')
    for (const f of [...list]) {
      try {
        const row = await uploadTo<FileRow>(`/api/projects/${id}/files`, f)
        setData((d) => d && { ...d, files: [row, ...(d.files ?? [])] })
      } catch (e) { setUploadError(`${f.name}: ${(e as Error).message}`) }
    }
    setBusy(false)
  }
  const [askDeleteFile, fileDialog] = useConfirmRow('delete', 'file', 'It is removed for good; links to it stop working.',
    async (r) => { await api(`/api/projects/${id}/files/${r.id}`, { method: 'DELETE' }); setData((d) => d && { ...d, files: d.files?.filter((x) => x.id !== r.id) }) })

  if (data === null) return <ErrorPage code={404} detail="no such project" />
  if (!data) return <Shell><p className="muted">Loading…</p></Shell>
  const { project } = data
  const mine = data.tasks.filter((t) => !!t.brainstorm === ideas)
  const shows = (f: string) => (t: Row) => (f === 'all' ? t.status !== 'archived' : t.status === f)
  // a remembered label that was deleted since filters nothing
  const label = data.labels?.some((l) => l.name === labelPick) ? labelPick : ''
  const tagged = (l: string) => (t: Row) => !l || !!t.labels?.includes(l)
  // each count: the rows the other filter leaves, with this value
  const count = (f: string) => mine.filter(tagged(label)).filter(shows(f)).length
  const countLabel = (l: string) => mine.filter(shows(filter)).filter(tagged(l)).length
  const tasks = mine.filter(shows(filter)).filter(tagged(label))
  const filtered = filter !== 'all' || !!label
  const live = (v: View) => (v === 'notes' ? data.notes?.length ?? 0 : v === 'files' ? data.files?.length ?? 0
    : data.tasks.filter((t) => !!t.brainstorm === (v === 'brainstorms') && t.status !== 'archived').length)
  // every done one, whatever the label filter: the server archives them all
  const done = mine.filter(shows('done')).length

  return (
    <Shell crumbs={[{ label: project.title || 'Untitled project' }]}
      keys={{ n: () => (files ? !busy && picker.current?.click() : notes ? !busy && newNote() : ideas ? !busy && brainstorm() : setNewTask(true)) }}>
      {!!project.archived && <p className="eyebrow template-tag">archived project · unarchive it in settings or on the archived page</p>}
      <header className="task-head">
        {project.icon && <ProjectIcon p={project} big />}
        <h1>{project.title || <span className="muted">Untitled project</span>}</h1>
        {files ? <>
          <button className="primary" disabled={busy} onClick={() => picker.current?.click()}>{busy ? 'uploading…' : '+ upload files'}</button>
          <input ref={picker} type="file" multiple hidden aria-label="Upload files" onChange={(e) => { void upload(e.target.files); e.target.value = '' }} />
        </> : notes ? <button className="primary" disabled={busy} onClick={newNote}>+ new note</button>
          : ideas ? <button className="primary" disabled={busy} onClick={brainstorm}>+ new brainstorm</button>
          : <button className="primary" onClick={() => setNewTask(true)}>+ new task</button>}
        <Popover label="⋯" title="Project actions">
          <a href={`/p/${id}/settings`}>settings</a>
          {project.share_id && <a href={`/pub/${project.share_id}`} target="_blank" rel="noopener noreferrer" title="Its notes and brainstorms, read-only, for anyone with the link">public page ↗</a>}
          {/* the server archives every done one; while a search narrows the list its count would be short */}
          {!q && !notes && !files && done > 0 && <button onClick={() => setArchivingDone(true)} title={`Archive every done ${noun} in this project`}>archive done {noun}s ({done})</button>}
        </Popover>
      </header>
      {project.description && <p className="description">{project.description}</p>}
      <ProjectLinks project={project} />
      <ProjectStatsView id={id} />
      <div className="tabs" role="tablist" aria-label="Tasks, brainstorms, notes or files">
        {VIEWS.map((v) => (
          <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'on' : ''} onClick={() => tab(v)}>
            {v} <span className="muted">{live(v)}</span>
          </button>
        ))}
      </div>
      <div className="list-tools">
        <Search q={q} setQ={setQ} noun={`${noun}s`} />
        {!notes && !files && !!mine.length && <Popover className={`filter${filtered ? ' active' : ''}`} title={`Filter by status: ${filter.replace('_', ' ')}${label ? `, label: ${label}` : ''}`}
          label={<><FilterIcon />{[filter !== 'all' && filter.replace('_', ' '), label && `#${label}`].filter(Boolean).join(' ')}</>}>
          <p className="menu-head">status</p>
          {CHIPS.filter((f) => f === 'all' || f === filter || count(f)).map((f) => (
            <button key={f} className={filter === f ? 'picked' : ''} aria-pressed={filter === f} onClick={() => pick(f)}>
              {f.replace('_', ' ')} <span className="muted">{count(f)}</span>
            </button>
          ))}
          {data.labels?.some((l) => l.name === label || countLabel(l.name)) && <>
            <p className="menu-head">labels</p>
            <button className={label ? '' : 'picked'} aria-pressed={!label} onClick={() => pickLabel('')}>any label</button>
            {data.labels.filter((l) => l.name === label || countLabel(l.name)).map((l) => (
              <button key={l.id} className={label === l.name ? 'picked' : ''} aria-pressed={label === l.name} onClick={() => pickLabel(l.name)}>
                #{l.name} <span className="muted">{countLabel(l.name)}</span>
              </button>
            ))}
          </>}
        </Popover>}
      </div>
      {files ? (
        <div className={`drop-zone${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); void upload(e.dataTransfer.files) }}>
          {uploadError && <p className="error">{uploadError}</p>}
          {!data.files?.length ? <p className="empty">{q ? 'nothing matches.' : 'no files yet — drop files here or hit “upload files”: designs, docs, exports for this project. Anyone with a file’s link can open it; agents don’t see the list.'}</p> : (
            <Rows rows={data.files.map((f) => ({ ...f, title: f.name, updated_at: f.created_at }))} noun="file" href={(r) => r.url!} download={(r) => r.title}
              lead={(r) => (r.mime?.startsWith('image/') ? <img className="file-thumb" src={r.url} alt="" loading="lazy" />
                : <span className="file-ext" aria-hidden>{r.title.includes('.') ? r.title.split('.').pop()!.slice(0, 4) : 'file'}</span>)}
              sub={(r) => <span className="row-sub">{bytes(r.size ?? 0)}{r.mime && ` · ${r.mime}`}</span>}
              actions={(r) => (
                <Popover label="⋯" title={`Actions: ${r.title}`}>
                  <CopyButton label="copy link" text={`${location.origin}${r.url}`} title="Anyone with this link can open the file" />
                  <button onClick={() => setRenaming(r)}>rename</button>
                  <button data-key="d" onClick={() => askDeleteFile(r)}>delete</button>
                </Popover>
              )} />
          )}
        </div>
      ) : notes ? !data.notes?.length ? <p className="empty">{q ? 'nothing matches.' : 'no notes yet — links, commands and decisions for this project. Only you see them, unless you share one; agents never do.'}</p> : (
        <Rows rows={data.notes} noun="note" href={(r) => `/notes/${r.id}`} actions={(r) => <button onClick={() => askDeleteNote(r)}>delete</button>} />
      ) : !tasks.length ? <p className="empty">{q || (mine.length && filtered) ? 'nothing matches.' : count('archived') ? `every ${noun} here is archived.` : ideas
        ? 'no brainstorms yet — start one to explore an idea with your agent (options, mockups, mind maps), then turn what you like into tasks.'
        : 'no tasks yet — hit “new task” to start blank or from a template.'}</p> : (
        <Rows rows={tasks} noun={noun} href={(r) => `/t/${r.id}`} meta={(r) => <Status value={r.status!} />}
          sub={(r) => <>{!!r.labels?.length && <span className="row-labels">{r.labels.map((l) => <span key={l} className="label">{l}</span>)}</span>}<RunLine r={r} /></>}
          actions={(r) => <>
            <Popover label="⋯" title={`Actions: ${r.title || `Untitled ${noun}`}`}>
              <CopyButton label="copy link" text={taskLink(r.id)} title="The task link for your agent: it reads the spec and posts output" />
              <button disabled={busy} onClick={() => duplicate(r)} title="A new draft with this spec and its files, without the runs">duplicate</button>
              <button onClick={() => setMoving(r)} title="Into another of your projects, with its runs, files and labels">move to…</button>
              {/* ponytail: unarchive goes back to draft; the status before archiving isn't kept */}
              <button onClick={() => (r.status === 'archived' ? setStatus(r, 'draft') : askArchive(r))}>{r.status === 'archived' ? 'unarchive' : 'archive'}</button>
              <button data-key="d" onClick={() => askDelete(r)}>delete</button>
            </Popover>
          </>} />
      )}
      {dialog}
      {noteDialog}
      {fileDialog}
      {archiveDialog}
      {moving && <MoveDialog id={moving.id} from={id} onClose={() => setMoving(null)}
        onMoved={() => setData((d) => d && { ...d, tasks: d.tasks.filter((x) => x.id !== moving.id) })} />}
      {renaming && <RenameDialog name={renaming.title} onClose={() => setRenaming(null)} onSave={async (name) => {
        await api(`/api/projects/${id}/files/${renaming.id}`, { method: 'PUT', body: { name } })
        setData((d) => d && { ...d, files: d.files?.map((f) => (f.id === renaming.id ? { ...f, name } : f)) })
      }} />}
      {archivingDone && <ConfirmDialog plain title={`archive ${done} done ${noun}${done === 1 ? '' : 's'}?`} action="archive"
        body="They leave the list (the “archived” status filter shows them) and their specs lock. Runs, files and links are kept."
        onConfirm={archiveDone} onClose={() => setArchivingDone(false)} />}
      {newTask && <NewTaskDialog projectId={id} onClose={() => setNewTask(false)} />}
    </Shell>
  )
}

function RenameDialog({ name, onSave, onClose }: { name: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const [value, setValue] = useState(name)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try { await onSave(value.trim()); onClose() } catch (err) { setError((err as Error).message); setBusy(false) }
  }
  return (
    <Modal label="Rename file" onClose={onClose}>
      <form onSubmit={save}>
        <p className="confirm-title plain">rename file</p>
        <input className="field" autoFocus aria-label="File name" maxLength={200} value={value} onChange={(e) => setValue(e.target.value)} />
        {error && <p className="error">{error}</p>}
        <div className="confirm-actions">
          <button type="button" onClick={onClose}>cancel</button>
          <button className="primary" disabled={busy || !value.trim()}>{busy ? 'saving…' : 'save'}</button>
        </div>
      </form>
    </Modal>
  )
}

// finished runs of this project: how fast, how often failed, and per agent/model ("Claude vs Codex on my tasks")
const pct = (s: RunStats) => `${Math.round(((s.failed ?? 0) / s.runs) * 100)}%`
const secs = (n: number | null) => (n == null ? '–' : duration(n * 1000))
const money = (n: number | null) => (n == null ? '–' : `$${n.toFixed(2)}`)
function ProjectStatsView({ id }: { id: string }) {
  const [s, setS] = useState<ProjectStats | null>(null)
  useEffect(() => { api<ProjectStats>(`/api/projects/${id}/stats`).then(setS).catch(() => {}) }, [id])
  if (!s?.runs) return null
  return (
    <details className="project-stats">
      <summary className="eyebrow">runs · {s.done_week} done this week · {pct(s)} failed</summary>
      <div className="stats">
        {([['done this week', s.done_week, 'tasks'], ['finished runs', s.runs, `${s.failed ?? 0} failed`],
          ['avg run time', secs(s.avg_seconds), ''], ['cost', money(s.cost), s.avg_tokens == null ? '' : `${Math.round(s.avg_tokens).toLocaleString()} tokens avg`]] as const)
          .map(([label, value, sub]) => (
            <div key={label} className="stat"><span className="stat-label">{label}</span><span className="stat-value">{value}</span><span className="stat-sub">{sub}</span></div>
          ))}
      </div>
      {s.agents.length > 1 || s.agents[0]?.agent || s.agents[0]?.model ? (
        <table className="agents">
          <thead><tr><th>agent</th><th>model</th><th>runs</th><th>failed</th><th>avg time</th><th>avg tokens</th><th>cost</th></tr></thead>
          <tbody>{s.agents.map((a) => (
            <tr key={`${a.agent}|${a.model}`}>
              <td>{a.agent || <span className="muted">unknown</span>}</td><td>{a.model || <span className="muted">–</span>}</td><td>{a.runs}</td><td>{pct(a)}</td>
              <td>{secs(a.avg_seconds)}</td><td>{a.avg_tokens == null ? '–' : Math.round(a.avg_tokens).toLocaleString()}</td><td>{money(a.cost)}</td>
            </tr>
          ))}</tbody>
        </table>
      ) : <p className="hint">agents that send <b>agent</b> and <b>model</b> when they finish a run get compared here</p>}
    </details>
  )
}

// ---------- /p/:id/settings ----------
// the server takes http(s) URLs (up to 500 characters) or '': a pasted "github.com/me/app" gets https://
const withScheme = (v: string) => (v.trim() && !/^https?:\/\//i.test(v.trim()) ? `https://${v.trim()}` : v.trim())
// unsaved while it can't be a URL: autosave would keep re-sending it (and its 400) with every later edit
const AUTO_ARCHIVE_DAYS = [0, 1, 2, 3, 5, 7, 10, 14, 30]
const badLink = (v: string) => { const u = withScheme(v); return !!u && (u.length > 500 || !/^https?:\/\/\S+$/i.test(u)) }
export function ProjectSettings({ id }: { id: string }) {
  const [project, setProject] = useState<ProjectData['project'] | null>(null)
  const [labels, setLabels] = useState<Label[]>([])
  const [dropping, setDropping] = useState<Label | null>(null)
  const { save, state } = useAutosave(`/api/projects/${id}`)
  const [deleting, setDeleting] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [error, setError] = useState<{ status?: number; message: string } | null>(null)
  const [pubError, setPubError] = useState('')
  useEffect(() => { api<ProjectData>(`/api/projects/${id}`).then((d) => { setProject(d.project); setLabels(d.labels ?? []) }).catch(setError) }, [id])

  if (error) return <ErrorPage code={error.status === 404 ? 404 : 500} detail={error.status === 404 ? 'no such project' : error.message} />
  if (!project) return <Shell><p className="muted">Loading…</p></Shell>
  const edit = (patch: Partial<ProjectData['project']>) => { setProject({ ...project, ...patch }); save(patch) }
  const title = project.title || 'Untitled project'
  const toggleArchived = async () => { await archive(id, !project.archived); setProject({ ...project, archived: project.archived ? 0 : 1 }) }
  const pubLink = project.share_id ? `${location.origin}/pub/${project.share_id}` : ''

  return (
    <Shell crumbs={[{ label: title, href: `/p/${id}` }, { label: 'settings' }]} actions={<SaveState state={state} />}>
      <header className="task-head"><h1>project settings</h1></header>
      <form className="settings" onSubmit={(e) => e.preventDefault()}>
        <label className="eyebrow section-label" htmlFor="p-title">name</label>
        <input id="p-title" className="field" placeholder="Untitled project" maxLength={200} value={project.title} autoFocus={!project.title} onChange={(e) => edit({ title: e.target.value })} />
        <label className="eyebrow section-label" htmlFor="p-desc">description</label>
        <textarea id="p-desc" className="field" rows={6} placeholder="What is this project: the app, repo or client, links. Shown under the project name; agents don’t see it (that’s agent context below)."
          value={project.description} onChange={(e) => edit({ description: e.target.value })} />
        {LINK_FIELDS.map(([k, label, , hint]) => <Fragment key={k}>
          <label className="eyebrow section-label" htmlFor={`p-${k}`}>{label}</label>
          <input id={`p-${k}`} className="field" type="url" inputMode="url" maxLength={500} placeholder={hint} value={project[k] ?? ''}
            aria-invalid={badLink(project[k] ?? '')} onChange={(e) => {
              setProject({ ...project, [k]: e.target.value })
              if (!badLink(e.target.value)) save({ [k]: withScheme(e.target.value) })
            }} />
        </Fragment>)}
        <label className="eyebrow section-label" htmlFor="p-context">agent context</label>
        <textarea id="p-context" className="field mono-field" rows={8}
          placeholder={'Repo, branch, stack, test commands, rules. Added as “## Project context” at the top of every task’s Markdown for agents, e.g.\n\nRepo: github.com/me/app (branch main)\nTests: npm test\nRules: small PRs, no new dependencies'}
          value={project.agent_context ?? ''} onChange={(e) => edit({ agent_context: e.target.value })} />
        <label className="eyebrow section-label" htmlFor="p-auto-archive">auto-archive done tasks</label>
        <select id="p-auto-archive" className="auto-archive" value={project.auto_archive ?? 0} onChange={(e) => edit({ auto_archive: Number(e.target.value) })}>
          {AUTO_ARCHIVE_DAYS.map((d) => <option key={d} value={d}>{d ? `after ${d} day${d === 1 ? '' : 's'}` : 'never'}</option>)}
        </select>
        <p className="hint">A done task or brainstorm moves to archived once it has been done this long. Nothing is deleted; the archived filter still shows it.</p>
      </form>
      <ProjectIconSettings project={project} saving={state === 'saving'} onChange={(icon) => setProject((p) => p && { ...p, icon })} />
      <p className="eyebrow section-label">public page</p>
      <p className="hint">A read-only page for anyone with its link: this project’s name, description, notes and brainstorms (spec and output). Tasks stay private.
        Turning it off stops the link; turning it on again makes a new one. Each note also has its own share link (its ⋯ menu).</p>
      <label className="check"><input type="checkbox" checked={!!project.share_id} onChange={(e) =>
        api<{ share_id: string | null }>(`/api/projects/${id}`, { method: 'PUT', body: { public: e.target.checked } })
          .then((r) => { setProject((p) => p && { ...p, share_id: r.share_id }); setPubError('') }, (err) => setPubError((err as Error).message))} /> public page</label>
      {pubError && <p className="error">{pubError}</p>}
      {pubLink && <>
        <pre>{pubLink}</pre>
        <div className="row-actions"><CopyButton label="copy link" text={pubLink} /><a className="btn" href={pubLink} target="_blank" rel="noopener noreferrer">open ↗</a></div>
      </>}
      <p className="eyebrow section-label">default project for agents</p>
      <p className="hint">Put this line in a repo’s gitignored <code>.env</code> (or export it), next to your agent token: “add a specdrop task: …” then lands here without the agent asking which project.</p>
      <pre>SPECDROP_DEFAULT_PROJECT_UUID={id}</pre>
      <div className="row-actions"><CopyButton label="copy" text={`SPECDROP_DEFAULT_PROJECT_UUID=${id}`} /></div>
      <p className="eyebrow section-label">labels</p>
      <p className="hint">Add labels on a task page: a new name makes a new label. Filter by them with the funnel on the project page. Deleting one takes it off its tasks; the tasks stay.</p>
      {labels.length ? <ul className="label-list">{labels.map((l) => (
        <li key={l.id}><span className="label">{l.name}</span><span className="mono muted">{l.tasks} task{l.tasks === 1 ? '' : 's'}</span>
          <button onClick={() => setDropping(l)}>delete</button></li>
      ))}</ul> : <p className="muted">no labels yet</p>}
      {dropping && <ConfirmDialog title={`delete label “${dropping.name}”?`} action="delete label"
        body={dropping.tasks ? `It comes off ${dropping.tasks} task${dropping.tasks === 1 ? '' : 's'}; the tasks stay.` : 'No task has it.'}
        onConfirm={async () => { await api(`/api/projects/${id}/labels/${dropping.id}`, { method: 'DELETE' }); setLabels((ls) => ls.filter((x) => x.id !== dropping.id)) }}
        onClose={() => setDropping(null)} />}
      <p className="eyebrow section-label">archive</p>
      <p className="hint">{project.archived
        ? 'Archived: listed under projects → archived. Its tasks, runs and files are all kept.'
        : 'Moves the project off the projects page (to projects → archived). Nothing is deleted; task links keep working.'}</p>
      <button onClick={() => (project.archived ? toggleArchived() : setArchiving(true))}>{project.archived ? 'unarchive project' : 'archive project'}</button>
      {archiving && <ConfirmDialog plain title={`archive “${title}”?`} body={PROJECT_ARCHIVE} action="archive project"
        onConfirm={toggleArchived} onClose={() => setArchiving(false)} />}
      <section className="danger-zone">
        <p className="eyebrow section-label">danger zone</p>
        <p className="hint">Deleting removes every task, run and uploaded file in this project. Shared task links stop working.</p>
        <button onClick={() => setDeleting(true)}>delete project</button>
      </section>
      {deleting && (
        <ConfirmDialog title={`delete “${title}”?`} action="delete project"
          body="All its tasks, runs and uploaded files are removed for good. Shared task links stop working."
          onConfirm={async () => { await api(`/api/projects/${id}`, { method: 'DELETE' }); location.href = '/' }}
          onClose={() => setDeleting(false)} />
      )}
    </Shell>
  )
}

// project settings → icon: upload one, or take the one the project's website shows (the server fetches it)
// saving: an edit (the website maybe) is still on its way to the server, which fetches the website it has
function ProjectIconSettings({ project, saving, onChange }: { project: ProjectData['project']; saving: boolean; onChange: (icon: string) => void }) {
  const picker = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = (p: Promise<{ icon?: string }>) => {
    setBusy(true)
    p.then((r) => { onChange(r.icon ?? ''); setError('') }, (e) => setError((e as Error).message)).finally(() => setBusy(false))
  }
  return <>
    <p className="eyebrow section-label">icon</p>
    <p className="hint">Shown next to the project on the projects page. Upload an image (PNG, SVG, ICO…, up to 512KB) or take the icon its website shows.</p>
    <div className="icon-row">
      <ProjectIcon p={project} big />
      <button disabled={busy} onClick={() => picker.current?.click()}>upload…</button>
      <input ref={picker} type="file" accept="image/*,.ico" hidden aria-label="Upload an icon"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run(uploadTo(`/api/projects/${project.id}/icon`, f)) }} />
      <button disabled={busy || saving || !project.website} title={project.website ? `Fetch the icon ${linkLabel('website', project.website)} shows` : 'Add the website above first'}
        onClick={() => run(api(`/api/projects/${project.id}/icon`, { method: 'POST', body: { from: 'website' } }))}>{busy ? 'working…' : 'from website'}</button>
      {project.icon && <button disabled={busy} onClick={() => run(api(`/api/projects/${project.id}/icon`, { method: 'DELETE' }).then(() => ({})))}>remove</button>}
    </div>
    {error && <p className="error">{error}</p>}
  </>
}

// + new task: blank or from one of your templates (snippets are for /snippet, not whole tasks)
function NewTaskDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [templates, setTemplates] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { ref.current?.showModal(); api<Row[]>('/api/templates').then((ts) => setTemplates(ts.filter((t) => !t.snippet))).catch(() => setTemplates([])) }, [])
  const create = (template?: string) => { setBusy(true); createTask(projectId, template).catch(() => setBusy(false)) }
  return (
    <dialog ref={ref} className="confirm new-task" aria-label="New task" onCancel={(e) => { e.preventDefault(); onClose() }}
      onClick={(e) => { if (e.target === ref.current) onClose() }}>
      {/* the dialog has no padding of its own, so only a backdrop click targets it */}
      <div className="new-task-body">
      <p className="confirm-title plain">new task</p>
      <div className="choices">
        <button autoFocus className="primary" disabled={busy} onClick={() => create()}>blank task</button>
        <p className="eyebrow section-label">from a template</p>
        {templates === null ? <p className="menu-note">loading…</p>
          : templates.length === 0 ? <p className="menu-note">no templates yet</p>
          : templates.map((t) => <button key={t.id} disabled={busy} onClick={() => create(t.id)}>{t.title || 'Untitled template'}</button>)}
      </div>
      <div className="confirm-actions">
        <a className="btn" href="/templates">manage templates →</a>
        <button onClick={onClose}>cancel</button>
      </div>
      </div>
    </dialog>
  )
}

// ---------- /pub/:id : a project's public page, its notes and brainstorms read-only (each opens its own share page) ----------
type PublicData = { project: { title: string; description: string }; notes: Row[]; brainstorms: Row[] }
export function PublicProject({ id }: { id: string }) {
  const [data, setData] = useState<PublicData | null | undefined>(undefined)
  useEffect(() => { api<PublicData>(`/api/pub/${id}`).then(setData, () => setData(null)) }, [id])
  if (data === null) return <ErrorPage code={404} detail="no such page" />
  if (!data) return <Shell><p className="muted">Loading…</p></Shell>
  const title = data.project.title || 'Untitled project'
  return (
    <Shell crumbs={[{ label: title }]}>
      <p className="eyebrow template-tag">public page · read-only</p>
      <header className="task-head"><h1>{title}</h1></header>
      {data.project.description && <p className="description">{data.project.description}</p>}
      <p className="eyebrow section-label">notes</p>
      {data.notes.length ? <Rows rows={data.notes} noun="note" href={(r) => `/s/${r.id}`} /> : <p className="empty">no notes</p>}
      <p className="eyebrow section-label">brainstorms</p>
      {data.brainstorms.length ? <Rows rows={data.brainstorms} noun="brainstorm" href={(r) => `/s/${r.id}`} meta={(r) => <Status value={r.status!} />} />
        : <p className="empty">no brainstorms</p>}
    </Shell>
  )
}

// ---------- /docs ----------
export function Docs() {
  const install = installCommand()
  const me = useContext(MeContext)
  return (
    <Shell crumbs={[{ label: 'docs' }]}>
      <header className="task-head"><h1>how to use specdrop</h1></header>
      <ol className="docs">
        <li><b>install the agent skill</b> once per machine, for Claude Code, Codex, Cursor and other Agent Skills tools:
          <pre>{install}</pre>
          <SkillDirs install={install} />
          <p className="hint">Tasks on another server: <code>export SPECDROP_HOST=https://your-host</code> or put that line in the project’s <code>.env</code>. Task links always pick their own server.</p></li>
        <li><b>make a project</b> for each app, repo or client (its <b>settings</b>, in the <b>⋯</b> menu, hold the name, description, <b>agent context</b> that every task’s spec starts with, archive and delete), then <b>+ new task</b> in it.</li>
        <li><b>write the spec</b> like you would for a colleague. <kbd>/</kbd> adds blocks (checklists, code, images, files, diagrams, sketches),{' '}
          <kbd>@</kbd> links another task, paste or drop screenshots and files (big images show small: click one to see it full size),{' '}
          <b>● dictate</b> types what you say at the cursor (<b>⚙</b> picks the microphone and language).{' '}
          <kbd>/snippet</kbd> inserts blocks you reuse: tick <b>snippet</b> on a template, then pick one or several.{' '}
          <kbd>/wireframe</kbd> mocks up a screen: drag components (headers, fields, lists, tables, menus, mobile bars…) from the catalog and write their text;
          a dragged one snaps into line with the others, <b>Front</b> / <b>Back</b> stack them, the color dots fill them, <kbd>⌘C</kbd> / <kbd>⌘V</kbd> copy them,
          and the <b>system</b> group (database, API, actor, job…) shows where a form's data goes;
          a sketch or diagram's <b>Delete</b> takes it out of the spec, and a sketch's <b>Photo</b> button puts a screenshot or photo under it to draw over.</li>
        <li><b>copy prompt for ai</b> (shown while the task is a draft) and paste it into your agent. It reads the spec from the link and posts
          logs, results, links, files and screenshots into <b>output</b>; the page updates by itself.</li>
        <li><b>answer questions</b>: an agent that needs a decision posts a question and waits. The task glows blue in the header bar,
          the tab title counts the questions and a chime plays in any open specdrop tab (a desktop notification too, if you turn it on in your profile; when a task is done or failed, a card in the corner of the page says so); answer under the question on the task page, typed or with <b>● dictate</b> (works from your phone too); <kbd>⌘↵</kbd> sends an answer or a comment.</li>
        <li><b>review</b> the output. The spec locks while the agent works or when it is done: <b>unlock spec</b> in the task's <b>⋯</b> menu edits it anyway.
          A running run shows how long it has run and when the agent last reported (amber after 15 quiet minutes), and its header (and the task's pill in the header bar) shows the agent's latest % estimate; one that goes quiet for an hour shows as <b>stale</b>: <b>mark failed</b> if the agent died.
          The icon next to <b>output</b> shows each run's items newest first, links still on top (per project). <b>copy md</b> in a run's <b>⋯</b> menu copies its summary, links and write-ups for a PR description or Slack. <b>run again</b> on a done or failed task copies the prompt once more (after a confirmation).{' '}
          <b>←</b> / <b>→</b> next to the title step through the project's drafts and in-progress tasks and brainstorms (done and archived ones have no arrows).</li>
        <li><b>compare</b>: the project page’s <b>runs</b> panel shows tasks done this week, run times, failure share and cost per agent and model.</li>
        <li><b>brainstorm</b> before you build: the <b>brainstorms</b> tab of a project holds specs for ideas. Your agent posts options, mockups and a
          <b> mind map</b>; click a node to read its notes, then rename, add or delete nodes and items. Tick <b>pick</b> on what you like
          (items, or nodes in their panel) and <b>create task</b>: a draft in the same project with that content and a link back.</li>
        <li><b>follow-ups</b>: an agent can add new draft tasks to the same project (say “create a specdrop task for …”). They show up in the project for you to edit and hand out, with any screenshots or files the agent attached,
          and link back to the task they came from, which lists them under <b>output</b> with their status.</li>
        <li><b>plan, then build</b>: tick <b>creates tasks</b> in a draft's <b>⋯</b> menu (or a template's) and its agent splits the spec into one or more draft tasks in the project instead of doing the work.
          Review them, then hand each to an agent. Run it again and it sees what it already made.</li>
        <li><b>add tasks from your agent</b> without a task link: <a href="/profile">profile &amp; settings</a> → <b>agent tokens</b> (one per computer, named), put the <code>export SPECDROP_TOKEN=…</code> line in that computer’s shell profile (or the project’s gitignored <code>.env</code>),
          then say “add a specdrop task: …”. The agent lists your projects and asks which one if you didn’t say, unless the repo’s <code>.env</code> has the{' '}
          <code>SPECDROP_DEFAULT_PROJECT_UUID=…</code> line from a project's settings: then it adds it there. A token can only list projects and add tasks; revoke one without touching the others.</li>
        <li><b>archive</b> what you are done with instead of deleting it: <b>archive</b> on a task (or its status) hides it from the project until you pick <b>archived</b> in its status filter;{' '}
          <b>archive done</b> in a project's <b>⋯</b> menu archives every done task at once, and <b>auto-archive</b> in its settings does it by itself after 1 to 30 days;
          an archived project moves to <b>projects → archived</b>. The funnel next to a project's search filters its list by status and label
          (add labels on a task page: a new name makes a new label; delete them in project settings). Nothing is deleted and links keep working. Deleting a task removes its files for good.</li>
        <li><b>notes</b> (account menu → <b>notes</b>): pages for yourself in the same editor, for links, commands and code snippets you want to find again; <kbd>⌘K</kbd> searches them. A project's <b>notes</b> tab holds notes for that project. Only you see them, unless you <b>copy share link</b> in a note's <b>⋯</b> menu (read-only); agents never do.</li>
        <li><b>files</b>: a project's <b>files</b> tab keeps designs, docs and exports for it: upload (or drop them on the list), rename, download, copy a link, delete.</li>
        <li><b>public page</b>: turn it on in project settings for a read-only page with the project's notes and brainstorms at its own link (tasks stay private); off stops the link.
          The projects page shows each project's <b>icon</b> (upload one in its settings, or take its website's), how many tasks agents are on, and sorts by last update or name.
          Hover a task in the header bar for its card: project, run time, progress and the agent's latest line.</li>
        <li><b>duplicate</b> a task (the <b>⋯</b> menu on its page or its row) for a new draft with the same spec and files, without the runs. <b>move to…</b> in the same menu takes it to another of your projects, runs, files and labels included. <b>download .md</b> in the task's <b>⋯</b> menu saves the spec as a Markdown file, for repo docs or other tools.</li>
      </ol>
      <p className="hint"><b>copy share link</b> in a task's <b>⋯</b> menu copies a read-only link (no posting back). Reuse specs with <b>templates</b> (+ new task in a project).{' '}
        <b>columns</b> (the split icon on a task) puts input and output side by side for a task (drag the line between them to resize); your name, password, agent tokens, an OpenRouter API key (stored encrypted, for features to come) and <b>log out everywhere</b>, plus theme, page width (up to full screen), text size, date &amp; time format (EU, US, ISO…), the quick access bar (your in-progress tasks in the header, shaded by the agent’s progress), the chime, desktop notifications, <b>maximize output when a task starts</b>, ← / → across all projects and <b>debug mode</b> (<b>prompt</b> in a task's <b>⋯</b> menu shows exactly what the agent reads) live on <a href="/profile">profile &amp; settings</a> (account menu). <kbd>⌘K</kbd> searches everything (task titles first, then words in specs), lists your last 3 visited tasks first and ends with <b>new note</b> and <b>notes</b>.
        Keys: <kbd>n</kbd> new task, <kbd>c</kbd> copy the prompt, <kbd>j</kbd> / <kbd>k</kbd> move through a list, <kbd>⌘⇧D</kbd> starts / stops dictation (also while typing), <kbd>?</kbd> lists them.</p>
      {!me && <p><a className="btn primary" href="/login">log in →</a></p>}
    </Shell>
  )
}

// ---------- /profile: your account, and this browser's preferences ----------
export function ProfilePage() {
  const me = useContext(MeContext)!
  const [theme, pickTheme] = useState(getTheme)
  const [width, pickWidth] = useState(getWidth)
  const [fontSize, pickFontSize] = useState(getFontSize)
  const [dateFormat, pickDateFormat] = useState(getDateFormat)
  const [quick, pickQuick] = useState(getQuick)
  const [quickFill, pickQuickFill] = useState(getQuickFill)
  const [maximize, pickMaximize] = useState(getMaximize)
  const [navAll, pickNavAll] = useState(getNavAll)
  const [sound, pickSound] = useState(getSound)
  const [debug, pickDebug] = useState(getDebug)
  const [notifyOn, pickNotify] = useState(getNotify)
  const [blocked, setBlocked] = useState(false)
  const [passwordSaved, setPasswordSaved] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const sample = new Date().toISOString()
  return (
    <Shell crumbs={[{ label: 'profile' }]}>
      <header className="task-head"><h1>profile &amp; settings</h1></header>
      <div className="settings">
        <p className="eyebrow section-label">profile</p>
        <ProfileForm user={me} onSaved={() => location.reload()} />
        <p className="eyebrow section-label">password</p>
        <div onSubmit={() => setPasswordSaved(false)}><PasswordForm userId={me.id} onDone={() => setPasswordSaved(true)} /></div>
        {passwordSaved && <p className="hint">password changed: your other sessions and the agent tokens ended</p>}
        <p className="eyebrow section-label">agent tokens</p>
        <TokenPanel />
        <p className="eyebrow section-label">openrouter api key</p>
        <OpenRouterKey />
        <p className="eyebrow section-label">preferences · this browser</p>
        <label className="pref">theme
          <select value={theme} onChange={(e) => { const t = e.target.value as Theme; setTheme(t); pickTheme(t) }}>
            {(Object.keys(THEMES) as Theme[]).map((t) => <option key={t} value={t}>{t.replaceAll('-', ' ')}</option>)}
          </select>
        </label>
        <label className="pref">page width
          <select value={width} onChange={(e) => { const w = e.target.value as Width; setWidth(w); pickWidth(w) }}>
            <option value="normal">normal</option>
            <option value="wide">wide</option>
            <option value="full">full screen</option>
          </select>
        </label>
        <label className="pref">text size
          <select value={fontSize} onChange={(e) => { const f = e.target.value as FontSize; setFontSize(f); pickFontSize(f) }}>
            <option value="small">small</option>
            <option value="normal">normal</option>
            <option value="large">large</option>
          </select>
        </label>
        <label className="pref">date &amp; time
          <select value={dateFormat} onChange={(e) => { const f = e.target.value as DateFormat; setDateFormat(f); pickDateFormat(f) }}>
            {(Object.keys(DATE_FORMATS) as DateFormat[]).map((f) => <option key={f} value={f}>{DATE_FORMATS[f]} · {fmtDate(sample, f)}</option>)}
          </select>
        </label>
        <label className="pref">quick access bar (in-progress tasks in the header)
          <input type="checkbox" checked={quick} onChange={(e) => { setQuick(e.target.checked); pickQuick(e.target.checked) }} />
        </label>
        {quick && <label className="pref">progress fill in the quick access bar (the agent’s % shades its task)
          <input type="checkbox" checked={quickFill} onChange={(e) => { setQuickFill(e.target.checked); pickQuickFill(e.target.checked) }} />
        </label>}
        <label className="pref">maximize output view when a task starts (columns, narrow input; once, as it goes from draft to in progress)
          <input type="checkbox" checked={maximize} onChange={(e) => { setMaximize(e.target.checked); pickMaximize(e.target.checked) }} />
        </label>
        <label className="pref">allow ← / → on a task to navigate between tasks across all your projects
          <input type="checkbox" checked={navAll} onChange={(e) => { setNavAll(e.target.checked); pickNavAll(e.target.checked) }} />
        </label>
        <div className="pref"><label htmlFor="pref-sound">sound when an agent asks you something</label>
          <span className="row-actions">
            <button type="button" onClick={() => chime(true)}>▶ play</button>
            <input id="pref-sound" type="checkbox" checked={sound} onChange={(e) => { setSound(e.target.checked); pickSound(e.target.checked) }} />
          </span>
        </div>
        <label className="pref">desktop notification when a task is done or failed or an agent asks you (while a specdrop tab is open)
          <input type="checkbox" checked={notifyOn} disabled={!canNotify()} onChange={async (e) => {
            const want = e.target.checked
            const on = want && (await Notification.requestPermission()) === 'granted' && notifyWorks()
            setNotify(on); pickNotify(on); setBlocked(want && !on)
          }} />
        </label>
        {!canNotify() && <p className="hint">this browser has no desktop notifications</p>}
        {blocked && <p className="hint">this browser didn’t allow notifications from this site (or shows them only on desktop): allow them in its site settings, then tick the box again</p>}
        <label className="pref">debug mode (a prompt button on tasks shows what the agent receives)
          <input type="checkbox" checked={debug} onChange={(e) => { setDebug(e.target.checked); pickDebug(e.target.checked) }} />
        </label>
        <p className="eyebrow section-label">sessions</p>
        <p className="hint">Ends every session of your account on all devices and browsers, this one too, and revokes every agent token.
          Use it when a device or a token may have leaked.</p>
        <div className="row-actions"><button onClick={() => setLeaving(true)}>log out everywhere</button></div>
      </div>
      {leaving && <ConfirmDialog title="log out everywhere?" action="log out everywhere"
        body="Every session of your account ends, this one too, and every agent token stops working."
        onConfirm={() => api('/api/logout-all', { method: 'POST' }).catch(() => {}).then(() => { location.href = '/login' })}
        onClose={() => setLeaving(false)} />}
    </Shell>
  )
}

// stored encrypted on the server, not used yet; only its last 4 characters come back
function OpenRouterKey() {
  const [key, setKey] = useState<string | null | undefined>(undefined) // undefined until loaded: a late load must not undo a save
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { api<{ key: string | null }>('/api/openrouter').then((r) => setKey(r.key), (e) => { setKey(null); setError((e as Error).message) }) }, [])
  const put = (value: string) => {
    setBusy(true)
    api<{ key: string | null }>('/api/openrouter', { method: 'PUT', body: { key: value } })
      .then((r) => { setKey(r.key); setDraft(''); setError('') }, (e) => setError((e as Error).message)).finally(() => setBusy(false))
  }
  return <>
    <p className="hint">Your <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noreferrer">OpenRouter</a> key, for AI features to come: nothing uses it yet.
      It is stored encrypted and never shown again, only its last 4 characters.</p>
    {key && <div className="row-actions"><span className="mono">saved key {key}</span><button disabled={busy} onClick={() => put('')}>remove</button></div>}
    {error && <p className="error">{error}</p>}
    <form className="row-actions token-new" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) put(draft) }}>
      <input className="field" type="password" autoComplete="off" aria-label="OpenRouter API key" maxLength={300}
        placeholder={key ? 'a new key replaces it' : 'sk-or-v1-…'} value={draft} onChange={(e) => setDraft(e.target.value)} />
      <button className="primary" disabled={busy || key === undefined || !draft.trim()}>{key ? 'replace' : 'save'}</button>
    </form>
  </>
}

// ---------- /templates, /notes (your own notes: same editor, no project, never shown to agents) ----------
export function Templates({ notes = false }: { notes?: boolean }) {
  const [q, setQ] = useState('')
  const [noun, route] = notes ? ['note', 'notes'] : ['template', 'templates']
  const [rows, setRows] = useList<Row[]>((q) => `/api/${route}?q=${encodeURIComponent(q)}`, q)
  const [askDelete, dialog] = useConfirmRow('delete', noun,
    notes ? 'Its blocks and uploaded files are removed for good.' : 'Its blocks and uploaded files are removed for good. Tasks already created from it keep their copy.',
    async (r) => { await api(`/api/tasks/${r.id}`, { method: 'DELETE' }); setRows((rs) => rs!.filter((x) => x.id !== r.id)) })
  const create = async () => {
    const { id } = await api<{ id: string }>(`/api/${route}`, { method: 'POST' })
    location.href = `/${route}/${id}`
  }
  return (
    <Shell crumbs={[{ label: route }]}>
      <header className="task-head">
        <h1>{route}</h1>
        <button className="primary" onClick={create}>+ new {noun}</button>
      </header>
      <p className="hint">{notes ? 'Links, commands, code snippets: notes for yourself. Only you see them, unless you share one (copy share link in its ⋯ menu); agents never do.' : 'Start a task from a template with + new task in any project.'}</p>
      <Search q={q} setQ={setQ} noun={route} />
      {rows === undefined ? <p className="muted">Loading…</p> : !rows?.length ? (
        <p className="empty">{q ? 'nothing matches.' : notes ? 'no notes yet — keep links, commands and snippets you want to find again.'
          : 'no templates yet — create one with the blocks you reuse (checklists, sections, diagrams).'}</p>
      ) : (
        <Rows rows={rows} noun={noun} href={(r) => `/${route}/${r.id}`} actions={(r) => <button onClick={() => askDelete(r)}>delete</button>} />
      )}
      {dialog}
    </Shell>
  )
}

// ---------- /admin ----------
type Stats = {
  users: number; admins: number; projects: number; tasks: number; templates: number; notes?: number; runs: number; items: number; storage: number; content: number
  tasksByStatus: Record<string, number>; runsByStatus: Record<string, number>; activity: { day: string; tasks: number; runs: number }[]
}
type UserRow = { id: string; email: string; first_name: string; last_name: string; admin: number; created_at: string; projects: number; tasks: number; last_active: string | null; content: number; files: number }

const bytes = (n: number) => n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`

export function Admin() {
  const me = useContext(MeContext)!
  const [stats, setStats] = useState<Stats | null>(null)
  const [users, setUsers] = useState<UserRow[] | null>(null)
  const blank = { first_name: '', last_name: '', email: '', password: '', admin: false }
  const [form, setForm] = useState(blank)
  const [error, setError] = useState('')
  const [resetting, setResetting] = useState<UserRow | null>(null)
  const [editing, setEditing] = useState<UserRow | null>(null)
  const load = () => {
    api<Stats>('/api/admin/stats').then(setStats).catch((e) => setError(e.message))
    api<UserRow[]>('/api/users').then(setUsers).catch((e) => setError(e.message))
  }
  useEffect(() => { if (me.admin) load() }, [])
  const [askDelete, dialog] = useConfirmRow('delete', 'user', 'Their projects, tasks, templates and files are removed for good.',
    async (r) => { await api(`/api/users/${r.id}`, { method: 'DELETE' }); load() })

  if (!me.admin) return <ErrorPage code={404} />
  const add = async (e: FormEvent) => {
    e.preventDefault()
    try { await api('/api/users', { method: 'POST', body: form }); setForm(blank); setError(''); load() } catch (err) { setError((err as Error).message) }
  }
  const toggleRole = async (u: UserRow) => { await api(`/api/users/${u.id}`, { method: 'PATCH', body: { admin: !u.admin } }); load() }
  const peak = Math.max(1, ...(stats?.activity ?? []).map((d) => d.tasks + d.runs))

  return (
    <Shell crumbs={[{ label: 'admin' }]}>
      <header className="task-head"><h1>admin</h1></header>
      {stats && (
        <>
          <div className="stats">
            {([['users', `${stats.users}`, `${stats.admins} admin${stats.admins === 1 ? '' : 's'}`], ['projects', stats.projects, ''],
              ['tasks', stats.tasks, `${stats.templates} templates · ${stats.notes ?? 0} notes`], ['agent runs', stats.runs, `${stats.items} output items`],
              ['files', bytes(stats.storage), 'uploads on disk'], ['content', bytes(stats.content), 'specs + output in the DB']] as const).map(([label, value, sub]) => (
              <div key={label} className="stat"><span className="stat-label">{label}</span><span className="stat-value">{value}</span><span className="stat-sub">{sub}</span></div>
            ))}
          </div>
          <p className="eyebrow section-label">last 14 days · tasks created + agent runs</p>
          <div className="bars" role="img" aria-label="Tasks and runs per day, last 14 days">
            {stats.activity.map((d) => (
              <div key={d.day} className="bar" title={`${d.day}: ${d.tasks} tasks, ${d.runs} runs`}>
                <span className="bar-runs" style={{ height: `${(d.runs / peak) * 100}%` }} />
                <span className="bar-tasks" style={{ height: `${(d.tasks / peak) * 100}%` }} />
                <span className="bar-day">{d.day.slice(8)}</span>
              </div>
            ))}
          </div>
          <p className="legend"><i className="swatch tasks" /> tasks <i className="swatch runs" /> runs
            <span className="grow" />
            {Object.entries(stats.tasksByStatus).map(([k, v]) => <span key={k}><Status value={k} /> {v}</span>)}
          </p>
        </>
      )}

      <p className="eyebrow section-label">users</p>
      <form className="add-user" onSubmit={add}>
        <input className="field" placeholder="first name" aria-label="first name" autoComplete="off" maxLength={100} value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} />
        <input className="field" placeholder="last name" aria-label="last name" autoComplete="off" maxLength={100} value={form.last_name} onChange={(e) => setForm({ ...form, last_name: e.target.value })} />
        <input className="field" placeholder="email" autoComplete="off" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <input className="field" type="password" placeholder="initial password (8+)" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <label className="check"><input type="checkbox" checked={form.admin} onChange={(e) => setForm({ ...form, admin: e.target.checked })} /> admin</label>
        <button className="primary">+ add user</button>
      </form>
      {error && <p className="error">{error}</p>}
      {users && (
        <ul className="task-list">
          {users.map((u) => (
            <li key={u.id}>
              <span className="task-title">{fullName(u) || u.email}{u.id === me.id && <span className="muted"> (you)</span>}
                {fullName(u) && <span className="row-sub">{u.email}</span>}</span>
              <span className={`role ${u.admin ? 'admin' : ''}`}>{u.admin ? 'admin' : 'user'}</span>
              <span className="mono muted count" title={`specs + output ${bytes(u.content)} · files ${bytes(u.files)}`}>{u.projects}p · {u.tasks}t · {bytes(u.content + u.files)}</span>
              <span className="mono muted when">{u.last_active ? `active ${fmtDate(u.last_active)}` : `joined ${fmtDate(u.created_at)}`}</span>
              <span className="actions">
                <button onClick={() => setEditing(u)}>edit</button>
                <button onClick={() => setResetting(u)}>{u.id === me.id ? 'change password' : 'reset password'}</button>
                {u.id !== me.id && <button onClick={() => toggleRole(u)}>{u.admin ? 'make user' : 'make admin'}</button>}
                {u.id !== me.id && <button onClick={() => askDelete({ ...u, title: u.email, updated_at: u.created_at })}>delete</button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {dialog}
      {editing && <ProfileDialog user={editing} title={`edit ${editing.email}`} onClose={() => setEditing(null)}
        onSaved={() => (editing.id === me.id ? location.reload() : load())} />}
      {resetting && <PasswordDialog userId={resetting.id} title={`new password for ${resetting.email}`} onClose={() => setResetting(null)} />}
    </Shell>
  )
}

// ---------- / (logged out): landing ----------
const FEATURES = [
  ['blocks, not prompts', 'A Notion-like editor: headings, checklists, code, tables, links. Type / for anything.'],
  ['diagrams + sketches', 'Flowcharts, architecture, state machines, ER, swimlanes, screen flows, UI wireframes — or just draw it, over a screenshot too. Agents get text and a PNG.'],
  ['paste anything', 'Screenshots, PDFs, logs, mockups: paste or drop them in and they become attachments.'],
  ['output lands back in the task', 'Agents post runs with logs, markdown, links, files, diagrams and HTML previews. The page updates live.'],
  ['projects + templates', 'Group tasks per app or client. Save the specs you repeat as templates and start from them.'],
  ['yours to run', 'Open source (MIT). One Docker container, SQLite, files on disk. No tokens, no SaaS lock-in.'],
] as const

const GITHUB = 'https://github.com/igorkasyanchuk/specdrop'

export function Landing() {
  const host = location.origin
  const install = installCommand()
  return (
    <main className="page landing">
      <nav className="topbar">
        <Logo />
        <span className="grow" />
        <a className="btn" href="#how">how it works</a>
        <a className="btn" href={GITHUB}>github</a>
        <a className="btn primary" href="/login">log in</a>
      </nav>

      <section className="hero">
        <p className="eyebrow section-label">specs for ai agents</p>
        <h1>Write the spec.<br />Drop the link.<br /><span className="accent">Get the work back.</span></h1>
        <p className="lede">specdrop is where you write tasks for coding agents — with checklists, diagrams, sketches and files — and where the agent reports what it did. One link carries the whole spec in and the results out.</p>
        <pre className="term" aria-label="Example agent session">
          <span className="prompt">$</span> claude "use the specdrop skill to do this task: {host}/t/9f3c…"{'\n'}
          <span className="muted">→ reading spec     </span> 6 checklist items · 2 diagrams · 3 files{'\n'}
          <span className="muted">→ run started      </span> in progress{'\n'}
          <span className="muted">→ posted           </span> log · summary.md · preview.html · screenshot.png{'\n'}
          <span className="ok">✓ run finished     </span> done
        </pre>
      </section>

      <section id="how" className="steps">
        <p className="eyebrow section-label">how it works</p>
        <ol>
          <li><b>01 write</b><span>Describe the task the way you would to a colleague: context, requirements, a diagram, the screenshot of the bug.</span></li>
          <li><b>02 share</b><span>Copy the link or the ready-made prompt and hand it to Claude Code, Codex or any agent that can make HTTP requests.</span></li>
          <li><b>03 review</b><span>The agent reads the spec as Markdown and posts its progress and results into the task’s output.</span></li>
        </ol>
      </section>

      <section className="features">
        {FEATURES.map(([title, body]) => (
          <div key={title} className="feature"><b>{title}</b><p>{body}</p></div>
        ))}
      </section>

      <section className="api">
        <p className="eyebrow section-label">agents speak plain http</p>
        <pre>{`# read the spec as Markdown
curl ${host}/t/<id>

# start a run, then post results into it
curl -X POST ${host}/api/tasks/<id>/runs
curl -X POST ${host}/api/tasks/<id>/runs/<run>/items \\
  -H 'content-type: application/json' -d '{"kind":"markdown","text":"## Done"}'`}</pre>
        <p className="hint">Or install the skill and let the agent handle it: <code>{install}</code> <CopyButton label="copy" text={install} /></p>
      </section>

      <footer className="landing-foot">
        <span>invite-only — ask your admin for an account</span>
        <span className="grow" />
        <a href={GITHUB}>source on github (MIT)</a>
        <a href="/login">log in →</a>
      </footer>
    </main>
  )
}

// ---------- /login ----------
export function Login() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    try { await api('/api/login', { method: 'POST', body: { email, password } }); location.href = '/' } catch (err) { setError((err as Error).message) }
  }
  useTitle('log in')
  return (
    <main className="page login">
      <Logo />
      <p>log in · invite-only, ask your admin for an account</p>
      <form onSubmit={submit}>
        <input className="field" autoFocus autoComplete="username" inputMode="email" placeholder="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input className="field" type="password" autoComplete="current-password" placeholder="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="primary" type="submit">log in</button>
      </form>
      {error && <p className="error">{error}</p>}
    </main>
  )
}
