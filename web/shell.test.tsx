import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MeContext, SearchPalette, Shell, recentTasks, visitTask } from './shell.tsx'
import type { Me } from './shell.tsx'

const res = (data: unknown, status = 200) => ({ ok: status < 400, status, statusText: 'x', json: async () => data })
const me: Me = { id: 'u1', email: 'ann@x.io', admin: 1 }
const hits = [
  { id: 'p1', title: 'Proj', sub: null, type: 'project' },
  { id: 't1', title: '', sub: 'Proj', type: 'task', status: 'in_progress' },
  { id: 'm1', title: 'Tpl', sub: null, type: 'template' },
]
let fetch: ReturnType<typeof vi.fn>
const loc = { href: '', pathname: '/' }

beforeEach(() => {
  loc.href = ''
  vi.stubGlobal('location', loc)
  fetch = vi.fn(async (url: string) => url.startsWith('/api/search') ? res(url.includes('q=zzz&') ? [] : hits) : res({}))
  vi.stubGlobal('fetch', fetch)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const shell = (user: Me = me, props: Partial<Parameters<typeof Shell>[0]> = {}) =>
  render(<MeContext.Provider value={user}><Shell {...props}><p>body</p></Shell></MeContext.Provider>)

describe('Shell', () => {
  it('renders breadcrumbs and actions', () => {
    shell(me, { crumbs: [{ label: 'proj', href: '/p/1' }, { label: 'task' }], actions: <span>act</span> })
    expect(screen.getByText('proj').getAttribute('href')).toBe('/p/1')
    expect(screen.getByText('task').getAttribute('aria-current')).toBe('page')
    screen.getByText('act')
    screen.getByText('body')
  })

  it('anonymous: no search, no account, logo not a link', () => {
    const { container } = shell(null)
    expect(screen.queryByText(/search/)).toBeNull()
    expect(container.querySelector('a.logo')).toBeNull()
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('⌘K / Ctrl+K toggles the palette in capture phase', async () => {
    shell()
    const inner = vi.fn()
    document.body.addEventListener('keydown', inner)
    await act(async () => { fireEvent.keyDown(document.body, { key: 'K', metaKey: true }) })
    expect(inner).not.toHaveBeenCalled()
    screen.getByRole('dialog', { name: 'Search' })
    await act(async () => { fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.keyDown(document.body, { key: 'k' })
    expect(inner).toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    document.body.removeEventListener('keydown', inner)
  })

  it('search button opens, Esc closes', async () => {
    shell()
    await act(async () => { fireEvent.click(screen.getByTitle('Search (⌘K)')) })
    const dlg = screen.getByRole('dialog')
    fireEvent(dlg, new Event('cancel', { cancelable: true }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('account menu: admin link, change password, logout', async () => {
    shell()
    fireEvent.click(screen.getByTitle('ann@x.io'))
    screen.getByText('admin')
    fireEvent.click(screen.getByText('change password'))
    screen.getByText('change your password')
    fireEvent.click(screen.getByText('cancel'))
    expect(screen.queryByText('change your password')).toBeNull()
    fireEvent.click(screen.getByTitle('ann@x.io'))
    await act(async () => { fireEvent.click(screen.getByText('agent token')) })
    screen.getByText(/Lets your agent list your projects/)
    fireEvent.click(screen.getByText('close'))
    expect(screen.queryByText(/Lets your agent list your projects/)).toBeNull()
    fireEvent.click(screen.getByTitle('ann@x.io'))
    await act(async () => { fireEvent.click(screen.getByText('log out')) })
    expect(fetch).toHaveBeenCalledWith('/api/logout', expect.objectContaining({ method: 'POST' }))
    expect(loc.href).toBe('/login')
    loc.href = ''
    expect(screen.queryByText('log out everywhere')).toBeNull() // a menu item click closes the menu
    fireEvent.click(screen.getByTitle('ann@x.io'))
    await act(async () => { fireEvent.click(screen.getByText('log out everywhere')) })
    expect(fetch).toHaveBeenCalledWith('/api/logout-all', expect.objectContaining({ method: 'POST' }))
    expect(loc.href).toBe('/login')
    // already signed out elsewhere (401): still lands on /login
    loc.href = ''
    fetch.mockImplementation(async () => res({ error: 'Unauthorized' }, 401))
    fireEvent.click(screen.getByTitle('ann@x.io'))
    await act(async () => { fireEvent.click(screen.getByText('log out everywhere')) })
    expect(loc.href).toBe('/login')
  })

  it('account menu switches the theme and keeps the menu open', () => {
    shell()
    fireEvent.click(screen.getByTitle('ann@x.io'))
    const select = screen.getByLabelText('theme') as HTMLSelectElement
    expect(select.value).toBe('system')
    fireEvent.change(select, { target: { value: 'dark' } })
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('specdrop:theme')).toBe('dark')
    expect((screen.getByLabelText('theme') as HTMLSelectElement).value).toBe('dark')
    expect([...(screen.getByLabelText('theme') as HTMLSelectElement).options].map((o) => o.textContent))
      .toEqual(['system', 'light', 'dark', 'one dark', 'dracula', 'tokyo night', 'nord', 'solarized light', 'github light'])
    fireEvent.change(select, { target: { value: 'dracula' } })
    expect(document.documentElement.dataset).toMatchObject({ theme: 'dark', palette: 'dracula' })
    fireEvent.change(select, { target: { value: 'light' } })
    expect(document.documentElement.dataset.palette).toBeUndefined()
    localStorage.clear()
  })

  it('account menu: page width, profile and the docs link', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...loc, origin: 'http://sd', reload })
    shell({ ...me!, first_name: 'zed', last_name: 'Q' })
    fireEvent.click(screen.getByTitle('ann@x.io'))
    expect(screen.getByTitle('ann@x.io').textContent).toBe('Z')
    screen.getByText('zed Q · ann@x.io')
    fireEvent.change(screen.getByLabelText('page width'), { target: { value: 'wide' } })
    expect(document.documentElement.dataset.width).toBe('wide')
    expect((screen.getByLabelText('page width') as HTMLSelectElement).value).toBe('wide')
    fireEvent.change(screen.getByLabelText('page width'), { target: { value: 'full' } })
    expect(document.documentElement.dataset.width).toBe('full')
    expect(localStorage.getItem('specdrop:width')).toBe('full')
    expect(screen.getByText('docs · how to use specdrop').getAttribute('href')).toBe('/docs')
    fireEvent.click(screen.getByText('profile'))
    await act(async () => { fireEvent.submit(screen.getByText('your profile').closest('form')!) })
    expect(fetch).toHaveBeenCalledWith('/api/users/u1', expect.objectContaining({ method: 'PATCH' }))
    expect(reload).toHaveBeenCalled()
    localStorage.clear()
  })

  it('quick access bar: in-progress tasks in the header, toggled in the account menu', async () => {
    fetch.mockImplementation(async (url: string) => res(url === '/api/active' ? [{ id: 'a1', title: 'Deploy' }, { id: 'a2', title: '', waiting: 1 }] : {}))
    loc.pathname = '/t/a1'
    shell()
    await act(async () => {})
    const bar = screen.getByLabelText('In-progress tasks')
    expect(screen.getByText('Deploy').closest('a')!.getAttribute('href')).toBe('/t/a1')
    expect(screen.getByText('Deploy').closest('a')!.getAttribute('aria-current')).toBe('page')
    const asks = screen.getByText('Untitled task').closest('a')!
    expect(asks.className).toBe('waiting') // the agent asks something
    expect(asks.title).toMatch(/asks you something/)
    expect(asks.querySelector('.status-waiting')).not.toBeNull()
    expect(asks.textContent).toContain('asks you') // not by color alone
    expect(bar.querySelectorAll('a')).toHaveLength(2)
    fireEvent.click(screen.getByTitle('ann@x.io'))
    const toggle = screen.getByLabelText('quick access bar') as HTMLInputElement
    expect(toggle.checked).toBe(true)
    fireEvent.click(toggle)
    expect(screen.queryByLabelText('In-progress tasks')).toBeNull()
    expect(localStorage.getItem('specdrop:quick')).toBe('off')
    fireEvent.click(screen.getByLabelText('quick access bar'))
    expect(localStorage.getItem('specdrop:quick')).toBe('on')
    loc.pathname = '/'
    localStorage.clear()
  })

  it('quick access bar: empty state; no bar when logged out', async () => {
    fetch.mockImplementation(async () => res([]))
    shell()
    await act(async () => {})
    screen.getByText('nothing in progress')
    fetch.mockClear()
    shell(null)
    expect(fetch).not.toHaveBeenCalledWith('/api/active', expect.anything())
  })

  it('non-admin sees no admin link', () => {
    shell({ ...me!, admin: 0 })
    fireEvent.click(screen.getByTitle('ann@x.io'))
    expect(screen.queryByText('admin')).toBeNull()
  })
})

describe('SearchPalette', () => {
  const open = async () => {
    const onClose = vi.fn()
    const r = render(<SearchPalette onClose={onClose} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    return { ...r, onClose, input: screen.getByRole('combobox'), dialog: r.container.querySelector('dialog')! }
  }
  beforeEach(() => { vi.useFakeTimers() })

  it('loads immediately, then debounces queries', async () => {
    const { input } = await open()
    expect(fetch).toHaveBeenCalledWith('/api/search?q=&recent=', expect.anything())
    expect(screen.getAllByRole('option')).toHaveLength(3)
    screen.getByText('Untitled task')
    expect(screen.getByLabelText('in progress').className).toBe('status status-in_progress') // status dot, tasks only
    expect(document.querySelectorAll('.hit-status .status')).toHaveLength(1)
    screen.getByRole('img', { name: 'project' }) // projects and templates get an icon instead of a blank
    screen.getByRole('img', { name: 'template' })
    fireEvent.change(input, { target: { value: 'z' } })
    fireEvent.change(input, { target: { value: 'zzz' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(fetch).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    expect(fetch).toHaveBeenCalledTimes(2)
    screen.getByText('nothing matches “zzz”')
  })

  it('last 3 visited tasks go to the server and lead the list as recent', async () => {
    for (const id of ['a', 'b', 'c', 'b', 'd']) visitTask(id)
    expect(recentTasks()).toEqual(['d', 'b', 'c'])
    fetch.mockImplementation(async () => res([{ id: 'd', title: 'Last', sub: 'P', type: 'task', status: 'done', recent: 1 }, ...hits]))
    await open()
    expect(fetch).toHaveBeenCalledWith('/api/search?q=&recent=d%2Cb%2Cc', expect.anything())
    expect(screen.getAllByRole('option')[0].textContent).toMatch(/^recent.*Last/)
    localStorage.setItem('specdrop:recent', '{"x":1}')
    expect(recentTasks()).toEqual([])
    localStorage.setItem('specdrop:recent', '[1,"ok"]')
    expect(recentTasks()).toEqual(['ok'])
    localStorage.setItem('specdrop:recent', 'nope')
    expect(recentTasks()).toEqual([])
    localStorage.clear()
  })

  it('keyboard moves and opens hits', async () => {
    const { input } = await open()
    const selected = () => screen.getAllByRole('option').findIndex((o) => o.getAttribute('aria-selected') === 'true')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(selected()).toBe(0)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(selected()).toBe(2)
    expect(input.getAttribute('aria-activedescendant')).toBe('hit-2')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(loc.href).toBe('/templates/m1')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(loc.href).toBe('/t/t1')
    fireEvent.keyDown(input, { key: 'x' })
  })

  it('mouse hover + click opens, backdrop closes', async () => {
    const { onClose, dialog } = await open()
    fireEvent.mouseEnter(screen.getByText('Proj', { selector: '.hit-title' }).parentElement!)
    fireEvent.click(screen.getByText('Proj', { selector: '.hit-title' }))
    expect(loc.href).toBe('/p/p1')
    fireEvent.click(screen.getByText(/move/))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(dialog)
    expect(onClose).toHaveBeenCalled()
  })

  it('failed search shows empty; Enter with no hits does nothing', async () => {
    fetch.mockImplementation(async () => res({ error: 'x' }, 500))
    const { input } = await open()
    screen.getByText('nothing matches “”')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(loc.href).toBe('')
  })
})
