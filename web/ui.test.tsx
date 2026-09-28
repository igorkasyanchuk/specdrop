import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { ConfirmDialog, CopyButton, ErrorBoundary, ErrorPage, Lightbox, Logo, PasswordDialog, Popover, ProfileDialog, SaveState, Status, TokenPanel, applyTheme, chime, getSound, primeAudio, setSound, useVoice, fullName, getTheme, getFontSize, getWidth, setTheme, setFontSize, setWidth, useAutosave, useColorScheme } from './ui.tsx'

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
    expect(document.title).toBe('404 · specdrop')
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

  it('plain: a primary button and no warning mark for things nothing is lost by', () => {
    render(<ConfirmDialog plain title="archive?" body="B" action="archive" onConfirm={() => {}} onClose={() => {}} />)
    expect(screen.getByText('archive').className).toBe('primary')
    expect(screen.getByText('archive?').className).toBe('confirm-title plain')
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
    fireEvent.keyDown(window, { key: 'z' })
    screen.getByRole('menu')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('letters: each item shows one and a press clicks it; data-key goes first, fields and modifiers are left alone', () => {
    const del = vi.fn(), dup = vi.fn(), arc = vi.fn()
    render(<Popover label="L" title="menu"><p>note</p><button onClick={dup}>duplicate</button><button onClick={arc}>archive</button>
      <button data-key="d" onClick={del}>delete</button><a href="#x">?!</a><input aria-label="field" /></Popover>)
    fireEvent.click(toggle())
    expect(['duplicate', 'archive', 'delete', '?!'].map((t) => screen.getByText(t).dataset.hint)).toEqual(['u', 'a', 'd', undefined])
    expect(screen.getByText('note').dataset.hint).toBeUndefined()
    fireEvent.keyDown(screen.getByLabelText('field'), { key: 'd' })
    fireEvent.keyDown(window, { key: 'd', metaKey: true })
    fireEvent.keyDown(window, { key: 'x' })
    expect(del).not.toHaveBeenCalled()
    screen.getByRole('menu')
    fireEvent.keyDown(window, { key: 'd' })
    expect(del).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull() // the click closes it, like a mouse click
    fireEvent.click(toggle())
    fireEvent.keyDown(window, { key: 'u' })
    expect(dup).toHaveBeenCalledTimes(1)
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

describe('text size', () => {
  it('stores the choice on <html>, defaults to normal', () => {
    expect(getFontSize()).toBe('normal')
    setFontSize('large')
    expect(getFontSize()).toBe('large')
    expect(document.documentElement.dataset.font).toBe('large')
    localStorage.setItem('specdrop:font', 'huge')
    expect(getFontSize()).toBe('normal')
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

describe('TokenPanel', () => {
  const laptop = { id: 'k1', name: 'laptop', created_at: '2026-09-01T10:00:00.000Z', last_used_at: '2026-09-02T10:00:00.000Z' }
  const setup = async (fetch: (url: string, init?: RequestInit) => Promise<unknown>) => {
    vi.stubGlobal('fetch', vi.fn(fetch))
    const r = render(<TokenPanel />)
    await act(async () => {})
    return r
  }

  it('lists none, then makes a named token and shows it once, ready to paste', async () => {
    await setup(async (url, init) => res(init?.method === 'POST'
      ? { id: 'k2', name: JSON.parse(String(init.body)).name || 'computer 1', created_at: laptop.created_at, last_used_at: null, token: 'sd_abc' } : []))
    screen.getByText('No tokens yet.')
    expect(screen.getByLabelText('token name').getAttribute('placeholder')).toBe('computer 1')
    fireEvent.change(screen.getByLabelText('token name'), { target: { value: 'work mac' } })
    await act(async () => { fireEvent.click(screen.getByText('+ new token')) })
    expect(fetch).toHaveBeenCalledWith('/api/tokens', expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'work mac' }) }))
    screen.getByText('export SPECDROP_TOKEN=sd_abc')
    screen.getByText(/“work mac”, shown once/)
    screen.getByText('copy')
    screen.getByText('never used', { exact: false })
    expect((screen.getByLabelText('token name') as HTMLInputElement).value).toBe('')
    expect(screen.getByLabelText('token name').getAttribute('placeholder')).toBe('computer 2')
  })

  it('revokes one token; errors show; the default name skips one in use', async () => {
    await setup(async (url, init) => init?.method === 'DELETE' ? res({ ok: true }) : init?.method === 'POST' ? res({ error: 'nope' }, 500)
      : res([laptop, { ...laptop, id: 'k2', name: 'computer 3', last_used_at: null }, { ...laptop, id: 'k3', name: 'ci', last_used_at: null }]))
    expect(screen.getByLabelText('token name').getAttribute('placeholder')).toBe('computer 4')
    screen.getByText('laptop')
    screen.getByText(/used/, { selector: '.tokens li:first-child .muted' })
    await act(async () => { fireEvent.click(screen.getByText('+ new token')) })
    screen.getByText('nope')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'revoke laptop' })) })
    expect(fetch).toHaveBeenCalledWith('/api/tokens/k1', expect.objectContaining({ method: 'DELETE' }))
    expect(screen.queryByText('laptop')).toBeNull()
    screen.getByText('ci')
    expect(screen.queryByText('nope')).toBeNull()
  })

  it('the token just shown stays when another one with its name is revoked', async () => {
    await setup(async (url, init) => init?.method === 'DELETE' ? res({ ok: true })
      : init?.method === 'POST' ? res({ ...laptop, id: 'k9', last_used_at: null, token: 'sd_new' }) : res([laptop]))
    await act(async () => { fireEvent.click(screen.getByText('+ new token')) })
    screen.getByText('export SPECDROP_TOKEN=sd_new')
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'revoke laptop' })[0]) })
    expect(fetch).toHaveBeenCalledWith('/api/tokens/k1', expect.objectContaining({ method: 'DELETE' }))
    screen.getByText('export SPECDROP_TOKEN=sd_new')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'revoke laptop' })) })
    expect(screen.queryByText('export SPECDROP_TOKEN=sd_new')).toBeNull()
  })

  it('one request at a time; a failed list shows its error', async () => {
    let done = (_: unknown) => {}
    await setup((_, init) => (init?.method === 'POST' ? new Promise((r) => { done = r }) : Promise.resolve(res([]))))
    fireEvent.click(screen.getByText('+ new token'))
    expect((screen.getByText('+ new token') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { done(res({ ...laptop, token: 'sd_x' })) })
    screen.getByText('export SPECDROP_TOKEN=sd_x')
    cleanup()
    await setup(async () => res({ error: 'down' }, 500))
    screen.getByText('down')
    expect((screen.getByText('+ new token') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Lightbox', () => {
  const pics = [{ url: '/a.png', caption: 'A' }, { url: '/b.png', caption: 'B' }, { url: '/c.png', caption: 'C' }]
  const swipe = (el: Element, from: [number, number], to: [number, number], fingers = 1) => {
    fireEvent.touchStart(el, { touches: Array.from({ length: fingers }, () => ({ clientX: from[0], clientY: from[1] })) })
    fireEvent.touchEnd(el, { changedTouches: [{ clientX: to[0], clientY: to[1] }] })
  }
  const shown = () => document.querySelector('.lb-stage img')!.getAttribute('src')

  it('phones swipe left for the next image, right for the previous; short, vertical and pinch moves do nothing', () => {
    render(<Lightbox pics={pics} start={0} onClose={() => {}} />)
    const stage = document.querySelector('.lb-stage')!
    swipe(stage, [300, 200], [100, 210])
    expect(shown()).toBe('/b.png')
    swipe(stage, [100, 200], [300, 190])
    expect(shown()).toBe('/a.png')
    swipe(stage, [100, 200], [300, 200])
    expect(shown()).toBe('/c.png') // wraps around
    swipe(stage, [300, 200], [280, 200]) // too short
    swipe(stage, [300, 100], [240, 400]) // mostly vertical: scrolling, not a swipe
    swipe(stage, [300, 200], [100, 200], 2) // pinch zoom
    expect(shown()).toBe('/c.png')
    fireEvent.touchEnd(stage, { changedTouches: [{ clientX: 0, clientY: 0 }] }) // no start
    expect(shown()).toBe('/c.png')
  })

  it('a single image ignores swipes', () => {
    render(<Lightbox pics={pics.slice(0, 1)} start={0} onClose={() => {}} />)
    swipe(document.querySelector('.lb-stage')!, [300, 200], [100, 200])
    expect(shown()).toBe('/a.png')
  })
})

describe('sound', () => {
  it('chime plays two notes unless muted; force plays anyway; no audio support is fine', () => {
    const tones = vi.fn()
    vi.stubGlobal('AudioContext', class {
      currentTime = 0
      destination = {}
      resume = async () => {}
      createOscillator() { tones(); return { frequency: {}, connect: (g: any) => g, start() {}, stop() {} } }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (d: any) => d } }
    })
    expect(getSound()).toBe(true)
    chime()
    expect(tones).toHaveBeenCalledTimes(2)
    setSound(false)
    expect(getSound()).toBe(false)
    chime()
    expect(tones).toHaveBeenCalledTimes(2)
    chime(true) // the ▶ play button on /profile
    expect(tones).toHaveBeenCalledTimes(4)
    expect(primeAudio()).toBeDefined()
    localStorage.clear()
  })
})

describe('useVoice', () => {
  let rec: any
  const Probe = () => {
    const [text, setText] = useState('')
    const voice = useVoice((w) => setText((t) => `${t}[${w}]`))
    if (!voice) return <p>no voice</p>
    return <><button onClick={voice.toggle}>{voice.on ? 'stop' : 'talk'}</button><p>{text}</p><p>{voice.error}</p></>
  }
  const results = (resultIndex: number, ...list: [string, boolean][]) =>
    ({ resultIndex, results: list.map(([t, isFinal]) => Object.assign([{ transcript: t }], { isFinal })) })

  it('is null without speech recognition', () => {
    render(<Probe />)
    screen.getByText('no voice')
  })

  it('adds final phrases, stops on toggle, shows errors, uses the dictation language', () => {
    localStorage.setItem('specdrop:lang', 'uk-UA')
    const stop = vi.fn(), abort = vi.fn()
    vi.stubGlobal('SpeechRecognition', class { start() { rec = this } stop = stop; abort = abort })
    const { unmount } = render(<Probe />)
    fireEvent.click(screen.getByText('talk'))
    expect(rec).toMatchObject({ lang: 'uk-UA', continuous: true, interimResults: false })
    act(() => rec.onresult(results(0, [' yes please ', true], ['and', false])))
    screen.getByText('[yes please]')
    fireEvent.click(screen.getByText('stop'))
    expect(stop).toHaveBeenCalled()
    act(() => rec.onerror({ error: 'aborted' }))
    act(() => rec.onerror({ error: 'not-allowed' }))
    screen.getByText(/microphone access was blocked/)
    act(() => rec.onerror({ error: 'odd' }))
    screen.getByText('voice input failed: odd')
    act(() => rec.onend())
    fireEvent.click(screen.getByText('talk'))
    unmount()
    expect(abort).toHaveBeenCalled()
    localStorage.clear()
  })

  it('a failing start shows why', () => {
    vi.stubGlobal('webkitSpeechRecognition', class { start() { throw new Error('busy') } stop() {} abort() {} })
    render(<Probe />)
    fireEvent.click(screen.getByText('talk'))
    screen.getByText('voice input failed: busy')
    screen.getByText('talk')
  })
})
