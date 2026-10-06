import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, cleanup } from '@testing-library/react'
import { TaskPage } from './task.tsx'
import { MeContext } from './shell.tsx'

vi.mock('./editor.tsx', () => ({
  InputEditor: ({ taskId, initial, editable, onChange }: { taskId: string; initial: unknown[]; editable: boolean; onChange: (v: unknown[]) => void }) => (
    <div data-testid="editor" data-task={taskId} data-editable={String(editable)}>
      {JSON.stringify(initial)}
      <button onClick={() => onChange([{ type: 'paragraph' }])}>edit input</button>
    </div>
  ),
}))
vi.mock('./diagram.tsx', () => ({
  DiagramView: ({ value, onNodeClick }: { value: { kind: string; nodes?: { id: string; label: string }[] }; onNodeClick?: (id: string) => void }) => {
    if (value.nodes?.includes(null as never)) throw new Error('bad node') // like the real layout() on a null node
    return <p>diagram {value.kind}{onNodeClick && value.nodes!.map((n) => <button key={n.id} onClick={() => onNodeClick(n.id)}>node {n.label}</button>)}</p>
  },
  DiagramViewer: ({ value, onClose }: { value: { kind: string }; onClose: () => void }) => (
    <div role="dialog">viewer {value.kind}<button onClick={onClose}>Close</button></div>
  ),
}))

const when = '2026-01-02T03:04:00Z'
const task = { id: 't1', title: 'Fix bug', status: 'ready', input: [{ type: 'heading' }], share_id: 's1' }
let payload: any
let url = '/api/tasks/t1'
let fetch: ReturnType<typeof vi.fn>
let writeFails = false
let md: string | Error = ''
const writeText = vi.fn(async () => {})

beforeEach(() => {
  vi.useFakeTimers()
  payload = { task, runs: [], owner: true, project: { id: 'p1', title: 'Alpha' } }
  url = '/api/tasks/t1'
  fetch = vi.fn(async (u: string, init?: RequestInit) => {
    if (init?.method === 'PUT' && JSON.parse(String(init.body)).labels?.includes('taken'))
      return { ok: false, status: 409, statusText: 'x', json: async () => ({ error: 'Label limit reached (200 per project)' }) }
    if (init?.method === 'PUT' || init?.method === 'DELETE') return { ok: true, status: 200, json: async () => ({}) }
    if (u.endsWith('/duplicate')) return writeFails ? { ok: false, status: 404, statusText: 'x', json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ id: 'd1' }) }
    if (u.endsWith('/promote')) return writeFails ? { ok: false, status: 404, statusText: 'x', json: async () => ({ error: 'Item not found' }) } : { ok: true, status: 200, json: async () => ({ id: 'n1' }) }
    if (init?.method === 'PATCH' || init?.method === 'POST')
      return writeFails ? { ok: false, status: 400, statusText: 'x', json: async () => ({ error: 'text required' }) } : { ok: true, status: 200, json: async () => ({ ok: true }) }
    if (u === '/api/active') return { ok: true, status: 200, json: async () => [] }
    if (u.endsWith('/md')) return md instanceof Error ? { ok: false, status: 500, statusText: md.message } : { ok: true, status: 200, text: async () => md }
    if (payload instanceof Error) return { ok: false, status: (payload as any).status, statusText: payload.message, json: async () => ({}) }
    expect(u).toBe(url)
    return { ok: true, status: 200, json: async () => structuredClone(payload) }
  })
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); writeText.mockClear(); writeFails = false })

const more = () => fireEvent.click(screen.getByRole('button', { name: 'More' }))
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const open = async (template = false) => {
  const r = render(<MeContext.Provider value={{ id: 'u1', email: 'a@x', admin: 0 }}><TaskPage id="t1" template={template} /></MeContext.Provider>)
  await tick()
  return r
}
const gets = () => fetch.mock.calls.filter(([u, i]) => u === url && (!i?.method || i.method === 'GET')).length
const puts = () => fetch.mock.calls.filter(([, i]) => i?.method === 'PUT').map(([, i]) => JSON.parse(i.body))

describe('lock', () => {
  it('started or done tasks open read-only until unlocked', async () => {
    payload.task = { ...task, status: 'done' }
    await open()
    expect(screen.getByTestId('editor').dataset.editable).toBe('false')
    expect(screen.queryByDisplayValue('Fix bug')).toBeNull()
    screen.getByRole('heading', { name: 'Fix bug' })
    expect(screen.queryByText(/for blocks/)).toBeNull()
    screen.getByText('· locked')
    more()
    fireEvent.click(screen.getByRole('button', { name: 'unlock spec' }))
    expect(screen.getByTestId('editor').dataset.editable).toBe('true')
    expect(screen.queryByText('· locked')).toBeNull()
    screen.getByDisplayValue('Fix bug')
    more()
    fireEvent.click(screen.getByRole('button', { name: 'lock spec' }))
    expect(screen.getByTestId('editor').dataset.editable).toBe('false')
  })

  it('an unlock holds for one status: the next locked status locks again', async () => {
    payload.task = { ...task, status: 'done' }
    await open()
    more()
    fireEvent.click(screen.getByRole('button', { name: 'unlock spec' }))
    expect(screen.getByTestId('editor').dataset.editable).toBe('true')
    payload.task = { ...task, status: 'in_progress' }
    await tick(5000)
    expect(screen.getByTestId('editor').dataset.editable).toBe('false')
  })

  it('locks when the status moves to in progress; draft, ready and failed stay open', async () => {
    await open()
    more()
    expect(screen.queryByRole('button', { name: 'unlock spec' })).toBeNull()
    more()
    expect(screen.getByTestId('editor').dataset.editable).toBe('true')
    payload.task = { ...task, status: 'in_progress' }
    await tick(5000)
    expect(screen.getByTestId('editor').dataset.editable).toBe('false')
    more()
    screen.getByTitle(/locked while the task is in progress/)
    more()
    payload.task = { ...task, status: 'failed' }
    await tick(5000)
    expect(screen.getByTestId('editor').dataset.editable).toBe('true')
  })
})

describe('TaskPage load', () => {
  it('shows loading, then the task', async () => {
    render(<TaskPage id="t1" />)
    screen.getByText('Loading…')
    await tick()
    screen.getByDisplayValue('Fix bug')
  })

  it('404', async () => {
    payload = Object.assign(new Error('Not Found'), { status: 404 })
    await open()
    screen.getByText('404')
    screen.getByText(/no such task/)
  })

  it('500 with message', async () => {
    payload = Object.assign(new Error('Server Error'), { status: 500 })
    await open()
    screen.getByText('error: Server Error')
  })

  it('ignores responses after unmount', async () => {
    const r = render(<TaskPage id="t1" />)
    r.unmount()
    await tick()
    payload = Object.assign(new Error('x'), { status: 500 })
    const r2 = render(<TaskPage id="t1" />)
    r2.unmount()
    await tick()
  })
})

describe('TaskPage owner', () => {
  it('the slash tip closes for every task', async () => {
    localStorage.clear()
    const r = await open()
    fireEvent.click(screen.getByLabelText('Hide this tip'))
    expect(screen.queryByText(/for blocks/)).toBeNull()
    expect(localStorage.getItem('specdrop:slash-hint')).toBe('hidden')
    r.unmount()
    await open()
    expect(screen.queryByText(/for blocks/)).toBeNull()
    localStorage.clear()
  })

  it('edits title, status and input with autosave', async () => {
    await open()
    expect(screen.getByText('Alpha').getAttribute('href')).toBe('/p/p1')
    screen.getByText('Fix bug', { selector: '.crumb' })
    screen.getByText('saved')
    screen.getByText(/for blocks/)
    expect(screen.getByTestId('editor').dataset.editable).toBe('true')

    fireEvent.change(screen.getByDisplayValue('Fix bug'), { target: { value: '' } })
    screen.getByText('Untitled task', { selector: '.crumb' })
    fireEvent.click(screen.getByText('edit input'))
    await tick(700)
    expect(puts()).toEqual([{ title: '', input: [{ type: 'paragraph' }] }])
    screen.getByText('saved')

    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'done' } })
    await tick()
    expect(puts()[1]).toEqual({ status: 'done' })
    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'archived' } }) // asks first
    screen.getByText('archive “Untitled task”?')
    fireEvent.click(screen.getByText('cancel'))
    await tick()
    expect(puts()).toHaveLength(2)
    expect((screen.getByRole('combobox', { name: 'Status' }) as HTMLSelectElement).value).toBe('done')
    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'archived' } })
    await act(async () => { fireEvent.click(screen.getByText('archive task')) })
    await tick()
    expect(puts()[2]).toEqual({ status: 'archived' })
    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'done' } })
    await tick()
    expect((screen.getByRole('combobox', { name: 'Status' }) as HTMLSelectElement).value).toBe('done')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['draft', 'ready', 'in progress', 'done', 'failed', 'archived'])
  })

  it('untitled project crumb; no project → no crumbs', async () => {
    payload.project = { id: 'p1', title: '' }
    const r = await open()
    screen.getByText('Untitled project')
    r.unmount()
    payload.project = null
    const { container } = await open()
    expect(container.querySelectorAll('.crumbs li')).toHaveLength(0)
  })

  it('← / → go to the project’s other drafts and in-progress tasks; none without neighbours', async () => {
    payload.nav = { prev: { id: 't0', title: 'Newer' }, next: { id: 't2', title: '' } }
    const r = await open()
    const prev = screen.getByRole('link', { name: 'previous: Newer' })
    expect(prev.getAttribute('href')).toBe('/t/t0')
    expect(prev.getAttribute('title')).toBe('previous draft or in-progress: Newer')
    expect(screen.getByRole('link', { name: 'next: Untitled' }).getAttribute('href')).toBe('/t/t2')
    // marked done here: gone at once, before the next poll brings nav: null
    fireEvent.change(r.container.querySelector('select.status-select')!, { target: { value: 'done' } })
    expect(screen.queryByRole('link', { name: /^(previous|next):/ })).toBeNull()
    r.unmount()
    payload.nav = null
    await open()
    expect(screen.queryByRole('link', { name: /^(previous|next):/ })).toBeNull()
    cleanup()
    // profile → across projects: asks for all of them, and a neighbour from another project names it
    localStorage.setItem('specdrop:nav-all', 'on')
    url = '/api/tasks/t1?nav=all'
    payload.nav = { prev: { id: 't0', title: 'Newer', project: 'Beta' }, next: { id: 't2', title: 'Same' } }
    await open()
    expect(screen.getByRole('link', { name: 'previous: Newer (Beta)' }).getAttribute('title')).toBe('previous draft or in-progress: Newer (Beta)')
    expect(screen.getByRole('link', { name: 'next: Same' }).getAttribute('title')).toBe('next draft or in-progress: Same')
    localStorage.clear()
  })

  it('profile → maximize output: the first run starting while you look switches to wide output columns, once', async () => {
    const start = async (from: string, runs: number, on = true) => {
      cleanup()
      localStorage.clear()
      if (on) localStorage.setItem('specdrop:maximize', 'on')
      payload.task = { ...task, status: from }
      payload.runs = []
      const r = await open()
      payload.task = { ...task, status: 'in_progress' }
      payload.runs = Array.from({ length: runs }, (_, i) => ({ id: `r${i}`, status: 'in_progress', summary: '', created_at: when, finished_at: null, items: [] }))
      await tick(5000)
      return r.container.querySelector<HTMLElement>('.task-cols')?.style.gridTemplateColumns ?? null
    }
    expect(await start('draft', 1)).toBe('minmax(0, 20fr) 40px minmax(0, 80fr)')
    expect(localStorage.getItem('specdrop:cols:t1')).toBe('20')
    expect(await start('ready', 1)).not.toBeNull()
    expect(await start('draft', 1, false)).toBeNull() // off by default
    expect(await start('failed', 2)).toBeNull() // a rerun leaves your layout alone
    expect(await start('in_progress', 1)).toBeNull() // already started when opened
    localStorage.clear()
  })

  it('share link in the ⋯ menu, prompt by the status, plain empty output', async () => {
    payload.task = { ...task, status: 'draft' }
    const { container } = await open()
    expect(screen.queryByText('copy share link')).toBeNull()
    more()
    await act(async () => { fireEvent.click(screen.getByText('copy share link')) })
    expect(writeText).toHaveBeenLastCalledWith(`${location.origin}/s/s1`)
    screen.getByText('copied ✓') // a copy keeps the menu open for its feedback
    more()
    expect(container.querySelector('.topbar')!.textContent).not.toContain('copy prompt')
    const prompt = container.querySelector('.task-head .copy.primary')!
    await act(async () => { fireEvent.click(prompt) })
    expect((writeText.mock.calls.at(-1) as unknown as [string])[0]).toContain('/t/t1')
    expect(container.querySelector('.empty')!.textContent).toMatch(/^no runs yet — copy the prompt/)
    expect(container.querySelector('.empty pre')).toBeNull()
  })

  it('prompt for ai only while the task is a draft', async () => {
    const { container } = await open() // status: ready
    expect(screen.queryByText('copy prompt for ai')).toBeNull()
    expect(container.querySelector('.empty')!.textContent).toBe('no runs yet')
  })

  it('columns: input and output side by side, remembered per task', async () => {
    const r = await open()
    const cols = screen.getByRole('button', { name: 'columns' })
    expect(r.container.querySelector('.task-cols')).toBeNull()
    fireEvent.click(cols)
    expect(cols.getAttribute('aria-pressed')).toBe('true')
    expect(r.container.querySelector('.task-cols')!.querySelectorAll('section')).toHaveLength(2)
    expect(localStorage.getItem('specdrop:cols:t1')).toBe('50')
    // the line between them: drag (clamped to 20–80%), keys, double-click evens out
    const grid = r.container.querySelector<HTMLElement>('.task-cols')!
    const line = screen.getByRole('separator')
    grid.getBoundingClientRect = () => ({ left: 100, width: 1000 }) as DOMRect
    fireEvent.pointerDown(line)
    fireEvent.pointerMove(window, { clientX: 400 })
    expect(grid.style.gridTemplateColumns).toBe('minmax(0, 30fr) 40px minmax(0, 70fr)')
    expect(localStorage.getItem('specdrop:cols:t1')).toBe('50') // saved on release
    fireEvent.pointerMove(window, { clientX: 1090 })
    fireEvent.pointerUp(window)
    expect(localStorage.getItem('specdrop:cols:t1')).toBe('80')
    fireEvent.pointerMove(window, { clientX: 400 })
    expect(line.getAttribute('aria-valuenow')).toBe('80') // released: moves no longer resize
    fireEvent.pointerDown(line, { button: 2 }) // right-click: no drag
    fireEvent.pointerMove(window, { clientX: 400 })
    expect(grid.style.gridTemplateColumns).toBe('minmax(0, 80fr) 40px minmax(0, 20fr)')
    fireEvent.pointerDown(line)
    expect(document.body.classList.contains('resizing')).toBe(true)
    fireEvent.pointerCancel(window) // e.g. an OS gesture: the drag ends as if released
    expect(document.body.classList.contains('resizing')).toBe(false)
    fireEvent.keyDown(line, { key: 'ArrowLeft' })
    expect(localStorage.getItem('specdrop:cols:t1')).toBe('75')
    fireEvent.keyDown(line, { key: 'Enter' })
    fireEvent.keyDown(line, { key: 'ArrowRight' })
    expect(localStorage.getItem('specdrop:cols:t1')).toBe('80')
    r.unmount()
    const again = await open()
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('80')
    fireEvent.doubleClick(screen.getByRole('separator'))
    expect(localStorage.getItem('specdrop:cols:t1')).toBe('50')
    again.unmount()
    localStorage.setItem('specdrop:cols:t1', '1') // saved before the splitter: an even split
    const old = await open()
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('50')
    old.unmount()
    localStorage.setItem('specdrop:cols:t1', '5')
    const clamped = await open()
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('20')
    fireEvent.click(screen.getByRole('button', { name: 'columns' }))
    expect(clamped.container.querySelector('.task-cols')).toBeNull()
    expect(localStorage.getItem('specdrop:cols:t1')).toBe('-20') // stacked, width kept
    clamped.unmount()
    const back = await open()
    expect(back.container.querySelector('.task-cols')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'columns' }))
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('20')
  })
})

describe('TaskPage viewer and template', () => {
  it('read-only for non-owners', async () => {
    payload.owner = false
    payload.task = { ...task, title: '', status: 'in_progress' }
    await open()
    screen.getByText('Untitled task', { selector: 'h1' })
    screen.getByText('in progress')
    expect(screen.queryByRole('combobox', { name: 'Status' })).toBeNull()
    expect(screen.queryByText('saved')).toBeNull()
    expect(screen.queryByText(/for blocks/)).toBeNull()
    expect(screen.getByTestId('editor').dataset.editable).toBe('false')
  })

  it('only the owner\'s visits count as recent tasks', async () => {
    localStorage.clear()
    payload.owner = false
    await open()
    expect(localStorage.getItem('specdrop:recent')).toBeNull()
    cleanup()
    payload.owner = true
    await open()
    expect(localStorage.getItem('specdrop:recent')).toBe('["t1"]')
    localStorage.clear()
  })

  it('share view: read-only from /api/share, no prompt or share button', async () => {
    url = '/api/share/s1'
    payload = { task: { ...task, id: 's1', share_id: undefined }, runs: [], owner: false, project: null }
    const r = render(<TaskPage id="s1" share />)
    await tick()
    screen.getByText('Fix bug', { selector: 'h1' })
    expect(screen.getByTestId('editor').dataset.editable).toBe('false')
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
    expect(screen.queryByText('copy prompt for ai')).toBeNull()
    expect(r.container.querySelector('.empty')!.textContent).toBe('no runs yet')
  })

  it('template: no status, sharing, output or polling', async () => {
    payload.task = { ...task, title: '' }
    await open(true)
    screen.getByText(/^template ·/)
    expect(screen.getByText('templates').getAttribute('href')).toBe('/templates')
    screen.getByText('Untitled template', { selector: '.crumb' })
    expect(screen.getByPlaceholderText('Untitled template')).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'Status' })).toBeNull()
    more()
    expect(screen.queryByText('copy share link')).toBeNull()
    screen.getByLabelText(/creates tasks/) // a template's switch is copied into its tasks
    more()
    expect(screen.queryByText('copy prompt for ai')).toBeNull()
    expect(screen.queryByText('output')).toBeNull()
    await tick(10000)
    expect(gets()).toBe(1)
    const snippet = screen.getByLabelText(/snippet/) as HTMLInputElement // offered under /snippet in tasks
    expect(snippet.checked).toBe(false)
    fireEvent.click(snippet)
    await tick()
    expect(puts()).toEqual([{ snippet: true }])
    expect(snippet.checked).toBe(true)
  })

  it('a note’s share page: read-only, no status, output or columns', async () => {
    url = '/api/share/ns'
    payload = { task: { ...task, id: 'ns', title: 'Runbook', note: 1, template: 1, share_id: undefined }, runs: [], owner: false, project: null }
    const r = render(<TaskPage id="ns" share />)
    await tick()
    screen.getByText('Runbook', { selector: 'h1' })
    expect(screen.getByTestId('editor').dataset.editable).toBe('false')
    expect(screen.queryByText('output')).toBeNull()
    expect(r.container.querySelector('.status')).toBeNull()
    expect(screen.queryByLabelText('columns')).toBeNull()
    expect(r.container.querySelector('.crumbs li')).toBeNull()
  })

  it('note: a template page without the template switches, with a share link', async () => {
    payload = { ...payload, task: { ...task, title: '', note: 1, share_id: 'ns1' }, project: null }
    await open(true)
    expect(screen.getByText('notes').getAttribute('href')).toBe('/notes')
    screen.getByText('Untitled note', { selector: '.crumb' })
    expect(screen.queryByText(/^template ·/)).toBeNull()
    expect(screen.queryByLabelText(/snippet/)).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Status' })).toBeNull()
    expect(screen.queryByText('output')).toBeNull()
    more()
    expect(screen.queryByLabelText(/creates tasks/)).toBeNull()
    screen.getByText('download .md')
    await act(async () => { fireEvent.click(screen.getByText('copy share link')) })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringMatching(/\/s\/ns1$/))
  })
})

describe('debug mode', () => {
  afterEach(() => localStorage.clear())


  it('a project’s note: the breadcrumb leads to the project’s notes tab', async () => {
    payload.task = { ...task, title: 'Deploy notes', note: 1 }
    await open(true)
    expect(screen.getByText('Alpha').getAttribute('href')).toBe('/p/p1#notes')
    screen.getByText('Deploy notes', { selector: '.crumb' })
  })
  it('off by default: no prompt button', async () => {
    await open()
    more()
    expect(screen.queryByText('prompt')).toBeNull()
  })

  it('shows the copied prompt and the Markdown the agent fetches', async () => {
    localStorage.setItem('specdrop:debug', 'on')
    md = '# Fix bug\n\n## Input'
    await open()
    more()
    fireEvent.click(screen.getByText('prompt'))
    await tick()
    screen.getByText('what the agent receives')
    screen.getByText(/^Use the specdrop skill .*\/t\/t1$/)
    screen.getByText(`${location.origin}/api/tasks/t1/md`)
    expect(document.querySelector('.prompt-md')!.textContent).toBe(md)
    fireEvent.click(screen.getByText('copy markdown'))
    await tick()
    expect(writeText).toHaveBeenCalledWith(md)
    fireEvent.click(screen.getByText('close'))
    expect(screen.queryByText('what the agent receives')).toBeNull()
  })

  it('waits for a pending save, so the Markdown has the latest edits', async () => {
    localStorage.setItem('specdrop:debug', 'on')
    md = 'saved spec'
    await open()
    fireEvent.click(screen.getByText('edit input'))
    more()
    fireEvent.click(screen.getByText('prompt'))
    await tick()
    expect(document.querySelector('.prompt-md')!.textContent).toBe('loading…')
    expect(fetch.mock.calls.some(([u]) => u.endsWith('/md'))).toBe(false)
    await tick(700)
    expect(puts()).toHaveLength(1)
    expect(document.querySelector('.prompt-md')!.textContent).toBe('saved spec')
  })

  it('an error without a status text (HTTP/2) still shows', async () => {
    localStorage.setItem('specdrop:debug', 'on')
    md = new Error('')
    await open()
    more()
    fireEvent.click(screen.getByText('prompt'))
    await tick()
    screen.getByText('request failed (500)')
  })

  it('a failed fetch shows the error; share and template pages have no button', async () => {
    localStorage.setItem('specdrop:debug', 'on')
    md = new Error('Server Error')
    await open()
    more()
    fireEvent.click(screen.getByText('prompt'))
    await tick()
    screen.getByText('Server Error')
    expect(screen.queryByText('copy markdown')).toBeNull()
    cleanup()
    await open(true)
    more()
    expect(screen.queryByText('prompt')).toBeNull()
    cleanup()
    url = '/api/share/s1'
    payload = { task: { ...task, id: 's1', share_id: undefined }, runs: [], owner: false, project: null }
    render(<TaskPage id="s1" share />)
    await tick()
    expect(screen.queryByText('prompt')).toBeNull()
  })
})

describe('polling', () => {
  it('polls every 5s while visible, keeps local edits, survives poll errors', async () => {
    await open()
    fireEvent.change(screen.getByDisplayValue('Fix bug'), { target: { value: 'Local' } })
    payload.task = { ...task, title: 'Server', status: 'done' }
    payload.runs = [{ id: 'r1234567890', status: 'done', summary: '', created_at: when, finished_at: null, items: [] }]
    await tick(5000)
    expect(gets()).toBe(2)
    screen.getByRole('heading', { name: 'Local' }) // done → locked, local title kept
    expect((screen.getByRole('combobox', { name: 'Status' }) as HTMLSelectElement).value).toBe('done')
    screen.getByText('run r123456')

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    await tick(5000)
    expect(gets()).toBe(2)
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })

    payload = Object.assign(new Error('down'), { status: 502 })
    await tick(5000)
    expect(gets()).toBe(3)
    screen.getByRole('heading', { name: 'Local' })
  })
})

describe('output', () => {
  const item = (id: number, kind: string, data: unknown) => ({ id, kind, data, created_at: when })

  it('renders runs newest first with every item kind', async () => {
    payload.runs = [
      { id: 'older00', status: 'failed', summary: 'first try', created_at: when, finished_at: when, items: [
        item(1, 'log', { text: 'hello log' }),
        item(2, 'markdown', { text: '# Title\n\n| a |\n|---|\n| b |' }),
        item(3, 'markdown', {}),
        item(4, 'link', { url: 'https://x.io', title: 'X site' }),
        item(5, 'link', { url: 'https://y.io' }),
        item(6, 'image', { url: '/files/a.png', caption: 'shot' }),
        item(7, 'image', { url: '/files/b.png', name: 'b.png' }),
        item(8, 'image', { url: '/files/c.png' }),
        item(9, 'file', { url: '/files/f.txt', name: 'f.txt', size: 12 }),
        item(10, 'file', { url: '/files/g.zip', name: 'g.zip', size: 4096 }),
        item(11, 'diagram', { diagram: { kind: 'state', nodes: [], edges: [] } }),
        item(12, 'html', { html: '<b>hi</b>', title: 'Report' }),
        item(13, 'html', {}),
        item(14, 'bogus', { text: 'never' }),
      ] },
      { id: 'newer00', status: 'done', summary: '', created_at: when, finished_at: null, items: [] },
    ]
    const { container } = await open()
    expect([...container.querySelectorAll('.run-id')].map((e) => e.textContent)).toEqual(['run newer00', 'run older00'])
    screen.getByText('first try')
    screen.getByText('hello log')
    expect(document.querySelector('.log time')!.textContent).toBe(new Date(when).toLocaleTimeString())
    screen.getByRole('heading', { name: 'Title' })
    expect(container.querySelector('.md table')).not.toBeNull()
    expect(screen.getByText('↗ X site').getAttribute('href')).toBe('https://x.io')
    // links lead their run, in posting order
    expect([...container.querySelectorAll('.run')[1].querySelector('.run-body')!.children].slice(1, 4).map((e) => e.textContent))
      .toEqual(['↗ X site', '↗ https://y.io', expect.stringContaining('hello log')])
    expect(screen.getByText('↗ X site').getAttribute('rel')).toBe('noopener noreferrer')
    screen.getByText('↗ https://y.io')
    expect(screen.getByAltText('shot').getAttribute('src')).toBe('/files/a.png')
    screen.getByText('shot', { selector: 'figcaption' })
    screen.getByText('b.png', { selector: 'figcaption' })
    expect(container.querySelectorAll('figcaption')).toHaveLength(2)
    screen.getByText('12 B')
    screen.getByText('4 KB')
    expect(screen.getByText(/g\.zip/).getAttribute('download')).toBe('g.zip')
    screen.getByText('diagram state')
    // a click (or Enter) opens it in read mode; closing doesn't reopen it
    fireEvent.click(screen.getByTitle('Open in read mode'))
    screen.getByText('viewer state')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByText('viewer state')).toBeNull()
    fireEvent.keyDown(screen.getByTitle('Open in read mode'), { key: 'Tab' })
    expect(screen.queryByText('viewer state')).toBeNull()
    fireEvent.keyDown(screen.getByTitle('Open in read mode'), { key: 'Enter' })
    screen.getByText('viewer state')
    const frames = container.querySelectorAll('iframe')
    expect(frames).toHaveLength(2)
    frames.forEach((f) => expect(f.getAttribute('sandbox')).toBe('allow-scripts allow-popups'))
    expect(frames[0].getAttribute('srcdoc')).toBe('<b>hi</b>')
    expect(frames[0].title).toBe('Report')
    expect(frames[1].title).toBe('HTML output')
    screen.getByText('HTML', { selector: 'summary' })
    expect(screen.queryByText('never')).toBeNull()
  })

  it('videos play inline with a caption', async () => {
    payload.runs = [{ id: 'r1234567', status: 'done', summary: '', created_at: when, finished_at: when, items: [
      item(1, 'video', { url: '/files/t1/a/rec.mp4', name: 'rec.mp4', caption: 'Recording' }),
      item(2, 'video', { url: '/files/t1/b/x.webm' }),
    ] }]
    const { container } = await open()
    const videos = container.querySelectorAll('video')
    expect([...videos].map((v) => v.getAttribute('src'))).toEqual(['/files/t1/a/rec.mp4', '/files/t1/b/x.webm'])
    videos.forEach((v) => expect(v.controls).toBe(true))
    expect([...container.querySelectorAll('.out-video figcaption')].map((f) => f.textContent)).toEqual(['Recording'])
  })

  it('images in a row form one grid and open in the viewer', async () => {
    payload.runs = [{ id: 'img0000', status: 'done', summary: '', created_at: when, finished_at: null, items: [
      item(1, 'image', { url: '/files/a.png', caption: 'A' }),
      item(2, 'image', { url: '/files/b.png', caption: 'B' }),
      item(3, 'log', { text: 'between' }),
      item(4, 'image', { url: '/files/c.png', caption: 'C' }),
    ] }]
    const { container } = await open()
    expect([...container.querySelectorAll('.out-grid')].map((g) => g.querySelectorAll('img').length)).toEqual([2, 1])
    fireEvent.click(screen.getByAltText('B'))
    const viewer = container.ownerDocument.querySelector('dialog.lightbox')!
    screen.getByText('2 / 3')
    expect(viewer.querySelector('.lb-stage img')!.getAttribute('src')).toBe('/files/b.png')
    fireEvent.click(screen.getByLabelText('Next'))
    screen.getByText('3 / 3')
    fireEvent.keyDown(viewer, { key: 'ArrowRight' })
    screen.getByText('1 / 3')
    fireEvent.keyDown(viewer, { key: 'ArrowLeft' })
    screen.getByText('3 / 3')
    fireEvent.click(screen.getByLabelText('Image 2'))
    screen.getByText('2 / 3')
    fireEvent.click(screen.getByLabelText('Previous'))
    expect(screen.getByText('open ↗').getAttribute('href')).toBe('/files/a.png')
    fireEvent.click(viewer.querySelector('.lb-stage')!) // outside the image
    expect(container.ownerDocument.querySelector('dialog.lightbox')).toBeNull()
    fireEvent.click(screen.getByText('C', { selector: 'figcaption' })) // not an image: nothing opens
    expect(container.ownerDocument.querySelector('dialog.lightbox')).toBeNull()
    fireEvent.click(screen.getByAltText('C'), { metaKey: true }) // ⌘-click: the browser opens the link in a new tab
    expect(container.ownerDocument.querySelector('dialog.lightbox')).toBeNull()
    expect(screen.getByAltText('C').closest('a')!.getAttribute('href')).toBe('/files/c.png')
    fireEvent.click(screen.getByAltText('C').closest('a')!) // keyboard activation lands on the link
    screen.getByText('3 / 3')
    fireEvent(container.ownerDocument.querySelector('dialog.lightbox')!, new Event('cancel'))
    expect(container.ownerDocument.querySelector('dialog.lightbox')).toBeNull()
  })

  it('tolerates malformed items', async () => {
    payload.runs = [{ id: 'bad0000', status: 'done', summary: '', created_at: when, finished_at: null, items: [
      item(1, 'log', { text: { nested: true } }),
      item(2, 'link', { url: 'https://z.io', title: { x: 1 } }),
      item(3, 'image', { url: '/files/z.png', caption: ['a'] }),
      item(4, 'file', { url: '/files/z', name: { n: 1 } }),
      item(5, 'html', { html: 42, title: { t: 1 } }),
      item(6, 'log', {}),
      item(7, 'diagram', { diagram: { nodes: [null] } }),
    ] }]
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { container } = await open()
    expect(container.querySelector('.error-page')).toBeNull()
    expect(container.querySelectorAll('.run-body > *')).toHaveLength(7)
    screen.getByText("Couldn't render this diagram item.")
    expect(container.querySelector('iframe')!.getAttribute('srcdoc')).toBe('42')
  })
})

describe('runs: stale, metrics, questions, run again', () => {
  const run = (over: object) => ({ id: 'run0001', status: 'in_progress', summary: '', created_at: when, finished_at: null, items: [], ...over })
  const writes = () => fetch.mock.calls.filter(([, i]) => i?.method === 'PATCH' || i?.method === 'POST').map(([u, i]) => [u, JSON.parse(i.body)])

  it('a stale run shows as stale; the owner marks it failed', async () => {
    payload.runs = [run({ stale: true, summary: 'half done' })]
    await open()
    screen.getByText('stale')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'mark failed' })) })
    expect(writes()).toEqual([['/api/tasks/t1/runs/run0001', { status: 'failed', summary: 'half done' }]])
    payload.runs = [run({ stale: true })]
    await tick(5000)
    writeFails = true // a failed PATCH brings the button back, no unhandled rejection
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'mark failed' })) })
    expect(writes()[1][1].summary).toMatch(/No activity/)
    expect((screen.getByRole('button', { name: 'mark failed' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('viewers see stale but no button', async () => {
    payload = { ...payload, owner: false, runs: [run({ stale: true })] }
    await open()
    screen.getByText('stale')
    expect(screen.queryByRole('button', { name: 'mark failed' })).toBeNull()
  })

  it('shows agent, model, duration, tokens and cost', async () => {
    payload.runs = [run({ status: 'done', finished_at: '2026-01-02T04:07:05Z', agent: 'claude-code', model: 'opus', tokens: 12000, cost: 1.5 })]
    await open()
    expect(document.querySelector('.run-metrics')!.textContent).toBe(`claude-code · opus · 1h 3m · ${(12000).toLocaleString()} tokens · $1.50`)
    payload.runs = [run({ tokens: 12000, input_tokens: 9000, output_tokens: 3000 })]
    await tick(5000)
    expect(document.querySelector('.run-metrics')!.textContent).toBe(`${(12000).toLocaleString()} tokens (${(9000).toLocaleString()} in / ${(3000).toLocaleString()} out)`)
    payload.runs = [run({ input_tokens: 9000, output_tokens: 3000, cost: 0.2 })] // no total: their sum
    await tick(5000)
    expect(document.querySelector('.run-metrics')!.textContent).toBe(`${(12000).toLocaleString()} tokens (${(9000).toLocaleString()} in / ${(3000).toLocaleString()} out) · $0.20`)
    payload.runs = [run({ output_tokens: 3000, cost: '1' })] // only one of them; a malformed cost is skipped
    await tick(5000)
    expect(document.querySelector('.run-metrics')!.textContent).toBe(`${(3000).toLocaleString()} out`)
    payload.runs = [run({})]
    await tick(5000)
    expect(document.querySelector('.run-metrics')).toBeNull()
  })

  it('the owner answers a question; answered ones show the answer', async () => {
    const q = { id: 7, kind: 'question', data: { text: 'Which DB?' }, created_at: when }
    payload.runs = [run({ status: 'waiting', items: [q] })]
    await open()
    screen.getByText('waiting')
    screen.getByText('Which DB?')
    const answer = screen.getByRole('button', { name: 'answer' }) as HTMLButtonElement
    expect(answer.disabled).toBe(true)
    fireEvent.submit(answer.closest('form')!) // empty: nothing sent
    expect(writes()).toEqual([])
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Postgres' } })
    writeFails = true
    await act(async () => { fireEvent.click(answer) })
    screen.getByText('text required')
    writeFails = false
    payload.runs = [run({ items: [{ ...q, data: { text: 'Which DB?', answer: 'Postgres' } }] })]
    await act(async () => { fireEvent.click(answer) })
    expect(writes().at(-1)).toEqual(['/api/tasks/t1/runs/run0001/items/7/answer', { text: 'Postgres' }])
    await tick()
    screen.getByText('Postgres')
    expect(screen.queryByLabelText('Your answer')).toBeNull()
  })

  it('a finished run shows its unanswered question without the form', async () => {
    payload.runs = [run({ status: 'failed', finished_at: when, items: [{ id: 1, kind: 'question', data: { text: 'Q?' }, created_at: when }] })]
    await open()
    screen.getByText('Q?')
    expect(screen.queryByLabelText('Your answer')).toBeNull()
    expect(document.querySelector('.question.open')).toBeNull() // not styled as waiting for an answer
  })

  it('viewers see an open question without the form', async () => {
    payload = { ...payload, owner: false, runs: [run({ items: [{ id: 1, kind: 'question', data: { text: 'Q?' }, created_at: when }] })] }
    await open()
    screen.getByText('Q?')
    expect(screen.queryByLabelText('Your answer')).toBeNull()
  })

  it('question options answer in one tap; viewers see them as text', async () => {
    const q = { id: 7, kind: 'question', data: { text: 'Which DB?', options: ['Postgres', null, 'SQLite', 'SQLite'] }, created_at: when }
    payload.runs = [run({ status: 'waiting', items: [q] })]
    const r = await open()
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'SQLite' })[0]) }) // a repeat (older rows) renders too
    expect(writes().at(-1)).toEqual(['/api/tasks/t1/runs/run0001/items/7/answer', { text: 'SQLite' }])
    r.unmount()
    payload.owner = false
    await open()
    screen.getByText('options: Postgres · SQLite · SQLite')
  })

  it('the owner comments while the agent works; each comment says whether the agent has it', async () => {
    const c = (id: number, data: object) => ({ id, kind: 'comment', data, created_at: when })
    payload.runs = [run({ items: [c(3, { text: 'use tabs', seen_at: when }), c(4, { text: 'and tests' })] })]
    await open()
    screen.getByText('use tabs')
    screen.getByText('comment · the agent has it')
    screen.getByText('comment · the agent gets it with its next update')
    // in a dialog: the button stays at the top of a long run
    fireEvent.click(screen.getByRole('button', { name: 'add comment' }))
    expect(screen.getByRole('dialog', { name: 'Comment to the agent' }).contains(screen.getByLabelText('Your comment'))).toBe(true)
    // cancel (or Esc) closes it, but what was typed is back when it opens again
    fireEvent.change(screen.getByLabelText('Your comment'), { target: { value: 'half a tho' } })
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }))
    expect(screen.queryByRole('dialog', { name: 'Comment to the agent' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'add comment' }))
    expect(document.activeElement).toBe(screen.getByLabelText('Your comment'))
    expect(screen.getByLabelText('Your comment')).toHaveProperty('value', 'half a tho')
    fireEvent.change(screen.getByLabelText('Your comment'), { target: { value: 'dark mode too' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'send' })) })
    expect(writes().at(-1)).toEqual(['/api/tasks/t1/runs/run0001/comments', { text: 'dark mode too' }])
    expect(screen.queryByLabelText('Your comment')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'add comment' }))
    expect(screen.getByLabelText('Your comment')).toHaveProperty('value', '') // sent: no draft left
    // ⌘↵ (or Ctrl+Enter) sends too; a plain Enter is a new line
    fireEvent.change(screen.getByLabelText('Your comment'), { target: { value: 'and ⌘↵' } })
    fireEvent.keyDown(screen.getByLabelText('Your comment'), { key: 'Enter' })
    expect(writes().at(-1)![1]).toEqual({ text: 'dark mode too' })
    await act(async () => { fireEvent.keyDown(screen.getByLabelText('Your comment'), { key: 'Enter', metaKey: true }) })
    expect(writes().at(-1)).toEqual(['/api/tasks/t1/runs/run0001/comments', { text: 'and ⌘↵' }])
    expect(screen.queryByRole('dialog', { name: 'Comment to the agent' })).toBeNull()
    // the run ends while typing: the text stays and the server's answer shows
    fireEvent.click(screen.getByRole('button', { name: 'add comment' }))
    fireEvent.change(screen.getByLabelText('Your comment'), { target: { value: 'wait' } })
    payload.runs = [run({ status: 'done', finished_at: when })]
    await tick(5000)
    expect(screen.getByLabelText('Your comment')).toHaveProperty('value', 'wait')
  })

  it('no comment button on a finished run or for viewers', async () => {
    payload.runs = [run({ status: 'done', finished_at: when, items: [{ id: 3, kind: 'comment', data: { text: 'late' }, created_at: when }] })]
    const r = await open()
    expect(screen.queryByRole('button', { name: 'add comment' })).toBeNull()
    screen.getByText('comment · the run ended first: the next run reads it')
    r.unmount()
    payload = { ...payload, owner: false, runs: [run({})] }
    await open()
    expect(screen.queryByRole('button', { name: 'add comment' })).toBeNull()
  })

  it('run again: asks first, then copies the prompt and goes back to ready', async () => {
    payload.task = { ...task, status: 'failed' }
    await open()
    fireEvent.click(screen.getByText('run again'))
    screen.getByText('run again?')
    fireEvent.click(screen.getByText('cancel'))
    expect(writeText).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('run again'))
    await act(async () => { fireEvent.click(screen.getByText('copy prompt, set ready')) })
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/t/t1'))
    await tick(700)
    expect(puts()).toContainEqual({ status: 'ready' })
  })

  it('run again: a failed copy leaves the status alone', async () => {
    payload.task = { ...task, status: 'done' }
    writeText.mockRejectedValueOnce(new Error('denied'))
    await open()
    fireEvent.click(screen.getByText('run again'))
    await act(async () => { fireEvent.click(screen.getByText('copy prompt, set ready')) })
    await tick(700)
    expect(puts()).toEqual([])
  })

  it('the owner answers by voice: the words go into the box', async () => {
    let rec: any
    vi.stubGlobal('SpeechRecognition', class { start() { rec = this } stop() { rec.onend() } abort() {} })
    payload.runs = [run({ status: 'waiting', items: [{ id: 7, kind: 'question', data: { text: 'Which DB?' }, created_at: when }] })]
    await open()
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Use' } })
    fireEvent.click(screen.getByText('● dictate'))
    screen.getByText('listening…')
    const said = (t: string) => ({ resultIndex: 0, results: [Object.assign([{ transcript: t }], { isFinal: true })] })
    act(() => rec.onresult(said('Postgres')))
    act(() => rec.onresult(said('please')))
    expect((screen.getByLabelText('Your answer') as HTMLTextAreaElement).value).toBe('Use Postgres please')
    fireEvent.click(screen.getByText('■ stop'))
    screen.getByText('● dictate')
    act(() => rec.onerror({ error: 'audio-capture' }))
    screen.getByText('no microphone found')
    fireEvent.click(screen.getByText('● dictate'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'answer' })) }) // answering stops listening
    screen.getByText('● dictate')
  })
})

describe('brainstorm', () => {
  const item = (id: number, kind: string, data: unknown) => ({ id, kind, data, created_at: when })
  const items = [
    item(1, 'mindmap', { title: 'Login', root: { id: 'r', label: 'Login', children: [{ id: 'a', label: 'Magic link', children: [] }] } }),
    item(2, 'markdown', { text: '- [ ] Plan it\nthen do it' }),
    item(3, 'html', { title: 'Mockup A', html: '<p>A</p>' }),
    item(4, 'question', { text: 'why?' }),
    item(5, 'log', { text: 'thinking' }),
  ]
  const calls = (method: string) => fetch.mock.calls.filter(([, i]) => i?.method === method).map(([u, i]) => [u, i.body && JSON.parse(i.body)])
  beforeEach(() => {
    payload.task = { ...task, brainstorm: 1, status: 'done' }
    payload.runs = [{ id: 'r1', status: 'done', summary: '', created_at: when, finished_at: when, items }]
  })

  it('the owner picks items and mind map nodes, then creates one task from them', async () => {
    await open()
    screen.getByText(/brainstorm · your agent posts ideas/)
    screen.getByText(/pick the rest and create tasks/)
    expect(screen.getByText('Alpha').closest('a')!.getAttribute('href')).toBe('/p/p1#brainstorms')
    expect(screen.getAllByLabelText('pick')).toHaveLength(3) // not on questions or log lines
    expect(screen.getAllByText('delete')).toHaveLength(3)
    expect(screen.queryByText(/^\d+ picked$/)).toBeNull()
    fireEvent.click(screen.getAllByLabelText('pick')[1]) // the write-up
    fireEvent.click(screen.getByRole('button', { name: 'node Magic link' }))
    fireEvent.click(screen.getByLabelText('pick for a task'))
    screen.getByText('2 picked')
    fireEvent.click(screen.getByRole('button', { name: 'create task' }))
    const dlg = screen.getByRole('dialog', { name: 'Create task' })
    screen.getByText('create a task from 2 picks')
    screen.getByText('Magic link', { selector: '.pick-list li' })
    expect(screen.getByLabelText('Task title')).toHaveProperty('value', 'Plan it')
    fireEvent.change(screen.getByLabelText('Task title'), { target: { value: 'Magic links' } })
    await act(async () => { fireEvent.click(screen.getByText('create task', { selector: 'dialog button' })) })
    expect(calls('POST')).toEqual([['/api/tasks/t1/promote', { title: 'Magic links', picks: [{ item: 2 }, { item: 1, node: 'a' }] }]])
    screen.getByText('task created')
    expect(screen.getByText('open task →').getAttribute('href')).toBe('/t/n1')
    expect(screen.queryByText(/^\d+ picked$/)).toBeNull()
    fireEvent.click(screen.getByText('stay here'))
    expect(dlg.isConnected).toBe(false)
  })

  it('a failed create shows the error and keeps the picks; clear drops them', async () => {
    writeFails = true
    await open()
    fireEvent.click(screen.getAllByLabelText('pick')[0]) // the map, picked and unpicked
    fireEvent.click(screen.getAllByLabelText('pick')[0])
    expect(screen.queryByText(/^\d+ picked$/)).toBeNull()
    fireEvent.click(screen.getAllByLabelText('pick')[2])
    fireEvent.click(screen.getByRole('button', { name: 'create task' }))
    expect(screen.getByLabelText('Task title')).toHaveProperty('value', 'Mockup A')
    await act(async () => { fireEvent.click(screen.getByText('create task', { selector: 'dialog button' })) })
    screen.getByText('Item not found')
    fireEvent.click(screen.getByText('cancel'))
    screen.getByText('1 picked')
    fireEvent.click(screen.getByText('clear'))
    expect(screen.queryByText(/^\d+ picked$/)).toBeNull()
  })

  it('edits a write-up and deletes items after asking', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'edit' }))
    expect(screen.getByLabelText('Markdown')).toHaveProperty('value', '- [ ] Plan it\nthen do it')
    fireEvent.click(screen.getByText('cancel'))
    expect(screen.queryByLabelText('Markdown')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'edit' }))
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'better' } })
    fetch.mockImplementationOnce(async () => ({ ok: false, status: 413, statusText: 'x', json: async () => ({ error: 'Request body too large' }) }))
    await act(async () => { fireEvent.click(screen.getByText('save')) })
    screen.getByText('Request body too large') // kept open with the error
    await act(async () => { fireEvent.click(screen.getByText('save')) })
    expect(calls('PUT')).toEqual([['/api/tasks/t1/runs/r1/items/2', { text: 'better' }], ['/api/tasks/t1/runs/r1/items/2', { text: 'better' }]])
    expect(screen.queryByLabelText('Markdown')).toBeNull()

    fireEvent.click(screen.getAllByLabelText('pick')[2]) // picked, then deleted: the reload drops the pick
    fireEvent.click(screen.getAllByText('delete')[2])
    screen.getByText('delete this html?')
    payload.runs = [{ ...payload.runs[0], items: items.filter((i) => i.id !== 3) }]
    await act(async () => { fireEvent.click(screen.getByText('delete', { selector: 'dialog button' })) })
    expect(calls('DELETE')).toEqual([['/api/tasks/t1/runs/r1/items/3', undefined]])
    expect(screen.queryByText(/^\d+ picked$/)).toBeNull()
    fireEvent.click(screen.getAllByText('delete')[0])
    screen.getByText('delete this mind map?')
  })

  it('viewers, share pages and plain tasks get no tools', async () => {
    payload.owner = false
    const r = await open()
    screen.getByText(/brainstorm · your agent posts ideas, mockups and mind maps as output$/)
    expect(screen.queryByLabelText('pick')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'node Magic link' })) // read-only node panel
    expect(screen.queryByLabelText('Node label')).toBeNull()
    r.unmount()
    payload = { ...payload, owner: true, task: { ...task } }
    await open()
    expect(screen.queryByLabelText('pick')).toBeNull()
    expect(screen.queryByText(/brainstorm ·/)).toBeNull()
  })
})

describe('creates tasks', () => {
  it('the owner switches it on; tasks created from this one list with their status', async () => {
    payload.children = [{ id: 'c1', title: 'Add login', status: 'draft' }, { id: 'c2', title: '', status: 'done' }]
    payload.task = { ...task, status: 'draft' }
    await open()
    more()
    const box = screen.getByLabelText(/creates tasks/) as HTMLInputElement
    expect(box.checked).toBe(false)
    expect(screen.queryByText(/^creates tasks ·/)).toBeNull()
    fireEvent.click(box)
    await tick()
    expect(puts()).toEqual([{ makes_tasks: true }])
    expect(box.checked).toBe(true)
    screen.getByText(/^creates tasks · your agent splits this spec into draft tasks/)
    screen.getByText('created from this task · 2')
    expect(screen.getByText('Add login').getAttribute('href')).toBe('/t/c1')
    expect(screen.getByText('Untitled task', { selector: '.made-tasks a' }).getAttribute('href')).toBe('/t/c2')
    screen.getByText('done', { selector: '.made-tasks .status' })
  })

  it('the switch is for drafts only; the note stays', async () => {
    payload.task = { ...task, status: 'in_progress', makes_tasks: 1 }
    const r = await open()
    screen.getByText(/^creates tasks ·/)
    more()
    expect(screen.queryByLabelText(/creates tasks/)).toBeNull()
    screen.getByText('copy share link')
    r.unmount()
    payload.task = { ...task, makes_tasks: 1 } // ready
    await open()
    more()
    expect(screen.queryByLabelText(/creates tasks/)).toBeNull()
  })

  it('viewers see the note, not the switch or the list; brainstorms have neither', async () => {
    payload.owner = false
    payload.task = { ...task, makes_tasks: 1 }
    payload.children = [{ id: 'c1', title: 'Add login', status: 'draft' }] // the server sends none to viewers anyway
    const r = await open()
    screen.getByText(/^creates tasks ·/)
    more()
    expect(screen.queryByLabelText(/creates tasks/)).toBeNull()
    r.unmount()
    payload = { ...payload, owner: true, children: 'bad', task: { ...task, brainstorm: 1, makes_tasks: 1 } }
    const b = await open()
    more()
    expect(screen.queryByLabelText(/creates tasks/)).toBeNull()
    expect(screen.queryByText(/^creates tasks ·/)).toBeNull()
    expect(b.container.querySelector('.made-tasks')).toBeNull()
  })
})

describe('output order', () => {
  const run = (over: object) => ({ id: 'run0001', status: 'in_progress', summary: '', created_at: when, finished_at: null, items: [], ...over })
  const log = (id: number, text: string) => ({ id, kind: 'log', data: { text }, created_at: when })

  it('the icon next to “output” puts each run’s newest items first, links still on top; remembered per project', async () => {
    payload.runs = [run({ items: [log(1, 'first'), { id: 2, kind: 'link', data: { url: 'https://x.dev/pr/1', title: 'PR' }, created_at: when }, log(3, 'second'), log(4, 'third')] })]
    const r = await open()
    const order = () => [...document.querySelectorAll('.run-body .log, .run-body .out-link')].map((e) => e.textContent!.replace(/^.*(AM|PM)/, '').replace(/^\d\d:\d\d(:\d\d)?/, ''))
    expect(order()).toEqual(['↗ PR', 'first', 'second', 'third'])
    const toggle = screen.getByRole('button', { name: 'Newest first' })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)
    expect(order()).toEqual(['↗ PR', 'third', 'second', 'first'])
    expect(localStorage.getItem('specdrop:order:p1')).toBe('desc')
    r.unmount()
    await open()
    expect(screen.getByRole('button', { name: 'Newest first' }).getAttribute('aria-pressed')).toBe('true')
    expect(order()).toEqual(['↗ PR', 'third', 'second', 'first'])
    fireEvent.click(screen.getByRole('button', { name: 'Newest first' }))
    expect(localStorage.getItem('specdrop:order:p1')).toBe('asc')
    localStorage.removeItem('specdrop:order:p1')
  })

  it('no toggle without runs', async () => {
    await open()
    expect(screen.queryByRole('button', { name: 'Newest first' })).toBeNull()
  })
})

describe('labels', () => {
  it('the owner adds labels (a new name or one of the project’s) and takes them off; not on templates or for viewers', async () => {
    payload.labels = ['bug']
    payload.project_labels = ['bug', 'ui', 'Docs']
    const r = await open()
    const chips = () => [...document.querySelectorAll('.labels .label')].map((l) => l.textContent)
    expect(chips()).toEqual(['bug×'])
    const input = screen.getByLabelText('Add a label')
    // the project's other labels are offered
    expect([...document.querySelectorAll('datalist option')].map((o) => o.getAttribute('value'))).toEqual(['ui', 'Docs'])
    fireEvent.change(input, { target: { value: '  Perf ' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(puts().at(-1)).toEqual({ labels: ['bug', 'Perf'] })
    expect(chips()).toEqual(['bug×', 'Perf×'])
    expect((input as HTMLInputElement).value).toBe('')
    // typed out in full, it waits for Enter; picked from the list (a replacement), it goes in at once
    fireEvent.input(input, { target: { value: 'ui' }, inputType: 'insertText' })
    expect(puts().at(-1)).toEqual({ labels: ['bug', 'Perf'] })
    fireEvent.input(input, { target: { value: '' }, inputType: 'deleteContentBackward' })
    await act(async () => { fireEvent.input(input, { target: { value: 'ui' }, inputType: 'insertReplacementText' }) })
    expect(puts().at(-1)).toEqual({ labels: ['bug', 'Perf', 'ui'] })
    // one it has already (any case) or blank: nothing to save
    const before = puts().length
    fireEvent.change(input, { target: { value: 'BUG' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(puts()).toHaveLength(before)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'remove label Perf' })) })
    expect(puts().at(-1)).toEqual({ labels: ['bug', 'ui'] })
    expect(chips()).toEqual(['bug×', 'ui×'])
    // a poll keeps the labels as this page has them (a stale answer must not bring Perf back)
    payload.labels = ['bug', 'Perf', 'ui']
    await tick(5000)
    expect(chips()).toEqual(['bug×', 'ui×'])
    fireEvent.change(input, { target: { value: 'taken' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    screen.getByText('Label limit reached (200 per project)')
    expect(chips()).toEqual(['bug×', 'ui×'])
    r.unmount()
    payload.owner = false
    await open()
    expect(document.querySelector('.labels')).toBeNull()
  })

  it('templates have no labels', async () => {
    url = '/api/tasks/t1'
    payload.project = null
    await open(true)
    expect(document.querySelector('.labels')).toBeNull()
  })
})

describe('run clock, copy md, duplicate, .md, c', () => {
  const run = (over: object) => ({ id: 'run0001', status: 'in_progress', summary: '', created_at: when, finished_at: null, items: [], ...over })
  const clock = () => document.querySelector('.run-clock')

  it('a live run ticks how long it runs and since its last update; amber after 15 quiet minutes, not while it waits on you', async () => {
    vi.setSystemTime(Date.parse(when) + 12 * 60e3)
    payload.runs = [run({ last_activity_at: '2026-01-02T03:15:20Z' })]
    await open()
    expect(clock()!.textContent).toBe('running 12m 0s · last update 40s ago')
    await tick(1000)
    expect(clock()!.textContent).toBe('running 12m 1s · last update 41s ago')
    expect(clock()!.classList.contains('idle')).toBe(false)
    payload.runs = [run({ last_activity_at: null })] // runs from before the column: since the start
    vi.setSystemTime(Date.parse(when) + 16 * 60e3)
    await tick(5000)
    expect(clock()!.textContent).toBe('running 16m 5s · last update 16m 5s ago')
    expect(clock()!.classList.contains('idle')).toBe(true)
    payload.runs = [run({ status: 'waiting' })]
    await tick(5000)
    expect(clock()!.classList.contains('idle')).toBe(false)
    payload.runs = [run({ status: 'done', finished_at: when })]
    await tick(5000)
    expect(clock()).toBeNull()
  })

  it('a live run shows the latest % from the agent log on the right of its header', async () => {
    const log = (id: number, text: unknown) => ({ id, kind: 'log', data: { text }, created_at: when })
    payload.task = { ...task, status: 'in_progress' }
    payload.runs = [run({ items: [log(1, '20% · read the spec'), log(2, '45 % · tests pass'), log(3, 'no estimate'), log(4, { x: 1 }),
      { id: 5, kind: 'markdown', data: { text: '90% done' }, created_at: when }] })]
    const r = await open()
    const bar = screen.getByRole('progressbar', { name: 'progress' })
    expect(bar.closest('.run > header')).not.toBeNull()
    expect([bar.textContent, bar.getAttribute('aria-valuenow'), bar.title]).toEqual(['45%', '45', '45 % · tests pass'])
    const comment = (id: number) => ({ id, kind: 'comment', data: { text: 'more' }, created_at: when })
    payload.runs = [run({ items: [comment(1), log(2, '45% · tests pass'), comment(3), comment(4)] })] // 5 less per comment since
    await tick(5000)
    expect(screen.getByRole('progressbar').textContent).toBe('35%')
    payload.runs = [run({ items: [log(1, '10% · start'), ...[2, 3, 4].map(comment)] })]
    await tick(5000)
    expect(screen.getByRole('progressbar').textContent).toBe('0%')
    payload.runs = [run({ items: [log(1, '140% · over')] })]
    await tick(5000)
    expect(screen.getByRole('progressbar').textContent).toBe('100%')
    payload.runs = [run({ items: [log(1, 'started')] })]
    await tick(5000)
    expect(screen.queryByRole('progressbar')).toBeNull()
    r.unmount()
    payload.task = { ...task, status: 'done' }
    payload.runs = [run({ status: 'done', finished_at: when, items: [log(1, '100% · done')] })]
    await open()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('copy md: summary, links, write-ups, files as links through the share id; no logs', async () => {
    const it = (id: number, kind: string, data: object) => ({ id, kind, data, created_at: when })
    payload.runs = [run({ status: 'done', summary: 'Added CSV export', items: [it(1, 'log', { text: 'cloning' }),
      it(2, 'markdown', { text: '## Result\nsee /t/t1 and /files/t1/a/x.txt' }), it(3, 'image', { url: '/files/t1/b/shot.png', name: 'shot.png', caption: 'Login [new]' }),
      it(4, 'link', { url: 'https://github.com/o/r/pull/1', title: 'PR' }), it(5, 'file', { url: '/files/t1/c/out.zip', name: 'out.zip', size: 10 }),
      it(6, 'html', { html: '<p>x', title: 'mock' }), it(7, 'link', { url: 'https://x.dev/' })] }), run({ id: 'run0002', items: [it(8, 'log', { text: 'only logs' })] })]
    await open()
    expect(screen.getAllByRole('button', { name: 'Run actions' })).toHaveLength(1) // a run with only logs has nothing to copy
    fireEvent.click(screen.getByRole('button', { name: 'Run actions' }))
    await act(async () => { fireEvent.click(screen.getByText('copy md')) })
    const o = location.origin
    expect(writeText).toHaveBeenLastCalledWith(`Added CSV export\n\n- [PR](https://github.com/o/r/pull/1)\n- [https://x.dev/](https://x.dev/)\n\n` +
      `## Result\nsee /s/s1 and /files/s1/a/x.txt\n\n[Login \\[new\\]](${o}/files/s1/b/shot.png)\n\n[out.zip](${o}/files/s1/c/out.zip)`)
  })

  it('duplicate opens the copy; .md downloads the plain spec; c copies the prompt', async () => {
    const loc = { href: '', origin: location.origin, pathname: '/t/t1' }
    vi.stubGlobal('location', loc)
    payload.task = { ...task, title: 'a/b: c?' }
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    const md = screen.getByText('download .md')
    expect(md.getAttribute('href')).toBe('/api/tasks/t1/md?plain=1')
    expect(md.getAttribute('download')).toBe('a_b_ c_.md')
    writeFails = true
    await act(async () => { fireEvent.click(screen.getByText('duplicate')) })
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    expect((screen.getByText('duplicate') as HTMLButtonElement).disabled).toBe(false) // failed: try again
    writeFails = false
    await act(async () => { fireEvent.click(screen.getByText('duplicate')) })
    expect(loc.href).toBe('/t/d1')
    await act(async () => { fireEvent.keyDown(document.body, { key: 'c' }) })
    expect(writeText).toHaveBeenLastCalledWith(`Use the specdrop skill to do this task and report results back to it: ${loc.origin}/t/t1`)
  })

  it('viewers and share pages: no duplicate and no c; share pages no .md; templates no duplicate', async () => {
    payload.owner = false
    const r = await open()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    screen.getByText('download .md')
    expect(screen.queryByText('duplicate')).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' }) // an open menu takes letters for its items
    await act(async () => { fireEvent.keyDown(document.body, { key: 'c' }) })
    expect(writeText).not.toHaveBeenCalled()
    r.unmount()
    url = '/api/share/s1'
    payload = { task: { ...task, id: 's1', share_id: undefined }, runs: [], owner: false, project: null }
    const s = render(<TaskPage id="s1" share />)
    await tick()
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
    screen.getByRole('button', { name: 'columns' })
    s.unmount()
    url = '/api/tasks/t1'
    payload = { task: { ...task, title: '' }, runs: [], owner: true, project: null }
    await open(true)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    expect(screen.getByText('download .md').getAttribute('download')).toBe('Untitled template.md')
    expect(screen.queryByText('duplicate')).toBeNull()
  })
})
