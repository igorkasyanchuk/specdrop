import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MeContext, SearchPalette, Shell, recentTasks, visitTask } from './shell.tsx'
import { Popover } from './ui.tsx'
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
    expect(document.title).toBe('task · proj · specdrop') // the tab says which page it is
  })

  it('tab title: an explicit one, none, and signed out', async () => {
    shell(me, { title: 'projects' })
    await act(async () => {})
    expect(document.title).toBe('projects · specdrop')
    cleanup()
    shell(null, { crumbs: [{ label: 'docs' }] })
    expect(document.title).toBe('docs · specdrop')
    cleanup()
    shell(null)
    expect(document.title).toBe('specdrop')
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
      <Popover label="⋯" title="More"><button>zap</button></Popover>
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
    fireEvent.click(screen.getByRole('button', { name: 'More' })) // an open menu keeps its letters
    await key('n')
    expect(n).toHaveBeenCalledTimes(1)
    await key('Escape')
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

  it('⌘⇧D with a dialog open: its own dictate button, never one behind it', async () => {
    const click = vi.fn()
    const page = render(<MeContext.Provider value={me}><Shell>
      <button aria-keyshortcuts="Meta+Shift+D" onClick={() => click('spec')}>spec</button>
      <dialog open><form><textarea aria-label="comment" /><button type="button" aria-keyshortcuts="Meta+Shift+D" onClick={() => click('comment')}>dictate</button></form></dialog>
    </Shell></MeContext.Provider>)
    const d = () => act(async () => { fireEvent.keyDown(document.body, { key: 'D', shiftKey: true, metaKey: true }) })
    await d()
    expect(click).toHaveBeenLastCalledWith('comment')
    page.container.querySelector('dialog form')!.remove() // a dialog without one (a confirm)
    await d()
    expect(click).toHaveBeenCalledTimes(1)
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
    expect(asks.getAttribute('aria-label')).toMatch(/asks you something/)
    expect(asks.querySelector('.status-waiting')).not.toBeNull()
    expect(asks.textContent).toContain('asks you') // not by color alone
    expect(bar.querySelectorAll('a')).toHaveLength(2)
    // the agent's estimate fills the pill (the number only in its label and card); none without one
    let deploy = screen.getByText('Deploy').closest('a')!
    expect([deploy.style.getPropertyValue('--pct'), deploy.className, deploy.textContent, deploy.getAttribute('aria-label')]).toEqual(['40%', 'pct', 'Deploy', 'Deploy · 40% done'])
    expect(asks.getAttribute('style')).toBeNull()
    unmount()
    localStorage.setItem('specdrop:quick-fill', 'off') // profile: no fill, the label keeps it
    const again = shell()
    await act(async () => {})
    deploy = screen.getByText('Deploy').closest('a')!
    expect([deploy.getAttribute('style'), deploy.className, deploy.getAttribute('aria-label')]).toEqual([null, '', 'Deploy · 40% done'])
    again.unmount()
    localStorage.setItem('specdrop:quick', 'off')
    shell()
    await act(async () => {})
    expect(screen.queryByLabelText('In-progress tasks')).toBeNull()
    loc.pathname = '/'
    localStorage.clear()
  })

  it('quick access bar: hovering or focusing a pill shows its card, leaving hides it', async () => {
    const started = new Date(Date.now() - 125e3).toISOString(), activity = new Date(Date.now() - 30e3).toISOString()
    fetch.mockImplementation(async (url: string) => res(url === '/api/active' ? [
      { id: 'a1', title: 'Deploy', project: 'Alpha', progress: 40, started, activity, last: '40% · tests pass', question: null },
      { id: 'a2', title: '', project: '', waiting: 1, progress: null, started, activity: null, last: 'Which DB?', question: 'Which DB?' },
      { id: 'a3', title: 'Bare' },
    ] : {}))
    shell()
    await act(async () => {})
    const pill = screen.getByText('Deploy').closest('a')!
    fireEvent.mouseEnter(pill)
    const card = screen.getByRole('tooltip')
    expect(pill.getAttribute('aria-describedby')).toBe('quick-card')
    expect(card.textContent).toContain('Alpha')
    expect(card.textContent).toContain('in progress')
    expect(card.textContent).toMatch(/running 2m \d+s · last update \d+s ago/)
    expect(card.textContent).toContain('40%')
    expect(card.querySelector('.quick-last')!.textContent).toBe('latest40% · tests pass')
    fireEvent.mouseLeave(pill)
    expect(screen.queryByRole('tooltip')).toBeNull()
    const asks = screen.getByText('Untitled task').closest('a')!
    fireEvent.focus(asks)
    const card2 = screen.getByRole('tooltip')
    expect(card2.textContent).toContain('Untitled project')
    expect(card2.textContent).toContain('asks you something')
    expect(card2.querySelector('.quick-last')!.textContent).toBe('agent asksWhich DB?')
    fireEvent.blur(asks)
    fireEvent.mouseEnter(screen.getByText('Bare').closest('a')!)
    expect(screen.getByRole('tooltip').textContent).toBe('Barein progress') // nothing more known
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
    // and a card in the corner, until dismissed or the next page
    const cards = () => [...document.querySelectorAll('.finished-card a')].map((a) => [a.textContent, a.getAttribute('href')])
    expect(cards()).toEqual([['✗ failedT a2', '/t/a2']])
    shown[0].onclick!()
    expect(loc.href).toBe('/t/a1')
    act(() => { dispatchEvent(new Event('focus')) }) // seen
    expect(document.title).toBe('(1) specdrop')
    active = []
    await poll()
    expect(document.title).toBe('✓ specdrop')
    expect(shown.at(-1)).toMatchObject({ title: '✓ done', opts: { body: 'T a1' } })
    expect(cards()).toEqual([['✗ failedT a2', '/t/a2'], ['✓ doneT a1', '/t/a1']])
    fireEvent.click(screen.getByRole('button', { name: 'dismiss T a2' }))
    expect(cards()).toEqual([['✓ doneT a1', '/t/a1']])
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
    expect(screen.getAllByRole('option')).toHaveLength(7) // 5 hits, then new note and notes
    expect(screen.getAllByRole('option').slice(5).map((o) => o.querySelector('.hit-title')!.textContent)).toEqual(['new note', 'notes'])
    expect([...document.querySelectorAll('.hit-state')].map((s) => s.textContent)).toEqual(['in progress', 'done']) // tasks say their status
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

  it('keyboard moves and opens hits; Enter waits for the results of what you typed', async () => {
    const { input } = await open()
    fireEvent.change(input, { target: { value: 'pro' } })
    fireEvent.keyDown(input, { key: 'Enter' }) // the hits still answer '': nothing opens
    expect(loc.href).toBe('')
    fireEvent.change(input, { target: { value: '' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const selected = () => screen.getAllByRole('option').findIndex((o) => o.getAttribute('aria-selected') === 'true')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(selected()).toBe(0)
    for (let i = 0; i < 9; i++) fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(selected()).toBe(6)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(loc.href).toBe('/notes')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'ArrowUp' })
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

  it('a slow answer to an older query does not replace the current one', async () => {
    let slow: (v: unknown) => void = () => {}
    fetch.mockImplementation((url: string) => (url.includes('q=a&') ? new Promise((r) => { slow = r }) : Promise.resolve(res([hits[0]]))))
    const { input } = await open()
    fireEvent.change(input, { target: { value: 'a' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(120) }) // 'a' is on its way
    fireEvent.change(input, { target: { value: '' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    await act(async () => { slow(res(hits)) })
    expect(document.querySelectorAll('#palette-results li')).toHaveLength(1)
    fireEvent.keyDown(input, { key: 'Enter' }) // the hits still answer the current query
    expect(loc.href).toBe('/p/p1')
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

  it('failed search shows empty; Enter with no hits makes a new note', async () => {
    fetch.mockImplementation(async (url: string) => (url === '/api/notes' ? res({ id: 'n9' }) : res({ error: 'x' }, 500)))
    const { input } = await open()
    screen.getByText('nothing matches “”')
    fireEvent.keyDown(input, { key: 'Enter' })
    await act(async () => {})
    expect(fetch).toHaveBeenCalledWith('/api/notes', expect.objectContaining({ method: 'POST', body: '{"title":""}' }))
    expect(loc.href).toBe('/notes/n9')
    cleanup()
    await open()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: ' buy milk ' } }) // the query titles the new note
    await act(async () => { await vi.advanceTimersByTimeAsync(120) })
    screen.getByText('new note “buy milk”')
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' }) // a second one while the first is on its way: no second note
    expect(fetch).toHaveBeenLastCalledWith('/api/notes', expect.objectContaining({ body: '{"title":"buy milk"}' }))
    expect(fetch.mock.calls.filter(([u]) => u === '/api/notes')).toHaveLength(2)
  })
})
