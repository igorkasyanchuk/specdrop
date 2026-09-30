import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { Admin, Docs, Login, ProfilePage, ProjectPage, ProjectSettings, Projects, PublicProject, Templates } from './pages.tsx'
import { MeContext } from './shell.tsx'
import type { Me } from './shell.tsx'

type Reply = unknown | ((body: any) => unknown)
class Fail { status: number; error: string; constructor(status: number, error: string) { this.status = status; this.error = error } }
let routes: Record<string, Reply>
let calls: { key: string; body: any }[]
const loc = { href: '', pathname: '/', origin: 'http://sd' }
const me: Me = { id: 'u1', email: 'ann@x.io', admin: 1 }
const when = '2026-01-02T03:04:00Z'

beforeEach(() => {
  vi.useFakeTimers()
  routes = {}
  calls = []
  loc.href = ''
  vi.stubGlobal('location', loc)
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => {}) } })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`
    const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(init.body as string) : undefined
    calls.push({ key, body })
    let r = routes[key] ?? {}
    if (typeof r === 'function') r = await r(body)
    if (r instanceof Fail) return { ok: false, status: r.status, statusText: 'x', json: async () => ({ error: r.error }) }
    return { ok: true, status: 200, statusText: 'OK', json: async () => r }
  }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear() })

const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const mount = async (ui: ReactNode, user: Me = me) => {
  const r = render(<MeContext.Provider value={user}>{ui}</MeContext.Provider>)
  await tick()
  return r
}
// a task row's ⋯ (duplicate, archive, delete) on the project page
const rowMenu = (i = 0) => fireEvent.click(screen.getAllByRole('button', { name: /^Actions: / })[i])
const called = (key: string) => calls.filter((c) => c.key === key)
const confirmDelete = async (action: string) => {
  const dlg = document.querySelector('dialog')!
  await act(async () => { fireEvent.click(within(dlg).getByText(action)) })
}

describe('Projects', () => {
  const rows = [
    { id: 'p1', title: 'Alpha', description: 'web app', tasks: 1, updated_at: when },
    { id: 'p2', title: '', tasks: 3, updated_at: when },
  ]

  it('install block only while there are no projects', async () => {
    routes['GET /api/projects'] = []
    const r = await mount(<Projects />)
    screen.getByText(/no projects yet/)
    const block = r.container.querySelector('.install')!
    within(block as HTMLElement).getByText('curl -fsSL http://sd/install.sh | sh')
    screen.getByText('~/.agents/skills')
    screen.getByText('~/.cursor/skills')
    r.unmount()
    routes['GET /api/projects'] = rows
    const again = await mount(<Projects />)
    expect(again.container.querySelector('.install')).toBeNull()
  })

  it('lists, filters, creates and links to settings', async () => {
    routes['GET /api/projects'] = rows
    routes['POST /api/projects'] = { id: 'new' }
    render(<MeContext.Provider value={me}><Projects /></MeContext.Provider>)
    screen.getByText('Loading…')
    await tick()
    screen.getByText('1 task')
    screen.getByText('3 tasks')
    screen.getByText('Untitled project')
    screen.getByText('web app')
    expect(screen.getByText('Alpha').closest('a')!.getAttribute('href')).toBe('/p/p1')
    expect(screen.queryByText('settings')).toBeNull() // row actions sit in each row's ⋯
    rowMenu(1)
    expect(screen.getByText('settings').getAttribute('href')).toBe('/p/p2/settings')
    expect(screen.queryByText('delete')).toBeNull()

    fireEvent.change(screen.getByPlaceholderText('grep projects…'), { target: { value: 'WEB' } })
    expect(screen.queryByText('Untitled project')).toBeNull()
    fireEvent.change(screen.getByPlaceholderText('grep projects…'), { target: { value: 'zzz' } })
    screen.getByText('nothing matches.')
    fireEvent.change(screen.getByPlaceholderText('grep projects…'), { target: { value: '' } })

    await act(async () => { fireEvent.click(screen.getByText('+ new project')) })
    expect(loc.href).toBe('/p/new/settings') // name it first
  })

  it('icons (or a monogram), agents at work, no dates; sorted by name when picked, remembered', async () => {
    routes['GET /api/projects'] = [
      { id: 'p1', title: 'zeta', tasks: 2, in_progress: 2, waiting: 1, icon: '/files/p1/i/icon.png', updated_at: when },
      { id: 'p2', title: '', tasks: 0, updated_at: when },
      { id: 'p3', title: 'Alpha', tasks: 1, in_progress: 1, updated_at: when },
    ]
    const r = await mount(<Projects />)
    const names = () => [...r.container.querySelectorAll('.task-list .name')].map((n) => n.textContent)
    expect(names()).toEqual(['zeta', 'Untitled project', 'Alpha'])
    expect(r.container.querySelector('img.project-icon')!.getAttribute('src')).toBe('/files/p1/i/icon.png')
    expect([...r.container.querySelectorAll('.project-icon.blank')].map((m) => m.textContent)).toEqual(['·', 'A'])
    screen.getByText('2 in progress')
    screen.getByText('1 asks you')
    screen.getByText('1 in progress')
    expect(r.container.querySelector('.when')).toBeNull() // no dates on the projects page
    fireEvent.change(screen.getByLabelText('Sort projects'), { target: { value: 'name' } })
    expect(names()).toEqual(['Alpha', 'zeta', 'Untitled project'])
    expect(localStorage.getItem('specdrop:sort-name')).toBe('on')
    r.unmount()
    const again = await mount(<Projects />)
    expect([...again.container.querySelectorAll('.task-list .name')].map((n) => n.textContent)).toEqual(['Alpha', 'zeta', 'Untitled project'])
    fireEvent.change(screen.getByLabelText('Sort projects'), { target: { value: 'recent' } })
    expect(localStorage.getItem('specdrop:sort-name')).toBe('off')
  })

  it('empty state', async () => {
    routes['GET /api/projects'] = []
    await mount(<Projects />)
    screen.getByText(/no projects yet/)
  })
})

describe('ProjectPage', () => {
  const data = (tasks: unknown[] = [{ id: 't1', title: 'Do it', status: 'in_progress', updated_at: when, checks: [1, 3], cost: 0.5, summary: 'PR #3',
    run_at: when, finished_at: '2026-01-02T03:06:05Z' }, { id: 't2', title: '', status: 'draft', updated_at: when, summary: '', checks: null }]) =>
    ({ project: { id: 'p1', title: 'Alpha', description: 'desc' }, tasks })

  it('404s a missing project', async () => {
    routes['GET /api/projects/p1?q='] = new Fail(404, 'nope')
    await mount(<ProjectPage id="p1" />)
    screen.getByText('404')
    screen.getByText(/no such project/)
  })

  it('shows loading first', () => {
    render(<ProjectPage id="p1" />)
    screen.getByText('Loading…')
  })

  it('shows name and description, lists and deletes tasks, searches', async () => {
    routes['GET /api/projects/p1?q='] = data()
    routes['GET /api/projects/p1?q=zz'] = data([])
    routes['GET /api/templates'] = []
    await mount(<ProjectPage id="p1" />)
    screen.getByText('in progress', { selector: '.status' })
    screen.getByText('Untitled task')
    screen.getByText('☑ 1/3 · $0.50 · 2m 5s · PR #3') // the last run and the spec's checklist, under the title
    expect(screen.getByText('Untitled task').closest('a')!.querySelector('.row-sub')).toBeNull()
    expect(screen.getByText('Do it').closest('a')!.getAttribute('href')).toBe('/t/t1')

    screen.getByText('Alpha', { selector: 'h1' })
    screen.getByText('desc', { selector: '.description' })
    fireEvent.click(screen.getByLabelText('Project actions'))
    expect(screen.getByText('settings').getAttribute('href')).toBe('/p/p1/settings')
    expect(screen.queryByText('delete project')).toBeNull()
    fireEvent.click(screen.getByLabelText('Project actions'))

    rowMenu()
    fireEvent.click(screen.getByText('copy link')) // in the row's ⋯ now
    await tick()
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('http://sd/t/t1')
    fireEvent.click(screen.getByText('delete'))
    screen.getByText('delete “Do it”?')
    await confirmDelete('delete task')
    expect(called('DELETE /api/tasks/t1')).toHaveLength(1)
    expect(screen.queryByText('Do it')).toBeNull()

    fireEvent.change(screen.getByPlaceholderText('grep tasks…'), { target: { value: 'zz' } })
    await tick(250)
    screen.getByText('nothing matches.')
    fireEvent.change(screen.getByPlaceholderText('grep tasks…'), { target: { value: '' } })
    routes['GET /api/projects/p1?q='] = data([])
    await tick()
    screen.getByText(/no tasks yet/)
  })

  it('creates tasks blank or from a template', async () => {
    routes['GET /api/projects/p1?q='] = data()
    routes['GET /api/templates'] = [{ id: 'tp1', title: 'Bug' }, { id: 'tp2', title: '' }, { id: 'tp3', title: 'Snip', snippet: 1 }]
    routes['POST /api/projects/p1/tasks'] = { id: 'n1' }
    const r = await mount(<ProjectPage id="p1" />)
    expect(screen.queryByTitle('More options')).toBeNull() // templates live only in the new-task dialog
    await act(async () => { fireEvent.click(screen.getByText('+ new task')) })
    expect(called('POST /api/projects/p1/tasks')).toHaveLength(0)
    let dlg = screen.getByRole('dialog', { name: 'New task' })
    within(dlg).getByText('Untitled template')
    expect(within(dlg).queryByText('Snip')).toBeNull() // snippets are inserted with /snippet, not picked as a task
    expect(within(dlg).getByText('manage templates →').getAttribute('href')).toBe('/templates')
    await act(async () => { fireEvent.click(within(dlg).getByText('blank task')) })
    expect(called('POST /api/projects/p1/tasks')[0].body).toBeUndefined()
    expect(loc.href).toBe('/t/n1')
    expect((within(dlg).getByText('Bug') as HTMLButtonElement).disabled).toBe(true) // one create at a time
    r.unmount()

    await mount(<ProjectPage id="p1" />)
    await act(async () => { fireEvent.click(screen.getByText('+ new task')) })
    dlg = screen.getByRole('dialog', { name: 'New task' })
    await act(async () => { fireEvent.click(within(dlg).getByText('Bug')) })
    expect(called('POST /api/projects/p1/tasks')[1].body).toMatchObject({ template: 'tp1' })
  })

  it('tabs: tasks | brainstorms, each with its own list, search, archive and new button', async () => {
    routes['GET /api/projects/p1?q='] = data([{ id: 't1', title: 'Do it', status: 'draft', updated_at: when },
      { id: 'b1', title: 'Ideas', status: 'draft', brainstorm: 1, updated_at: when }, { id: 'b2', title: 'Old', status: 'archived', brainstorm: 1, updated_at: when }])
    routes['POST /api/projects/p1/tasks'] = new Fail(409, 'full')
    await mount(<ProjectPage id="p1" />)
    expect(screen.getByRole('tab', { name: 'tasks 1' }).getAttribute('aria-selected')).toBe('true')
    screen.getByText('Do it')
    expect(screen.queryByText('Ideas')).toBeNull()
    expect(screen.queryByRole('button', { name: /^archived/ })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'brainstorms 1' }))
    screen.getByText('Ideas')
    expect(screen.queryByText('Do it')).toBeNull()
    screen.getByPlaceholderText('grep brainstorms…')
    fireEvent.click(screen.getByRole('button', { name: /^Filter by status/ }))
    fireEvent.click(screen.getByRole('button', { name: 'archived 1' }))
    screen.getByText('Old')
    rowMenu()
    fireEvent.click(screen.getByText('delete'))
    screen.getByText('delete brainstorm')
    fireEvent.click(screen.getByText('cancel'))
    await act(async () => { fireEvent.click(screen.getByText('+ new brainstorm')) })
    expect((screen.getByText('+ new brainstorm') as HTMLButtonElement).disabled).toBe(false) // failed: try again
    routes['POST /api/projects/p1/tasks'] = { id: 'b3' }
    await act(async () => { fireEvent.click(screen.getByText('+ new brainstorm')) })
    expect(called('POST /api/projects/p1/tasks').map((c) => c.body)).toEqual([{ brainstorm: true }, { brainstorm: true }])
    expect(loc.href).toBe('/t/b3')
    fireEvent.click(screen.getByRole('tab', { name: 'tasks 1' }))
    screen.getByText('+ new task')
  })

  it('notes tab: the project’s notes, + new note in the project, delete after asking; #notes opens it', async () => {
    routes['GET /api/projects/p1?q='] = { ...data(), notes: [{ id: 'n1', title: 'Deploy steps', updated_at: when }, { id: 'n2', title: '', updated_at: when }] }
    routes['POST /api/notes'] = { id: 'n3' }
    await mount(<ProjectPage id="p1" />)
    fireEvent.click(screen.getByRole('tab', { name: 'notes 2' }))
    expect(loc.href).toBe('')
    expect(screen.getByText('Deploy steps').closest('a')!.getAttribute('href')).toBe('/notes/n1')
    screen.getByText('Untitled note')
    expect(screen.queryByText('Do it')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Filter by status/ })).toBeNull()
    screen.getByPlaceholderText('grep notes…')
    fireEvent.click(screen.getAllByText('delete')[0])
    screen.getByText('delete “Deploy steps”?')
    await confirmDelete('delete note')
    expect(called('DELETE /api/tasks/n1')).toHaveLength(1)
    screen.getByRole('tab', { name: 'notes 1' })
    await act(async () => { fireEvent.click(screen.getByText('+ new note')) })
    expect(called('POST /api/notes')[0].body).toEqual({ project: 'p1' })
    expect(loc.href).toBe('/notes/n3')
    cleanup()
    routes['GET /api/projects/p1?q='] = data()
    Object.assign(loc, { hash: '#notes' })
    await mount(<ProjectPage id="p1" />).finally(() => Object.assign(loc, { hash: '' }))
    screen.getByText(/no notes yet/)
    fireEvent.keyDown(document.body, { key: 'n' }) // n: a new note on this tab
    await tick()
    expect(called('POST /api/notes')).toHaveLength(2)
  })

  it('files tab: upload (button or drop), list, rename, copy link, delete; n uploads; errors per file', async () => {
    const f1 = { id: 'f1', name: 'shot.png', url: '/files/p1/a/shot.png', size: 2048, mime: 'image/png', created_at: when, updated_at: when }
    routes['GET /api/projects/p1?q='] = { ...data(), files: [f1], project: { id: 'p1', title: 'Alpha', description: '', icon: '/files/p1/i/icon.png', share_id: 'pub1' } }
    routes['POST /api/projects/p1/files'] = (body: FormData) => ((body.get('file') as File).name === 'huge.zip' ? new Fail(413, 'File larger than 10MB')
      : { id: 'f2', name: (body.get('file') as File).name, url: '/files/p1/b/brief.pdf', size: 10, mime: 'application/pdf', created_at: when, updated_at: when })
    const r = await mount(<ProjectPage id="p1" />)
    expect(r.container.querySelector('.task-head img.project-icon')!.getAttribute('src')).toBe('/files/p1/i/icon.png')
    fireEvent.click(screen.getByLabelText('Project actions'))
    expect(screen.getByText('public page ↗').getAttribute('href')).toBe('/pub/pub1')
    fireEvent.click(screen.getByLabelText('Project actions'))
    fireEvent.click(screen.getByRole('tab', { name: /files/ }))
    expect(loc.href).toBe('')
    const link = screen.getByText('shot.png').closest('a')!
    expect([link.getAttribute('href'), link.getAttribute('download')]).toEqual(['/files/p1/a/shot.png', 'shot.png'])
    screen.getByText('2 KB · image/png')
    expect(r.container.querySelector('img.file-thumb')!.getAttribute('src')).toBe('/files/p1/a/shot.png')
    expect(screen.queryByLabelText('Filter by status: all')).toBeNull()
    const input = screen.getByLabelText('Upload files') as HTMLInputElement
    const click = vi.spyOn(input, 'click')
    fireEvent.keyDown(window, { key: 'n' })
    expect(click).toHaveBeenCalled()
    await act(async () => { fireEvent.change(input, { target: { files: [new File(['x'], 'brief.pdf'), new File(['x'], 'huge.zip')] } }) })
    await tick()
    screen.getByText('brief.pdf')
    screen.getByText('huge.zip: File larger than 10MB')
    expect(r.container.querySelector('.file-ext')!.textContent).toBe('pdf')
    const zone = r.container.querySelector('.drop-zone')!
    fireEvent.dragOver(zone)
    expect(zone.className).toContain('over')
    await act(async () => { fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'drop.txt')] } }) })
    await tick()
    expect(called('POST /api/projects/p1/files')).toHaveLength(3)
    expect(zone.className).not.toContain('over')
    // rename in a dialog; copy its link; delete after asking
    routes['PUT /api/projects/p1/files/f1'] = { ok: true }
    rowMenu(2)
    fireEvent.click(screen.getByText('rename'))
    fireEvent.change(screen.getByLabelText('File name'), { target: { value: ' final.png ' } })
    await act(async () => { fireEvent.click(screen.getByText('save')) })
    expect(called('PUT /api/projects/p1/files/f1')[0].body).toEqual({ name: 'final.png' })
    screen.getByText('final.png')
    routes['PUT /api/projects/p1/files/f1'] = new Fail(400, 'name: 1 to 200 characters')
    rowMenu(2)
    fireEvent.click(screen.getByText('rename'))
    await act(async () => { fireEvent.click(screen.getByText('save')) })
    screen.getByText('name: 1 to 200 characters')
    fireEvent.click(screen.getByText('cancel'))
    rowMenu(2)
    fireEvent.click(screen.getByText('copy link'))
    await tick()
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('http://sd/files/p1/a/shot.png')
    fireEvent.click(screen.getByText('delete')) // a copy keeps the menu open
    await confirmDelete('delete file')
    expect(called('DELETE /api/projects/p1/files/f1')).toHaveLength(1)
    expect(screen.queryByText('final.png')).toBeNull()
  })

  it('files tab: empty text, #files opens it', async () => {
    location.hash = '#files'
    routes['GET /api/projects/p1?q='] = data()
    await mount(<ProjectPage id="p1" />)
    screen.getByText(/no files yet/)
    location.hash = ''
  })

  it('#brainstorms opens that tab; empty and all-archived texts', async () => {
    Object.assign(loc, { hash: '#brainstorms' })
    routes['GET /api/projects/p1?q='] = data([{ id: 't1', title: 'Do it', status: 'draft', updated_at: when }])
    const r = await mount(<ProjectPage id="p1" />).finally(() => Object.assign(loc, { hash: '' }))
    screen.getByText(/no brainstorms yet/)
    r.unmount()
    routes['GET /api/projects/p1?q='] = data([{ id: 'b2', title: 'Old', status: 'archived', brainstorm: 1, updated_at: when }])
    Object.assign(loc, { hash: '#brainstorms' })
    await mount(<ProjectPage id="p1" />).finally(() => Object.assign(loc, { hash: '' }))
    screen.getByText('every brainstorm here is archived.')
  })

  it('new-task dialog: loading, empty on error, failed create re-enables, cancel closes', async () => {
    routes['GET /api/projects/p1?q='] = data()
    let fail!: () => void
    routes['GET /api/templates'] = () => new Promise((_, rej) => { fail = () => rej(new Error('x')) })
    routes['POST /api/projects/p1/tasks'] = new Fail(409, 'full')
    await mount(<ProjectPage id="p1" />)
    expect(called('GET /api/templates')).toHaveLength(0)
    fireEvent.click(screen.getByText('+ new task'))
    screen.getByText('loading…')
    await act(async () => fail())
    screen.getByText('no templates yet')
    await act(async () => { fireEvent.click(screen.getByText('blank task')) })
    expect((screen.getByText('blank task') as HTMLButtonElement).disabled).toBe(false)
    expect(loc.href).toBe('')
    fireEvent.click(screen.getByText('cancel'))
    expect(screen.queryByRole('dialog', { name: 'New task' })).toBeNull()
    fireEvent.click(screen.getByText('+ new task'))
    fireEvent.click(screen.getByRole('dialog', { name: 'New task' })) // backdrop
    expect(screen.queryByRole('dialog', { name: 'New task' })).toBeNull()
  })

  it('duplicate a row, n for a new task or brainstorm, archive every done one after asking', async () => {
    const t = (id: string, status: string, brainstorm = 0) => ({ id, title: id, status, brainstorm, updated_at: when })
    routes['GET /api/projects/p1?q='] = data([t('d1', 'done'), t('d2', 'done'), t('r1', 'draft'), t('b1', 'done', 1)])
    routes['GET /api/projects/p1?q=zz'] = data([t('d1', 'done')])
    routes['GET /api/templates'] = []
    routes['POST /api/projects/p1/tasks'] = { id: 'n1' }
    await mount(<ProjectPage id="p1" />)
    await act(async () => { fireEvent.keyDown(document.body, { key: 'n' }) })
    screen.getByRole('dialog', { name: 'New task' })
    fireEvent.click(screen.getByText('cancel'))

    const more = () => fireEvent.click(screen.getByLabelText('Project actions'))
    more()
    await act(async () => { fireEvent.click(screen.getByText('archive done tasks (2)')) })
    screen.getByText('archive 2 done tasks?')
    await act(async () => { fireEvent.click(within(document.querySelector('dialog')!).getByText('archive')) })
    expect(called('POST /api/projects/p1/archive-done')[0].body).toEqual({ brainstorm: false })
    more()
    expect(screen.queryByText(/archive done/)).toBeNull()
    more()
    expect(screen.queryByText('d1')).toBeNull() // archived: behind their filter

    fireEvent.change(screen.getByPlaceholderText('grep tasks…'), { target: { value: 'zz' } })
    await tick(250)
    more()
    expect(screen.queryByText(/archive done/)).toBeNull() // a search would undercount what the server archives
    more()

    fireEvent.change(screen.getByPlaceholderText('grep tasks…'), { target: { value: '' } })
    await tick()
    fireEvent.click(screen.getByRole('tab', { name: /brainstorms/ }))
    more()
    await act(async () => { fireEvent.click(screen.getByText('archive done brainstorms (1)')) })
    screen.getByText('archive 1 done brainstorm?')
    await act(async () => { fireEvent.click(within(document.querySelector('dialog')!).getByText('archive')) })
    expect(called('POST /api/projects/p1/archive-done')[1].body).toEqual({ brainstorm: true })
    await act(async () => { fireEvent.keyDown(document.body, { key: 'n' }) })
    expect(called('POST /api/projects/p1/tasks')[0].body).toEqual({ brainstorm: true })
    expect(loc.href).toBe('/t/n1')
  })

  it('duplicate opens the copy; a failed one re-enables the buttons', async () => {
    routes['GET /api/projects/p1?q='] = data()
    routes['POST /api/tasks/t2/duplicate'] = new Fail(409, 'full')
    routes['POST /api/tasks/t1/duplicate'] = { id: 'c1' }
    await mount(<ProjectPage id="p1" />)
    rowMenu(1)
    await act(async () => { fireEvent.click(screen.getByText('duplicate')) })
    expect(loc.href).toBe('')
    rowMenu(0)
    expect((screen.getByText('duplicate') as HTMLButtonElement).disabled).toBe(false)
    await act(async () => { fireEvent.click(screen.getByText('duplicate')) })
    expect(loc.href).toBe('/t/c1')
  })

  it('untitled, no description', async () => {
    routes['GET /api/projects/p1?q='] = { project: { id: 'p1', title: '', description: '' }, tasks: [] }
    const r = await mount(<ProjectPage id="p1" />)
    screen.getByText('Untitled project', { selector: 'h1 span' })
    expect(r.container.querySelector('.description')).toBeNull()
  })
})

describe('archive', () => {
  it('projects page hides archived ones and links to them; archive and unarchive', async () => {
    routes['GET /api/projects'] = [
      { id: 'p1', title: 'Live', tasks: 1, archived: 0, updated_at: when },
      { id: 'p2', title: 'Old', tasks: 2, archived: 1, updated_at: when },
    ]
    const r = await mount(<Projects />)
    expect(screen.queryByText('Old')).toBeNull()
    expect(screen.getByText('archived (1)').getAttribute('href')).toBe('/archived')
    rowMenu()
    fireEvent.click(screen.getByText('archive'))
    screen.getByText('archive “Live”?')
    expect(called('PUT /api/projects/p1')).toHaveLength(0) // asks first
    await confirmDelete('archive project')
    expect(called('PUT /api/projects/p1')[0].body).toEqual({ archived: true })
    expect(screen.queryByText('Live')).toBeNull()
    screen.getByText('archived (2)')
    r.unmount()

    await mount(<Projects archived />)
    screen.getByText('archived projects', { selector: 'h1' })
    screen.getByText('Old')
    expect(screen.queryByText('+ new project')).toBeNull()
    rowMenu()
    await act(async () => { fireEvent.click(screen.getByText('unarchive')) })
    expect(called('PUT /api/projects/p2')[0].body).toEqual({ archived: false })
    screen.getByText('no archived projects.')
  })

  it('project page shows its links, labelled by host or GitHub repo', async () => {
    routes['GET /api/projects/p1?q='] = { project: { id: 'p1', title: 'Alpha', description: '', archived: 0,
      website: 'https://www.app.dev/', github: 'https://github.com/o/r/', link: 'not a url' }, tasks: [] }
    await mount(<ProjectPage id="p1" />)
    const links = [...document.querySelectorAll<HTMLAnchorElement>('.project-links a')]
    expect(links.map((a) => [a.textContent, a.getAttribute('href'), a.rel])).toEqual([
      ['site app.dev ↗', 'https://www.app.dev/', 'noopener noreferrer'],
      ['github o/r ↗', 'https://github.com/o/r/', 'noopener noreferrer'],
      ['link not a url ↗', 'not a url', 'noopener noreferrer'],
    ])
  })

  it('project page: status filter popover, archived tasks behind their filter, archive and unarchive a task', async () => {
    localStorage.setItem('specdrop:filter:p1', 'failed')
    routes['GET /api/projects/p1?q='] = { project: { id: 'p1', title: 'Alpha', description: '', archived: 1 }, tasks: [
      { id: 't1', title: 'Live task', status: 'ready', updated_at: when },
      { id: 't2', title: 'Old task', status: 'archived', updated_at: when },
    ] }
    await mount(<ProjectPage id="p1" />)
    screen.getByText(/archived project/)
    // the filter is remembered per project and sits behind the funnel; one that matches nothing still shows, pressed
    const filter = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: /^Filter by status/ }))
      fireEvent.click(screen.getByRole('button', { name }))
    }
    expect(screen.queryByRole('button', { name: 'all 1' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Filter by status: failed' }))
    expect(screen.getByRole('button', { name: 'failed 0' }).getAttribute('aria-pressed')).toBe('true')
    screen.getByText('nothing matches.')
    expect(screen.queryByRole('button', { name: /^done/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'all 1' }))
    expect(screen.queryByRole('button', { name: 'all 1' })).toBeNull() // picking one closes the popover
    expect(localStorage.getItem('specdrop:filter:p1')).toBe('all')
    screen.getByRole('button', { name: 'Filter by status: all' })
    screen.getByText('Live task')
    expect(screen.queryByText('Old task')).toBeNull()
    filter('archived 1')
    screen.getByText('Old task')
    expect(screen.queryByText('Live task')).toBeNull()
    rowMenu()
    await act(async () => { fireEvent.click(screen.getByText('unarchive')) })
    expect(called('PUT /api/tasks/t2')[0].body).toEqual({ status: 'draft' })
    filter('all 2')
    rowMenu()
    fireEvent.click(screen.getByText('archive', { selector: 'button' }))
    expect(called('PUT /api/tasks/t1')).toHaveLength(0)
    await confirmDelete('archive task')
    expect(called('PUT /api/tasks/t1')[0].body).toEqual({ status: 'archived' })
    expect(screen.queryByText('Live task')).toBeNull()
    rowMenu()
    fireEvent.click(screen.getByText('archive', { selector: 'button' }))
    await confirmDelete('archive task')
    screen.getByText('every task here is archived.')
  })

  it('project page: labels on the rows and a label filter in the funnel, remembered, counted with the status filter', async () => {
    localStorage.setItem('specdrop:label:p1', 'gone') // deleted since: filters nothing
    routes['GET /api/projects/p1?q='] = { project: { id: 'p1', title: 'Alpha', description: '', archived: 0 }, tasks: [
      { id: 't1', title: 'Fix login', status: 'ready', updated_at: when, labels: ['bug', 'ui'] },
      { id: 't2', title: 'Add CSV', status: 'draft', updated_at: when, labels: ['ui'] },
      { id: 't3', title: 'Old bug', status: 'archived', updated_at: when, labels: ['bug'] },
      { id: 't4', title: 'Shipped', status: 'done', updated_at: when, labels: ['ui'] },
    ], labels: [{ id: 1, name: 'bug', tasks: 2 }, { id: 2, name: 'ui', tasks: 2 }, { id: 3, name: 'unused', tasks: 0 }] }
    await mount(<ProjectPage id="p1" />)
    const row = screen.getByText('Fix login').closest('li')!
    expect([...row.querySelectorAll('.label')].map((l) => l.textContent)).toEqual(['bug', 'ui'])
    screen.getByText('Add CSV')
    const funnel = () => fireEvent.click(screen.getByRole('button', { name: /^Filter by status/ }))
    funnel()
    // unused labels and ones no row in this status has stay out
    expect(screen.getByRole('button', { name: 'any label' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: /#unused/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '#bug 1' }))
    expect(localStorage.getItem('specdrop:label:p1')).toBe('bug')
    screen.getByRole('button', { name: 'Filter by status: all, label: bug' })
    expect(document.querySelector('.menu.filter.active')).not.toBeNull()
    screen.getByText('Fix login')
    expect(screen.queryByText('Add CSV')).toBeNull()
    fireEvent.click(screen.getByLabelText('Project actions'))
    screen.getByText('archive done tasks (1)') // the server archives every done one, labelled or not
    funnel()
    screen.getByRole('button', { name: 'archived 1' }) // status counts follow the label
    expect(screen.queryByRole('button', { name: /^draft/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'archived 1' }))
    screen.getByText('Old bug')
    funnel()
    expect(screen.queryByRole('button', { name: /#ui/ })).toBeNull() // no archived task has it
    fireEvent.click(screen.getByRole('button', { name: 'any label' }))
    expect(localStorage.getItem('specdrop:label:p1')).toBeNull()
    screen.getByText('Old bug')
  })

  it('settings archive and unarchive the project', async () => {
    routes['GET /api/projects/p1'] = { project: { id: 'p1', title: 'Alpha', description: '', archived: 0 }, tasks: [] }
    await mount(<ProjectSettings id="p1" />)
    fireEvent.click(screen.getByText('archive project'))
    screen.getByText('archive “Alpha”?')
    fireEvent.click(screen.getByText('cancel'))
    expect(called('PUT /api/projects/p1')).toHaveLength(0)
    fireEvent.click(screen.getByText('archive project'))
    await confirmDelete('archive project')
    expect(called('PUT /api/projects/p1')[0].body).toEqual({ archived: true })
    await act(async () => { fireEvent.click(screen.getByText('unarchive project')) })
    expect(called('PUT /api/projects/p1')[1].body).toEqual({ archived: false })
  })
})

describe('project stats', () => {
  const data = { project: { id: 'p1', title: 'Alpha', description: '' }, tasks: [] }
  const base = { done_week: 2, runs: 4, failed: 1, avg_seconds: 125, avg_tokens: 1500.4, cost: 2 }

  it('no finished runs: nothing shown', async () => {
    routes['GET /api/projects/p1?q='] = data
    routes['GET /api/projects/p1/stats'] = { done_week: 0, runs: 0, failed: null, avg_seconds: null, avg_tokens: null, cost: null, agents: [] }
    await mount(<ProjectPage id="p1" />)
    expect(document.querySelector('.project-stats')).toBeNull()
  })

  it('totals and a per-agent table', async () => {
    routes['GET /api/projects/p1?q='] = data
    routes['GET /api/projects/p1/stats'] = { ...base, agents: [
      { agent: 'claude-code', model: 'opus', runs: 3, failed: 0, avg_seconds: 60, avg_tokens: 2000, cost: 2 },
      { agent: '', model: '', runs: 1, failed: 1, avg_seconds: null, avg_tokens: null, cost: null },
    ] }
    await mount(<ProjectPage id="p1" />)
    screen.getByText('runs · 2 done this week · 25% failed')
    screen.getByText('2m 5s')
    screen.getByText('$2.00', { selector: '.stat-value' })
    screen.getByText(`${(1500).toLocaleString()} tokens avg`)
    const rows = document.querySelectorAll('table.agents tbody tr')
    expect(rows[0].textContent).toBe(`claude-codeopus30%1m 0s${(2000).toLocaleString()}$2.00`)
    expect(rows[1].textContent).toBe('unknown–1100%–––')
  })

  it('runs without agent names: a hint instead of the table', async () => {
    routes['GET /api/projects/p1?q='] = data
    routes['GET /api/projects/p1/stats'] = { ...base, avg_tokens: null, cost: null, agents: [{ agent: '', model: '', runs: 4, failed: 1, avg_seconds: 5, avg_tokens: null, cost: null }] }
    await mount(<ProjectPage id="p1" />)
    expect(document.querySelector('table.agents')).toBeNull()
    screen.getByText(/get compared here/)
    screen.getByText('–', { selector: '.stat-value' })
  })
})

describe('ProjectSettings', () => {
  const project = { id: 'p1', title: 'Alpha', description: 'desc' }

  it('404s a missing project, loads first, other errors are 500s', async () => {
    routes['GET /api/projects/p1'] = new Fail(404, 'nope')
    const r = render(<ProjectSettings id="p1" />)
    screen.getByText('Loading…')
    await tick()
    screen.getByText(/no such project/)
    r.unmount()
    routes['GET /api/projects/p1'] = new Fail(500, 'boom')
    await mount(<ProjectSettings id="p1" />)
    screen.getByText('500')
    screen.getByText(/boom/)
  })

  it('a new project (no name yet) opens with its name field focused', async () => {
    routes['GET /api/projects/p1'] = { project: { ...project, title: '' }, tasks: [] }
    await mount(<ProjectSettings id="p1" />)
    expect(document.activeElement).toBe(screen.getByLabelText('name'))
  })

  it('edits name and description with autosave', async () => {
    routes['GET /api/projects/p1'] = { project, tasks: [] }
    await mount(<ProjectSettings id="p1" />)
    expect(screen.getByText('Alpha', { selector: '.crumb' }).getAttribute('href')).toBe('/p/p1')
    expect(document.activeElement).not.toBe(screen.getByLabelText('name')) // named already: only a new project's name takes focus
    screen.getByText('SPECDROP_DEFAULT_PROJECT_UUID=p1') // for a repo's .env: "add a specdrop task" lands here
    fireEvent.change(screen.getByLabelText('name'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('description'), { target: { value: 'new desc' } })
    fireEvent.change(screen.getByLabelText('agent context'), { target: { value: 'Repo: o/r' } })
    // a link typed without its scheme is saved with https://
    fireEvent.change(screen.getByLabelText('GitHub repo'), { target: { value: 'github.com/o/r' } })
    fireEvent.change(screen.getByLabelText('website'), { target: { value: 'http://o.dev' } })
    expect((screen.getByLabelText('GitHub repo') as HTMLInputElement).value).toBe('github.com/o/r')
    screen.getByText('saving…')
    screen.getByText('Untitled project', { selector: '.crumb' })
    fireEvent.submit(screen.getByLabelText('name').closest('form')!)
    await tick(700)
    expect(called('PUT /api/projects/p1')[0].body).toEqual({
      title: '', description: 'new desc', agent_context: 'Repo: o/r', github: 'https://github.com/o/r', website: 'http://o.dev' })
    // a link that can't be a URL is marked and kept out of the save, so it can't hold the other fields back
    fireEvent.change(screen.getByLabelText('other link'), { target: { value: 'https://a b' } })
    expect(screen.getByLabelText('other link').getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(screen.getByLabelText('other link'), { target: { value: 'x'.repeat(495) } }) // over 500 with https://
    fireEvent.change(screen.getByLabelText('description'), { target: { value: 'still saves' } })
    await tick(700)
    expect(called('PUT /api/projects/p1')[1].body).toEqual({ description: 'still saves' })
    fireEvent.change(screen.getByLabelText('other link'), { target: { value: '' } })
    expect(screen.getByLabelText('other link').getAttribute('aria-invalid')).toBe('false')
    await tick(700)
    expect(called('PUT /api/projects/p1')[2].body).toEqual({ link: '' })
    screen.getByText('saved')
  })

  it('auto-archive: never, or after one of the fixed day counts', async () => {
    routes['GET /api/projects/p1'] = { project: { ...project, auto_archive: 0 }, tasks: [] }
    await mount(<ProjectSettings id="p1" />)
    const pick = screen.getByLabelText('auto-archive done tasks') as HTMLSelectElement
    expect([...pick.options].map((o) => o.textContent)).toEqual(['never', 'after 1 day', ...[2, 3, 5, 7, 10, 14, 30].map((d) => `after ${d} days`)])
    expect(pick.value).toBe('0')
    fireEvent.change(pick, { target: { value: '7' } })
    expect(pick.value).toBe('7')
    await tick(700)
    expect(called('PUT /api/projects/p1')[0].body).toEqual({ auto_archive: 7 })
  })

  it('lists the labels with their task counts and deletes one after asking', async () => {
    routes['GET /api/projects/p1'] = { project, tasks: [], labels: [{ id: 1, name: 'bug', tasks: 2 }, { id: 2, name: 'idea', tasks: 0 }] }
    await mount(<ProjectSettings id="p1" />)
    const rows = () => [...document.querySelectorAll('.label-list li')].map((li) => li.textContent)
    expect(rows()).toEqual(['bug2 tasksdelete', 'idea0 tasksdelete'])
    fireEvent.click(within(document.querySelector('.label-list li')!).getByText('delete'))
    screen.getByText('delete label “bug”?')
    screen.getByText('It comes off 2 tasks; the tasks stay.')
    await confirmDelete('delete label')
    expect(called('DELETE /api/projects/p1/labels/1')).toHaveLength(1)
    expect(rows()).toEqual(['idea0 tasksdelete'])
    fireEvent.click(screen.getByText('delete', { selector: '.label-list button' }))
    screen.getByText('No task has it.')
    await confirmDelete('delete label')
    screen.getByText('no labels yet')
  })

  it('icon: upload, from the website (needs one), remove; errors shown', async () => {
    routes['GET /api/projects/p1'] = { project: { ...project, website: '' }, tasks: [] }
    routes['POST /api/projects/p1/icon'] = (body: unknown) => (body instanceof FormData ? { icon: '/files/p1/a/icon.png' } : new Fail(502, 'No icon found on the website'))
    const r = await mount(<ProjectSettings id="p1" />)
    expect(r.container.querySelector('.icon-row .project-icon.blank')!.textContent).toBe('A')
    expect(screen.getByText('from website').closest('button')!.disabled).toBe(true)
    await act(async () => { fireEvent.change(screen.getByLabelText('Upload an icon'), { target: { files: [new File(['x'], 'i.png', { type: 'image/png' })] } }) })
    await tick()
    expect(r.container.querySelector('.icon-row img')!.getAttribute('src')).toBe('/files/p1/a/icon.png')
    fireEvent.change(screen.getByLabelText('website'), { target: { value: 'site.dev' } })
    expect(screen.getByText('from website').closest('button')!.disabled).toBe(true) // until the website is saved
    await tick(700)
    await act(async () => { fireEvent.click(screen.getByText('from website')) })
    await tick()
    expect(called('POST /api/projects/p1/icon').at(-1)!.body).toEqual({ from: 'website' })
    screen.getByText('No icon found on the website')
    routes['DELETE /api/projects/p1/icon'] = { ok: true }
    await act(async () => { fireEvent.click(screen.getByText('remove')) })
    await tick()
    expect(r.container.querySelector('.icon-row img')).toBeNull()
    expect(screen.queryByText('No icon found on the website')).toBeNull()
  })

  it('public page: on shows its link, off stops it', async () => {
    routes['GET /api/projects/p1'] = { project, tasks: [] }
    routes['PUT /api/projects/p1'] = (b: { public?: boolean }) => ({ ok: true, share_id: b.public ? 'pub1' : null })
    await mount(<ProjectSettings id="p1" />)
    const box = screen.getByLabelText('public page') as HTMLInputElement
    expect(box.checked).toBe(false)
    await act(async () => { fireEvent.click(box) })
    screen.getByText('http://sd/pub/pub1')
    expect(screen.getByText('open ↗').getAttribute('href')).toBe('http://sd/pub/pub1')
    await act(async () => { fireEvent.click(box) })
    expect(calls.filter((c) => c.key === 'PUT /api/projects/p1').map((c) => c.body)).toEqual([{ public: true }, { public: false }])
    expect(screen.queryByText('http://sd/pub/pub1')).toBeNull()
    routes['PUT /api/projects/p1'] = new Fail(500, 'Internal error')
    await act(async () => { fireEvent.click(box) })
    screen.getByText('Internal error')
    expect(box.checked).toBe(false)
  })

  it('deletes the project', async () => {
    routes['GET /api/projects/p1'] = { project, tasks: [] }
    await mount(<ProjectSettings id="p1" />)
    fireEvent.click(screen.getByText('delete project'))
    screen.getByText('delete “Alpha”?')
    fireEvent.click(within(document.querySelector('dialog')!).getByText('cancel'))
    expect(document.querySelector('dialog')).toBeNull()
    fireEvent.click(screen.getByText('delete project'))
    await confirmDelete('delete project')
    expect(called('DELETE /api/projects/p1')).toHaveLength(1)
    expect(loc.href).toBe('/')
  })
})

describe('PublicProject', () => {
  it('the project’s notes and brainstorms, each to its share page; 404 when off', async () => {
    routes['GET /api/pub/s1'] = { project: { title: 'Open', description: 'about it' },
      notes: [{ id: 'ns', title: 'Runbook', updated_at: when }], brainstorms: [{ id: 'bs', title: '', status: 'done', updated_at: when }] }
    const r = render(<MeContext.Provider value={null}><PublicProject id="s1" /></MeContext.Provider>)
    screen.getByText('Loading…')
    await tick()
    screen.getByText('Open', { selector: 'h1' })
    screen.getByText('about it')
    expect(screen.getByText('Runbook').closest('a')!.getAttribute('href')).toBe('/s/ns')
    expect(screen.getByText('Untitled brainstorm').closest('a')!.getAttribute('href')).toBe('/s/bs')
    screen.getByText('done', { selector: '.status' })
    r.unmount()
    routes['GET /api/pub/s2'] = { project: { title: '', description: '' }, notes: [], brainstorms: [] }
    const empty = await mount(<PublicProject id="s2" />, null)
    screen.getByText('Untitled project', { selector: 'h1' })
    screen.getByText('no notes')
    screen.getByText('no brainstorms')
    empty.unmount()
    routes['GET /api/pub/gone'] = new Fail(404, 'Not found')
    await mount(<PublicProject id="gone" />, null)
    screen.getByText(/no such page/)
  })
})

describe('Docs', () => {
  it('setup and how-to, log in link when logged out', async () => {
    await mount(<Docs />, null)
    screen.getByText('curl -fsSL http://sd/install.sh | sh')
    screen.getByText('~/.cursor/skills')
    screen.getByText('follow-ups')
    expect(screen.getByText('log in →').getAttribute('href')).toBe('/login')
  })

  it('no log in link for users', async () => {
    await mount(<Docs />)
    expect(screen.queryByText('log in →')).toBeNull()
  })
})

describe('Templates', () => {
  it('lists, searches, creates and deletes', async () => {
    routes['GET /api/templates?q='] = [{ id: 'tp1', title: 'Bug', updated_at: when }, { id: 'tp2', title: '', updated_at: when }]
    routes['GET /api/templates?q=zz'] = []
    routes['POST /api/templates'] = { id: 'tp3' }
    render(<MeContext.Provider value={me}><Templates /></MeContext.Provider>)
    screen.getByText('Loading…')
    await tick()
    expect(screen.getByText('Bug').closest('a')!.getAttribute('href')).toBe('/templates/tp1')
    fireEvent.click(screen.getAllByText('delete')[0])
    await confirmDelete('delete template')
    expect(called('DELETE /api/tasks/tp1')).toHaveLength(1)
    expect(screen.queryByText('Bug')).toBeNull()

    fireEvent.change(screen.getByPlaceholderText('grep templates…'), { target: { value: 'zz' } })
    await tick(250)
    screen.getByText('nothing matches.')

    await act(async () => { fireEvent.click(screen.getByText('+ new template')) })
    expect(loc.href).toBe('/templates/tp3')
  })

  it('empty state', async () => {
    routes['GET /api/templates?q='] = []
    await mount(<Templates />)
    screen.getByText(/no templates yet/)
  })
  it('notes: the same list at /notes, for your own notes', async () => {
    routes['GET /api/notes?q='] = [{ id: 'n1', title: 'Deploy', updated_at: when }]
    routes['POST /api/notes'] = { id: 'n2' }
    await mount(<Templates notes />)
    screen.getByText('notes', { selector: '.crumb' })
    expect(screen.getByText('Deploy').closest('a')!.getAttribute('href')).toBe('/notes/n1')
    fireEvent.click(screen.getByText('delete'))
    await confirmDelete('delete note')
    expect(called('DELETE /api/tasks/n1')).toHaveLength(1)
    screen.getByText(/no notes yet/)
    screen.getByPlaceholderText('grep notes…')
    await act(async () => { fireEvent.click(screen.getByText('+ new note')) })
    expect(loc.href).toBe('/notes/n2')
  })
})

describe('Admin', () => {
  const stats = (storage: number, admins = 1) => ({
    users: 2, admins, projects: 3, tasks: 4, templates: 1, notes: 2, runs: 5, items: 6, storage, content: 70,
    tasksByStatus: { draft: 2, in_progress: 1 }, runsByStatus: {},
    activity: [{ day: '2026-01-02', tasks: 1, runs: 3 }, { day: '2026-01-03', tasks: 0, runs: 0 }],
  })
  const users = [
    { id: 'u1', email: 'ann@x.io', admin: 1, created_at: when, projects: 1, tasks: 2, last_active: when, content: 40, files: 2048 },
    { id: 'u2', email: 'bob@x.io', first_name: 'Bob', last_name: 'Stone', admin: 0, created_at: when, projects: 0, tasks: 0, last_active: null },
    { id: 'u3', email: 'cat@x.io', admin: 1, created_at: when, projects: 0, tasks: 0, last_active: null },
  ]

  beforeEach(() => {
    routes['GET /api/admin/stats'] = stats(0)
    routes['GET /api/users'] = users
  })

  it('404s non-admins without loading', async () => {
    await mount(<Admin />, { ...me!, admin: 0 })
    screen.getByText('404')
    expect(calls).toHaveLength(0)
  })

  it('shows load errors', async () => {
    routes['GET /api/admin/stats'] = new Fail(403, 'forbidden')
    await mount(<Admin />)
    screen.getByText('forbidden')
  })

  it.each([[500, '500 B'], [2048, '2 KB'], [3 * 1024 ** 2, '3.0 MB'], [2 * 1024 ** 3, '2.00 GB']])('storage %d → %s', async (n, text) => {
    routes['GET /api/admin/stats'] = stats(n, 2)
    await mount(<Admin />)
    screen.getByText(text)
    screen.getByText('2 admins')
    screen.getByText('1 templates · 2 notes')
  })

  it('shows stats and manages users', async () => {
    await mount(<Admin />)
    screen.getByText('1 admin')
    screen.getByText('6 output items')
    screen.getByText('70 B') // content: specs + output in the DB
    expect(screen.getByText('1p · 2t · 2 KB').title).toBe('specs + output 40 B · files 2 KB')
    expect(screen.getByTitle('2026-01-02: 1 tasks, 3 runs').querySelector<HTMLElement>('.bar-runs')!.style.height).toBe('75%')
    screen.getByText('in progress')
    screen.getByText('(you)')
    expect(screen.getAllByText(/^joined/)).toHaveLength(2)
    screen.getByText(/^active/)

    const row = (email: string) => within(screen.getByText(email).closest('li')!)
    screen.getByText('Bob Stone')
    fireEvent.click(row('bob@x.io').getByText('edit'))
    await act(async () => { fireEvent.submit(screen.getByText('edit bob@x.io').closest('form')!) })
    expect(called('PATCH /api/users/u2')[0].body).toEqual({ first_name: 'Bob', last_name: 'Stone', email: 'bob@x.io' })
    expect(screen.queryByText('edit bob@x.io')).toBeNull()
    expect(row('ann@x.io').queryByText('make user')).toBeNull()
    await act(async () => { fireEvent.click(row('bob@x.io').getByText('make admin')) })
    expect(called('PATCH /api/users/u2')[1].body).toEqual({ admin: true })
    await act(async () => { fireEvent.click(row('cat@x.io').getByText('make user')) })
    expect(called('PATCH /api/users/u3')[0].body).toEqual({ admin: false })

    fireEvent.click(row('ann@x.io').getByText('change password'))
    screen.getByText('new password for ann@x.io')
    fireEvent.click(within(document.querySelector('dialog')!).getByText('cancel'))
    fireEvent.click(row('bob@x.io').getByText('reset password'))
    screen.getByText('new password for bob@x.io')
    fireEvent.click(within(document.querySelector('dialog')!).getByText('cancel'))

    fireEvent.click(row('bob@x.io').getByText('delete'))
    screen.getByText('delete “bob@x.io”?')
    await confirmDelete('delete user')
    expect(called('DELETE /api/users/u2')).toHaveLength(1)
    expect(called('GET /api/users').length).toBeGreaterThan(3)
  })

  it('adds users and shows errors', async () => {
    routes['GET /api/users'] = []
    routes['POST /api/users'] = new Fail(400, 'email taken')
    const { container } = await mount(<Admin />)
    fireEvent.change(screen.getByPlaceholderText('first name'), { target: { value: 'Dan' } })
    fireEvent.change(screen.getByPlaceholderText('last name'), { target: { value: 'Moss' } })
    fireEvent.change(screen.getByPlaceholderText('email'), { target: { value: 'dan@x.io' } })
    fireEvent.change(screen.getByPlaceholderText(/initial password/), { target: { value: 'password1' } })
    fireEvent.click(screen.getByRole('checkbox'))
    await act(async () => { fireEvent.submit(container.querySelector('form.add-user')!) })
    screen.getByText('email taken')
    expect(called('POST /api/users')[0].body).toEqual({ first_name: 'Dan', last_name: 'Moss', email: 'dan@x.io', password: 'password1', admin: true })

    routes['POST /api/users'] = { id: 'u9' }
    await act(async () => { fireEvent.submit(container.querySelector('form.add-user')!) })
    expect(screen.queryByText('email taken')).toBeNull()
    expect((screen.getByPlaceholderText('email') as HTMLInputElement).value).toBe('')
    expect((screen.getByPlaceholderText('first name') as HTMLInputElement).value).toBe('')
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
  })
})

describe('Login', () => {
  it('logs in and redirects', async () => {
    const { container } = await mount(<Login />, null)
    expect(document.title).toBe('log in · specdrop')
    fireEvent.change(screen.getByPlaceholderText('email'), { target: { value: 'ann@x.io' } })
    fireEvent.change(screen.getByPlaceholderText('password'), { target: { value: 'pw' } })
    await act(async () => { fireEvent.submit(container.querySelector('form')!) })
    expect(called('POST /api/login')[0].body).toEqual({ email: 'ann@x.io', password: 'pw' })
    expect(loc.href).toBe('/')
  })

  it('shows the error', async () => {
    routes['POST /api/login'] = new Fail(401, 'wrong email or password')
    const { container } = await mount(<Login />, null)
    await act(async () => { fireEvent.submit(container.querySelector('form')!) })
    screen.getByText('wrong email or password')
    expect(loc.href).toBe('')
  })
})

describe('Landing', () => {
  it('explains the app and links to login with this host in the snippets', async () => {
    const { Landing } = await import('./pages.tsx')
    const { container } = render(<Landing />)
    expect(container.querySelector('h1')!.textContent).toContain('Get the work back.')
    expect(container.querySelectorAll('.feature')).toHaveLength(6)
    expect(container.querySelector('.api pre')!.textContent).toContain(`curl ${location.origin}/t/<id>`)
    expect([...container.querySelectorAll('a[href="/login"]')].length).toBeGreaterThan(0)
    expect(container.querySelectorAll('a[href="https://github.com/igorkasyanchuk/specdrop"]')).toHaveLength(2)
  })
})

describe('ProfilePage', () => {
  afterEach(() => { localStorage.clear(); delete document.documentElement.dataset.palette })

  it('edits name, email and password inline', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...loc, reload })
    await mount(<ProfilePage />, { ...me!, first_name: 'Ann' })
    expect((screen.getByLabelText('first name') as HTMLInputElement).value).toBe('Ann')
    fireEvent.change(screen.getByLabelText('email'), { target: { value: 'ann@y.io' } })
    await act(async () => { fireEvent.submit(screen.getByLabelText('email').closest('form')!) })
    expect(called('PATCH /api/users/u1')[0].body).toEqual({ first_name: 'Ann', last_name: '', email: 'ann@y.io' })
    expect(reload).toHaveBeenCalled() // the header shows the new name
    expect(screen.queryByText('cancel')).toBeNull() // nothing to cancel on a page
    fireEvent.change(screen.getByLabelText('new password'), { target: { value: 'secret123' } })
    await act(async () => { fireEvent.submit(screen.getByLabelText('new password').closest('form')!) })
    expect(called('PATCH /api/users/u1')[1].body).toEqual({ password: 'secret123' })
    screen.getByText(/password changed/)
    expect((screen.getByLabelText('new password') as HTMLInputElement).value).toBe('')
    routes['PATCH /api/users/u1'] = new Fail(400, 'too short')
    await act(async () => { fireEvent.submit(screen.getByLabelText('new password').closest('form')!) })
    screen.getByText('too short')
    expect(screen.queryByText(/password changed/)).toBeNull()
  })

  it('OpenRouter key: saved encrypted, shown by its last 4 characters, replaced or removed', async () => {
    routes['GET /api/openrouter'] = { key: null }
    routes['PUT /api/openrouter'] = (b: { key: string }) => ({ key: b.key ? `…${b.key.slice(-4)}` : null })
    await mount(<ProfilePage />)
    const input = screen.getByLabelText('OpenRouter API key') as HTMLInputElement
    expect(input.type).toBe('password')
    const save = within(input.closest('form')!).getByRole('button') as HTMLButtonElement
    expect([save.textContent, save.disabled]).toEqual(['save', true])
    fireEvent.change(input, { target: { value: 'sk-or-v1-abcd1234' } })
    await act(async () => { fireEvent.submit(input.closest('form')!) })
    expect(called('PUT /api/openrouter')[0].body).toEqual({ key: 'sk-or-v1-abcd1234' })
    screen.getByText('saved key …1234')
    expect(input.value).toBe('')
    expect(save.textContent).toBe('replace')
    await act(async () => { fireEvent.click(screen.getByText('remove')) })
    expect(called('PUT /api/openrouter')[1].body).toEqual({ key: '' })
    expect(screen.queryByText(/saved key/)).toBeNull()
    routes['PUT /api/openrouter'] = new Fail(400, 'key: no spaces')
    fireEvent.change(input, { target: { value: 'a b' } })
    await act(async () => { fireEvent.submit(input.closest('form')!) })
    screen.getByText('key: no spaces')
  })

  it('agent tokens panel lists your tokens', async () => {
    routes['GET /api/tokens'] = [{ id: 'k1', name: 'laptop', created_at: when, last_used_at: null }]
    await mount(<ProfilePage />)
    screen.getByText('agent tokens')
    screen.getByText('laptop')
    screen.getByRole('button', { name: 'revoke laptop' })
  })

  it('preferences: theme, page width, text size, date format, quick access bar, sound, debug mode', async () => {
    await mount(<ProfilePage />)
    const theme = screen.getByLabelText('theme') as HTMLSelectElement
    expect([...theme.options].map((o) => o.textContent)).toEqual(['system', 'light', 'dark', 'one dark', 'dracula', 'tokyo night', 'nord',
      'gruvbox dark', 'catppuccin mocha', 'monokai', 'solarized light', 'github light', 'catppuccin latte', 'rose pine dawn', 'one light',
      'synthwave 84', 'sakura', 'matrix', 'blueprint', 'newsprint', 'aurora', 'risograph', 'deep sea', 'amber crt', 'dune', 'cyberpunk', 'notebook'])
    fireEvent.change(theme, { target: { value: 'catppuccin-latte' } })
    expect(document.documentElement.dataset).toMatchObject({ theme: 'light', palette: 'catppuccin-latte' })
    expect(localStorage.getItem('specdrop:theme')).toBe('catppuccin-latte')
    expect(theme.value).toBe('catppuccin-latte')
    fireEvent.change(screen.getByLabelText('page width'), { target: { value: 'full' } })
    expect(document.documentElement.dataset.width).toBe('full')
    expect((screen.getByLabelText('page width') as HTMLSelectElement).value).toBe('full')
    fireEvent.change(screen.getByLabelText('text size'), { target: { value: 'small' } })
    expect(document.documentElement.dataset.font).toBe('small')
    expect(localStorage.getItem('specdrop:font')).toBe('small')
    const dates = screen.getByLabelText('date & time') as HTMLSelectElement
    expect([...dates.options].map((o) => o.value)).toEqual(['auto', '24h', '12h', 'eu', 'us', 'iso'])
    expect(dates.options[5].textContent).toMatch(/^ISO · \d{4}-\d\d-\d\d \d\d:\d\d$/) // a sample of each
    fireEvent.change(dates, { target: { value: 'iso' } })
    expect(localStorage.getItem('specdrop:datefmt')).toBe('iso')
    expect(dates.value).toBe('iso')
    const fill = screen.getByLabelText(/progress fill/) as HTMLInputElement // on by default, only with the bar
    expect(fill.checked).toBe(true)
    fireEvent.click(fill)
    expect(localStorage.getItem('specdrop:quick-fill')).toBe('off')
    const quick = screen.getByLabelText(/^quick access bar/) as HTMLInputElement
    expect(quick.checked).toBe(true)
    fireEvent.click(quick)
    expect(localStorage.getItem('specdrop:quick')).toBe('off')
    expect(screen.queryByLabelText(/progress fill/)).toBeNull()
    for (const [label, key] of [[/maximize output/, 'maximize'], [/across all your projects/, 'nav-all']] as const) {
      const box = screen.getByLabelText(label) as HTMLInputElement // off by default
      expect(box.checked).toBe(false)
      fireEvent.click(box)
      expect([localStorage.getItem(`specdrop:${key}`), box.checked]).toEqual(['on', true])
    }
    const sound = screen.getByLabelText(/sound when an agent asks/) as HTMLInputElement
    expect(sound.checked).toBe(true)
    fireEvent.click(sound)
    expect(localStorage.getItem('specdrop:sound')).toBe('off')
    expect(sound.checked).toBe(false)
    const debug = screen.getByLabelText(/debug mode/) as HTMLInputElement // a prompt button on tasks
    expect(debug.checked).toBe(false)
    fireEvent.click(debug)
    expect(localStorage.getItem('specdrop:debug')).toBe('on')
    expect(debug.checked).toBe(true)
    // desktop notifications need the browser's permission; jsdom has no Notification at all
    expect((screen.getByLabelText(/desktop notification/) as HTMLInputElement).disabled).toBe(true)
    screen.getByText('this browser has no desktop notifications')
    fireEvent.click(screen.getByText('▶ play')) // no AudioContext in jsdom: nothing happens, nothing breaks
  })

  it('desktop notifications: asks the browser first, says when it blocks them', async () => {
    let answer = 'denied', works = true
    const requestPermission = vi.fn(async () => answer)
    const shown: string[] = []
    vi.stubGlobal('Notification', Object.assign(function (title: string) { if (!works) throw new TypeError('Illegal constructor'); shown.push(title) },
      { permission: 'default', requestPermission }))
    await mount(<ProfilePage />)
    const box = screen.getByLabelText(/desktop notification/) as HTMLInputElement
    expect(box.checked).toBe(false)
    await act(async () => { fireEvent.click(box) })
    screen.getByText(/didn’t allow notifications/)
    expect(box.checked).toBe(false)
    answer = 'granted'
    works = false // Android Chrome: allowed, but only a service worker may show one
    await act(async () => { fireEvent.click(box) })
    expect(box.checked).toBe(false)
    screen.getByText(/didn’t allow notifications/)
    works = true
    await act(async () => { fireEvent.click(box) })
    expect(box.checked).toBe(true)
    expect(shown).toEqual(['notifications are on'])
    expect(localStorage.getItem('specdrop:notify')).toBe('on')
    expect(screen.queryByText(/didn’t allow notifications/)).toBeNull()
    await act(async () => { fireEvent.click(box) }) // turning it off asks nothing
    expect(requestPermission).toHaveBeenCalledTimes(3)
    expect(localStorage.getItem('specdrop:notify')).toBe('off')
  })

  it('log out everywhere asks first, then ends every session', async () => {
    routes['POST /api/logout-all'] = new Fail(401, 'Unauthorized') // already signed out elsewhere: still lands on /login
    await mount(<ProfilePage />)
    fireEvent.click(screen.getByText('log out everywhere'))
    screen.getByText('log out everywhere?')
    expect(called('POST /api/logout-all')).toHaveLength(0)
    await confirmDelete('log out everywhere')
    expect(called('POST /api/logout-all')).toHaveLength(1)
    expect(loc.href).toBe('/login')
  })
})
