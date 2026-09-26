import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { ConfirmDialog, CopyButton, ErrorBoundary, ErrorPage, Logo, PasswordDialog, Popover, ProfileDialog, SaveState, Status, TokenDialog, applyTheme, fullName, getTheme, getWidth, setTheme, setWidth, useAutosave, useColorScheme } from './ui.tsx'

const res = (data: unknown, status = 200) => ({ ok: status < 400, status, statusText: 'x', json: async () => data })

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('small bits', () => {
  it('Logo links only with href', () => {
    const { container, rerender } = render(<Logo href="/" />)
    expect(container.querySelector('a.logo')?.getAttribute('href')).toBe('/')
    rerender(<Logo />)
    expect(container.querySelector('a')).toBeNull()
    expect(container.querySelector('span.logo')).not.toBeNull()
  })

  it('Status shows spaces', () => {
    render(<Status value="in_progress" />)
    expect(screen.getByText('in progress').className).toBe('status status-in_progress')
  })

  it('SaveState labels', () => {
    const { rerender } = render(<SaveState state="saving" />)
    screen.getByText('saving…')
    rerender(<SaveState state="error" />)
    screen.getByText('save failed')
    rerender(<SaveState state="saved" />)
    screen.getByText('saved')
  })

  it('CopyButton copies and resets', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const { rerender } = render(<CopyButton label="copy" text="t" />)
    expect(screen.getByRole('button').className).toBe('copy')
    await act(async () => { fireEvent.click(screen.getByRole('button')) })
    expect(writeText).toHaveBeenCalledWith('t')
    screen.getByText('copied ✓')
    await act(async () => { vi.advanceTimersByTime(1500) })
    screen.getByText('copy')
    rerender(<CopyButton label="copy" text="t" primary />)
    expect(screen.getByRole('button').className).toBe('copy primary')
    writeText.mockRejectedValueOnce(new Error('denied'))
    await act(async () => { fireEvent.click(screen.getByRole('button')) })
    screen.getByText('copy')
  })
})

describe('theme', () => {
  const Scheme = () => <p>{useColorScheme()}</p>
  afterEach(() => { localStorage.clear(); delete document.documentElement.dataset.theme })

  it('stores the choice and resolves system from the OS', async () => {
    render(<Scheme />)
    expect(getTheme()).toBe('system')
    await act(async () => setTheme('dark'))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(getTheme()).toBe('dark')
    screen.getByText('dark')
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    await act(async () => setTheme('system'))
    expect(document.documentElement.dataset.theme).toBe('dark')
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    await act(async () => applyTheme())
    screen.getByText('light')
    localStorage.setItem('specdrop:theme', 'neon')
    expect(getTheme()).toBe('system')
    await act(async () => setTheme('solarized-light'))
    expect(getTheme()).toBe('solarized-light')
    expect(document.documentElement.dataset).toMatchObject({ theme: 'light', palette: 'solarized-light' })
    screen.getByText('light') // BlockNote & co follow the base scheme
    await act(async () => setTheme('tokyo-night'))
    screen.getByText('dark')
    localStorage.setItem('specdrop:theme', 'toString')
    expect(getTheme()).toBe('system')
    delete document.documentElement.dataset.palette
    const meta = Object.assign(document.createElement('meta'), { name: 'theme-color', content: '#fff' })
    document.head.append(meta)
    document.documentElement.style.setProperty('--paper', '#282a36')
    await act(async () => applyTheme())
    expect(meta.content).toBe('#282a36') // browser chrome follows the page
    meta.remove()
    document.documentElement.style.removeProperty('--paper')
  })

  it('works without storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    expect(getTheme()).toBe('system')
    setTheme('light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})

describe('ErrorPage', () => {
  it('404 with history offers go back', () => {
    const back = vi.fn()
    vi.stubGlobal('history', { length: 2, back })
    render(<ErrorPage code={404} />)
    screen.getByText('404')
    screen.getByText(/no such page/)
    fireEvent.click(screen.getByText('go back'))
    expect(back).toHaveBeenCalled()
  })

  it('404 without history hides go back, shows detail', () => {
    vi.stubGlobal('history', { length: 1, back() {} })
    render(<ErrorPage code={404} detail="gone" />)
    screen.getByText(/cd: gone/)
    expect(screen.queryByText('go back')).toBeNull()
  })

  it('500 reloads', () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { pathname: '/x', reload })
    const { rerender } = render(<ErrorPage code={500} />)
    screen.getByText(/something broke/)
    fireEvent.click(screen.getByText('reload'))
    expect(reload).toHaveBeenCalled()
    rerender(<ErrorPage code={500} detail="db down" />)
    screen.getByText('error: db down')
  })

  it('ErrorBoundary renders 500 on crash', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const Boom = () => { throw new Error('kaboom') }
    render(<ErrorBoundary><Boom /></ErrorBoundary>)
    screen.getByText('error: kaboom')
  })

  it('ErrorBoundary passes children through', () => {
    render(<ErrorBoundary><p>ok</p></ErrorBoundary>)
    screen.getByText('ok')
  })
})

describe('ConfirmDialog', () => {
  const setup = (onConfirm = vi.fn(async () => {})) => {
    const onClose = vi.fn()
    const r = render(<ConfirmDialog title="T" body="B" action="do it" onConfirm={onConfirm} onClose={onClose} />)
    return { ...r, onClose, onConfirm, dialog: r.container.querySelector('dialog')! }
  }

  it('opens modal; cancel, Esc and backdrop close', () => {
    const { dialog, onClose } = setup()
    expect(dialog.open).toBe(true)
    fireEvent.click(screen.getByText('cancel'))
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    fireEvent.click(dialog)
    expect(onClose).toHaveBeenCalledTimes(3)
    fireEvent.click(screen.getByText('B'))
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('confirms then closes', async () => {
    const { onClose, onConfirm } = setup()
    await act(async () => { fireEvent.click(screen.getByText('do it')) })
    expect(onConfirm).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('shows the error and stays open', async () => {
    const { onClose } = setup(vi.fn(async () => { throw new Error('denied') }))
    await act(async () => { fireEvent.click(screen.getByText('do it')) })
    screen.getByText('denied')
    expect(onClose).not.toHaveBeenCalled()
    expect((screen.getByText('do it') as HTMLButtonElement).disabled).toBe(false)
  })

  it('ignores Esc and backdrop while busy', async () => {
    let done!: () => void
    const { dialog, onClose } = setup(vi.fn(() => new Promise<void>((r) => { done = r })))
    await act(async () => { fireEvent.click(screen.getByText('do it')) })
    screen.getByText('working…')
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    fireEvent.click(dialog)
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => done())
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('Popover', () => {
  const setup = () => render(
    <div>
      <p>outside</p>
      <Popover label="L" title="menu"><p>note</p><button>act</button></Popover>
    </div>,
  )
  const toggle = () => screen.getByRole('button', { name: 'menu' })

  it('toggles and closes on outside pointerdown', () => {
    setup()
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(toggle())
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    fireEvent.pointerDown(screen.getByText('note'))
    screen.getByRole('menu')
    fireEvent.pointerDown(screen.getByText('outside'))
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(toggle())
    fireEvent.click(toggle())
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('closes on Esc only', () => {
    setup()
    fireEvent.click(toggle())
    fireEvent.keyDown(window, { key: 'a' })
    screen.getByRole('menu')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('reports toggles', () => {
    const onToggle = vi.fn()
    render(<Popover label="L" title="menu" onToggle={onToggle}><p>x</p></Popover>)
    fireEvent.click(toggle())
    fireEvent.click(toggle())
    expect(onToggle.mock.calls).toEqual([[true], [false]])
  })

  it('closes after picking a button, not on plain text', () => {
    setup()
    fireEvent.click(toggle())
    fireEvent.click(screen.getByText('note'))
    screen.getByRole('menu')
    fireEvent.click(screen.getByText('act'))
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('PasswordDialog', () => {
  const setup = () => {
    const onClose = vi.fn()
    const r = render(<PasswordDialog userId="u1" title="pw" onClose={onClose} />)
    return { ...r, onClose, dialog: r.container.querySelector('dialog')! }
  }

  it('saves the new password', async () => {
    const fetch = vi.fn(async () => res({}))
    vi.stubGlobal('fetch', fetch)
    const { onClose, dialog } = setup()
    expect(dialog.open).toBe(true)
    fireEvent.change(screen.getByPlaceholderText(/new password/), { target: { value: 'secret123' } })
    await act(async () => { fireEvent.submit(dialog.querySelector('form')!) })
    expect(fetch).toHaveBeenCalledWith('/api/users/u1', expect.objectContaining({ method: 'PATCH', body: '{"password":"secret123"}' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('shows errors', async () => {
    vi.stubGlobal('fetch', async () => res({ error: 'too short' }, 400))
    const { onClose, dialog } = setup()
    await act(async () => { fireEvent.submit(dialog.querySelector('form')!) })
    screen.getByText('too short')
    expect(onClose).not.toHaveBeenCalled()
    screen.getByText('save')
  })

  it('cancel and Esc close', () => {
    const { onClose, dialog } = setup()
    fireEvent.click(screen.getByText('cancel'))
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('ProfileDialog', () => {
  const setup = () => {
    const onClose = vi.fn(), onSaved = vi.fn()
    const r = render(<ProfileDialog user={{ id: 'u1', email: 'a@x', first_name: 'Ann' }} title="profile" onSaved={onSaved} onClose={onClose} />)
    return { ...r, onClose, onSaved, dialog: r.container.querySelector('dialog')! }
  }

  it('saves names and email', async () => {
    const fetch = vi.fn(async () => res({}))
    vi.stubGlobal('fetch', fetch)
    const { onClose, onSaved, dialog } = setup()
    expect((screen.getByLabelText('first name') as HTMLInputElement).value).toBe('Ann')
    fireEvent.change(screen.getByLabelText('last name'), { target: { value: 'Lee' } })
    fireEvent.change(screen.getByLabelText('email'), { target: { value: 'ann@x' } })
    await act(async () => { fireEvent.submit(dialog.querySelector('form')!) })
    expect(JSON.parse((fetch.mock.calls[0] as any)[1].body)).toEqual({ first_name: 'Ann', last_name: 'Lee', email: 'ann@x' })
    expect(onSaved).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('shows errors; cancel and Esc close', async () => {
    vi.stubGlobal('fetch', async () => res({ error: 'Email already in use' }, 409))
    const { onClose, onSaved, dialog } = setup()
    await act(async () => { fireEvent.submit(dialog.querySelector('form')!) })
    screen.getByText('Email already in use')
    expect(onSaved).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('cancel'))
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('fullName joins what is set', () => {
    expect(fullName({ email: 'a', first_name: 'A', last_name: 'B' })).toBe('A B')
    expect(fullName({ email: 'a', last_name: 'B' })).toBe('B')
    expect(fullName({ email: 'a' })).toBe('')
  })
})

describe('page width', () => {
  it('stores the choice on <html>, defaults to normal', () => {
    expect(getWidth()).toBe('normal')
    setWidth('wide')
    expect(getWidth()).toBe('wide')
    expect(document.documentElement.dataset.width).toBe('wide')
    setWidth('full')
    expect(getWidth()).toBe('full')
    localStorage.setItem('specdrop:width', 'huge')
    expect(getWidth()).toBe('normal')
    localStorage.clear()
  })
})

describe('useAutosave', () => {
  let hook: ReturnType<typeof useAutosave>
  const Probe = () => { hook = useAutosave('/api/x'); return <SaveState state={hook.state} /> }
  const unload = () => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented }

  it('debounces, merges, retries after failure and warns on unload', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn(async () => res({ error: 'offline' }, 500))
    vi.stubGlobal('fetch', fetch)
    const { unmount } = render(<Probe />)
    expect(unload()).toBe(false)

    act(() => { hook.save({ a: 1 }); hook.save({ b: 2 }) })
    screen.getByText('saving…')
    expect(unload()).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(700) })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse((fetch.mock.calls[0] as any)[1].body)).toEqual({ a: 1, b: 2 })
    screen.getByText('save failed')
    expect(unload()).toBe(true)

    fetch.mockImplementation(async () => res({}))
    act(() => hook.save({ c: 3 }, 0))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(JSON.parse((fetch.mock.calls[1] as any)[1].body)).toEqual({ a: 1, b: 2, c: 3 })
    screen.getByText('saved')
    expect(unload()).toBe(false)

    act(() => hook.save({ d: 4 }))
    unmount()
    expect(unload()).toBe(false)
  })
})

describe('TokenDialog', () => {
  const setup = async (fetch: (url: string, init?: RequestInit) => Promise<unknown>) => {
    vi.stubGlobal('fetch', vi.fn(fetch))
    const onClose = vi.fn()
    const r = render(<TokenDialog onClose={onClose} />)
    await act(async () => {})
    return { ...r, onClose, dialog: r.container.querySelector('dialog')! }
  }

  it('creates a token and shows it once, ready to paste', async () => {
    const { dialog } = await setup(async (url, init) => url === '/api/me' ? res({ user: { token: 0 } }) : res(init?.method === 'POST' ? { token: 'sd_abc' } : {}))
    expect(dialog.open).toBe(true)
    screen.getByText('No token yet.')
    expect(screen.queryByText('revoke')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByText('create token')) })
    expect(fetch).toHaveBeenCalledWith('/api/token', expect.objectContaining({ method: 'POST' }))
    screen.getByText('export SPECDROP_TOKEN=sd_abc')
    screen.getByText('copy')
    expect(screen.queryByText('new token')).toBeNull()
  })

  it('replaces or revokes an existing token; errors show; close and Esc close', async () => {
    const { onClose, dialog } = await setup(async (url, init) => url === '/api/me' ? res({ user: { token: 1 } })
      : init?.method === 'DELETE' ? res({ ok: true }) : res({ error: 'nope' }, 500))
    screen.getByText('You have a token. A new one replaces it.')
    await act(async () => { fireEvent.click(screen.getByText('new token')) })
    screen.getByText('nope')
    await act(async () => { fireEvent.click(screen.getByText('revoke')) })
    expect(fetch).toHaveBeenCalledWith('/api/token', expect.objectContaining({ method: 'DELETE' }))
    screen.getByText('No token yet.')
    expect(screen.queryByText('nope')).toBeNull()
    fireEvent.click(screen.getByText('close'))
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('a failed /api/me shows the error and still allows a new token', async () => {
    await setup(async () => res({ error: 'offline' }, 500))
    screen.getByText('offline')
    screen.getByText('No token yet.')
  })

  it('one request at a time', async () => {
    let done = (_: unknown) => {}
    await setup((url) => url === '/api/me' ? Promise.resolve(res({ user: { token: 0 } })) : new Promise((r) => { done = r }))
    fireEvent.click(screen.getByText('create token'))
    expect((screen.getByText('create token') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { done(res({ token: 'sd_x' })) })
    screen.getByText('export SPECDROP_TOKEN=sd_x')
  })
})
