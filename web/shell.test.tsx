import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MeContext, SearchPalette, Shell } from './shell.tsx'
import type { Me } from './shell.tsx'

const res = (data: unknown, status = 200) => ({ ok: status < 400, status, statusText: 'x', json: async () => data })
const me: Me = { id: 'u1', email: 'ann@x.io', admin: 1 }
const hits = [
  { id: 'p1', title: 'Proj', sub: null, type: 'project' },
  { id: 't1', title: '', sub: 'Proj', type: 'task' },
  { id: 'm1', title: 'Tpl', sub: null, type: 'template' },
]
let fetch: ReturnType<typeof vi.fn>
const loc = { href: '', pathname: '/' }

beforeEach(() => {
  loc.href = ''
  vi.stubGlobal('location', loc)
  fetch = vi.fn(async (url: string) => url.startsWith('/api/search') ? res(url.endsWith('q=zzz') ? [] : hits) : res({}))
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
    await act(async () => { fireEvent.click(screen.getByText('log out')) })
    expect(fetch).toHaveBeenCalledWith('/api/logout', expect.objectContaining({ method: 'POST' }))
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
      .toEqual(['system', 'light', 'dark', 'one dark', 'dracula', 'tokyo night', 'solarized light'])
    fireEvent.change(select, { target: { value: 'dracula' } })
    expect(document.documentElement.dataset).toMatchObject({ theme: 'dark', palette: 'dracula' })
    fireEvent.change(select, { target: { value: 'light' } })
    expect(document.documentElement.dataset.palette).toBeUndefined()
    localStorage.clear()
  })

  it('account menu: page width, profile and the how-to doc', async () => {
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
    fireEvent.click(screen.getByText('how to use specdrop'))
    const help = screen.getByRole('dialog', { name: 'How to use specdrop' })
    expect(help.querySelector('pre')!.textContent).toBe('curl -fsSL http://sd/install.sh | sh')
    fireEvent.click(screen.getByText('close'))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByTitle('ann@x.io'))
    fireEvent.click(screen.getByText('profile'))
    await act(async () => { fireEvent.submit(screen.getByText('your profile').closest('form')!) })
    expect(fetch).toHaveBeenCalledWith('/api/users/u1', expect.objectContaining({ method: 'PATCH' }))
    expect(reload).toHaveBeenCalled()
    localStorage.clear()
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
    expect(fetch).toHaveBeenCalledWith('/api/search?q=', expect.anything())
    expect(screen.getAllByRole('option')).toHaveLength(3)
    screen.getByText('Untitled task')
    fireEvent.change(input, { target: { value: 'z' } })
    fireEvent.change(input, { target: { value: 'zzz' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(fetch).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    expect(fetch).toHaveBeenCalledTimes(2)
    screen.getByText('nothing matches “zzz”')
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
