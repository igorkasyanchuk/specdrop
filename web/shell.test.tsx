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
  { id: 'b1', title: '', sub: 'Proj', type: 'brainstorm', status: 'done' },
  { id: 'n1', title: 'Cmds', sub: null, type: 'note' },
]
let fetch: ReturnType<typeof vi.fn>
const loc = { href: '', pathname: '/' }

beforeEach(() => {
  loc.href = ''
  vi.stubGlobal('location', loc)
  fetch = vi.fn(async (url: string) => url.startsWith('/api/search') ? res(url.includes('q=zzz&') ? [] : hits) : res({}))
  vi.stubGlobal('fetch', fetch)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); sessionStorage.clear() })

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

  it('single keys: ? lists them, j / k step through a list, page keys; not while typing, with a modifier or in a dialog', async () => {
    const n = vi.fn()
    render(<MeContext.Provider value={me}><Shell keys={{ n }}>
      <ul className="task-list"><li><a className="task-title" href="/t/a">A</a><button>copy A</button></li><li><a className="task-title" href="/t/b">B</a></li></ul>
      <input aria-label="field" />
    </Shell></MeContext.Provider>)
    const key = (key: string, target: Element = document.body, extra = {}) => act(async () => { fireEvent.keyDown(target, { key, ...extra }) })
    const at = () => document.activeElement!.textContent
    for (const [k, want] of [['j', 'A'], ['j', 'B'], ['j', 'B'], ['k', 'A'], ['k', 'A']]) { await key(k); expect(at(), k).toBe(want) }
    screen.getByText('copy A').focus() // from a row's button: the next row
    await key('j')
    expect(at()).toBe('B')
    await key('n')
    await key('n', screen.getByLabelText('field'))
    await key('n', document.body, { metaKey: true })
    await key('n', document.body, { repeat: true })
    await key('x')
    expect(n).toHaveBeenCalledTimes(1)
    await key('?')
    const dlg = screen.getByRole('dialog', { name: 'Keyboard shortcuts' })
    expect(dlg.textContent).toContain('copy prompt for ai')
    await key('n')
    expect(n).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('close'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('⌘⇧D / Ctrl+Shift+D clicks a dictate button, also while typing: the listening one, else the focused form\'s, else the first', async () => {
    const click = vi.fn()
    render(<MeContext.Provider value={me}><Shell>
      <button aria-keyshortcuts="Meta+Shift+D" onClick={() => click('spec')}>spec</button>
      <form><textarea aria-label="reply" /><button type="button" aria-keyshortcuts="Meta+Shift+D" aria-pressed={false} onClick={() => click('reply')}>reply</button></form>
    </Shell></MeContext.Provider>)
    const d = (target: Element = document.body, extra = {}) => act(async () => { fireEvent.keyDown(target, { key: 'D', shiftKey: true, metaKey: true, ...extra }) })
    await d()
    expect(click).toHaveBeenLastCalledWith('spec')
    const reply = screen.getByLabelText('reply')
    reply.focus()
    await d(reply, { metaKey: false, ctrlKey: true })
    expect(click).toHaveBeenLastCalledWith('reply')
    screen.getByText('reply').setAttribute('aria-pressed', 'true')
    reply.blur()
    await d()
    expect(click).toHaveBeenLastCalledWith('reply')
    await d(document.body, { repeat: true })
    await d(document.body, { shiftKey: false })
    expect(click).toHaveBeenCalledTimes(3)
    screen.getByText('reply').setAttribute('aria-pressed', 'false')
    screen.getByText('spec').setAttribute('disabled', '') // asking for the mic: no other button starts instead
    await d()
    expect(click).toHaveBeenCalledTimes(3)
  })

  it('j with no list does nothing; logged out, no single keys', async () => {
    const r = shell()
    await act(async () => { fireEvent.keyDown(document.body, { key: 'j' }) })
    expect(document.activeElement).toBe(document.body)
    r.unmount()
    shell(null)
    await act(async () => { fireEvent.keyDown(document.body, { key: '?' }) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('search button opens, Esc closes', async () => {
    shell()
    await act(async () => { fireEvent.click(screen.getByTitle('Search (⌘K)')) })
    const dlg = screen.getByRole('dialog')
    fireEvent(dlg, new Event('cancel', { cancelable: true }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('account menu: links, profile, logout', async () => {
    shell({ ...me!, first_name: 'zed', last_name: 'Q' })
    expect(screen.getByTitle('ann@x.io').textContent).toBe('Z')
    fireEvent.click(screen.getByTitle('ann@x.io'))
    screen.getByText('zed Q · ann@x.io')
    expect(screen.getByText('admin').getAttribute('href')).toBe('/admin')
    expect(screen.getByText('notes').getAttribute('href')).toBe('/notes')
    expect(screen.getByText('profile & settings').getAttribute('href')).toBe('/profile')
    expect(screen.getByText('docs').getAttribute('href')).toBe('/docs')
    expect(screen.queryByText('log out everywhere')).toBeNull() // lives on /profile
    expect(screen.queryByLabelText('theme')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByText('log out')) })
    expect(fetch).toHaveBeenCalledWith('/api/logout', expect.objectContaining({ method: 'POST' }))
    expect(loc.href).toBe('/login')
    expect(screen.queryByText('profile & settings')).toBeNull() // a menu item click closes the menu
  })

  it('quick access bar: in-progress tasks in the header, off from the profile page', async () => {
    fetch.mockImplementation(async (url: string) => res(url === '/api/active' ? [{ id: 'a1', title: 'Deploy', progress: 40 }, { id: 'a2', title: '', waiting: 1, progress: null }] : {}))
    loc.pathname = '/t/a1'
    const { unmount } = shell()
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
    // the agent's estimate fills the pill and shows as text; none without one
    const deploy = screen.getByText('Deploy').closest('a')!
    expect([deploy.style.getPropertyValue('--pct'), deploy.querySelector('.quick-pct')!.textContent, deploy.title]).toEqual(['40%', '40%', 'Deploy · 40% done'])
    expect(asks.querySelector('.quick-pct')).toBeNull()
    expect(asks.getAttribute('style')).toBeNull()
    unmount()
    localStorage.setItem('specdrop:quick', 'off')
    shell()
    await act(async () => {})
    expect(screen.queryByLabelText('In-progress tasks')).toBeNull()
    loc.pathname = '/'
    localStorage.clear()
  })

  it('chimes when a task starts asking, not for ones already waiting on load; muted in the profile', async () => {
    vi.useFakeTimers()
    const tones = vi.fn()
    class Ctx {
      currentTime = 0
      destination = {}
      resume = vi.fn(async () => {})
      createOscillator() { tones(); return { frequency: {}, connect: (g: any) => g, start() {}, stop() {} } }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (d: any) => d } }
    }
    vi.stubGlobal('AudioContext', Ctx)
    let active = [{ id: 'a1', title: 'Old question', waiting: 1 }]
    fetch.mockImplementation(async (url: string) => res(url === '/api/active' ? active : {}))
    const first = shell()
    await act(async () => {})
    expect(tones).not.toHaveBeenCalled()
    first.unmount() // every link is a page load: what was already asking is remembered for the tab
    active = [...active, { id: 'a0', title: 'Asked while the next page loaded', waiting: 1 }]
    shell()
    await act(async () => {})
    expect(tones).toHaveBeenCalledTimes(2)
    tones.mockClear()
    active = [...active, { id: 'a2', title: 'New question', waiting: 1 }]
    await act(async () => { await vi.advanceTimersByTimeAsync(15000) })
    expect(tones).toHaveBeenCalledTimes(2) // two notes
    await act(async () => { await vi.advanceTimersByTimeAsync(15000) }) // still the same questions
    expect(tones).toHaveBeenCalledTimes(2)
    localStorage.setItem('specdrop:sound', 'off')
    active = [...active, { id: 'a3', title: 'Third', waiting: 1 }]
    await act(async () => { await vi.advanceTimersByTimeAsync(15000) })
    expect(tones).toHaveBeenCalledTimes(2)
    localStorage.clear()
  })

  it('polls with the quick access bar and the chime off too: the tab title counts', async () => {
    localStorage.setItem('specdrop:quick', 'off')
    localStorage.setItem('specdrop:sound', 'off')
    fetch.mockImplementation(async (url: string) => res(url === '/api/active' ? [{ id: 'a1', title: 'x', waiting: 1 }] : {}))
    shell()
    await act(async () => {})
    expect(document.title).toBe('(1) specdrop')
    localStorage.clear()
  })

  it('tab title and desktop notifications: questions, and tasks that leave the list done or failed', async () => {
    vi.useFakeTimers()
    const shown: { title: string; opts: NotificationOptions; onclick?: () => void }[] = []
    vi.stubGlobal('Notification', class { static permission = 'granted'; constructor(title: string, opts: NotificationOptions) { shown.push(Object.assign(this, { title, opts })) } })
    localStorage.setItem('specdrop:notify', 'on')
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    let active: { id: string; title: string; waiting?: number }[] = [{ id: 'a1', title: 'Build', waiting: 0 }, { id: 'a2', title: 'Deploy', waiting: 0 }, { id: 'a3', title: 'Idle' }]
    const status: Record<string, string> = { a1: 'done', a2: 'failed', a3: 'in_progress' } // a3 went stale: no alert
    fetch.mockImplementation(async (url: string) => res(url === '/api/active' ? active
      : url.startsWith('/api/tasks/') ? { task: { title: `T ${url.slice(11)}`, status: status[url.slice(11)] } } : {}))
    const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(15000) })
    shell()
    await act(async () => {})
    expect(document.title).toBe('specdrop')
    active = [{ id: 'a1', title: 'Build', waiting: 1 }]
    await poll()
    expect(document.title).toBe('(1) ✗ specdrop')
    expect(shown.map((n) => [n.title, n.opts.body, n.opts.tag])).toEqual([['an agent asks you', 'Build', 'a1:asks'], ['✗ failed', 'T a2', 'a2:failed']])
    shown[0].onclick!()
    expect(loc.href).toBe('/t/a1')
    act(() => { dispatchEvent(new Event('focus')) }) // seen
    expect(document.title).toBe('(1) specdrop')
    active = []
    await poll()
    expect(document.title).toBe('✓ specdrop')
    expect(shown.at(-1)).toMatchObject({ title: '✓ done', opts: { body: 'T a1' } })
    focused.mockReturnValue(true) // looking at the tab: the mark goes with the next poll, and no notifications
    await poll()
    expect(document.title).toBe('specdrop')
    active = [{ id: 'a5', title: 'Seen here', waiting: 1 }]
    await poll()
    expect(shown).toHaveLength(3)
    focused.mockReturnValue(false)
    localStorage.setItem('specdrop:notify', 'off')
    active = [{ id: 'a4', title: '', waiting: 1 }]
    await poll()
    expect(shown).toHaveLength(3) // off in the profile
    expect(document.title).toBe('(1) specdrop')
    localStorage.clear()
    document.title = 'specdrop'
    focused.mockRestore()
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
    expect(screen.getAllByRole('option')).toHaveLength(5)
    screen.getByText('Untitled task')
    screen.getByText('Untitled brainstorm')
    expect(screen.getByLabelText('in progress').className).toBe('status status-in_progress') // status dot: tasks and brainstorms
    expect(document.querySelectorAll('.hit-status .status')).toHaveLength(2)
    screen.getByRole('img', { name: 'project' }) // projects and templates get an icon instead of a blank
    screen.getByRole('img', { name: 'template' })
    screen.getByRole('img', { name: 'note' })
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
    for (let i = 0; i < 5; i++) fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(selected()).toBe(4)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(loc.href).toBe('/notes/n1')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(input.getAttribute('aria-activedescendant')).toBe('hit-3')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(loc.href).toBe('/t/b1') // brainstorms live at /t/ like tasks
    fireEvent.keyDown(input, { key: 'ArrowUp' })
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
