import { afterEach, describe, expect, it, vi } from 'vitest'
import { aiPrompt, api, copy, createTask, fmtDate, fmtTime, getDateFormat, setDateFormat, taskLink, toast, upload } from './api.ts'

const res = (data: unknown, status = 200, statusText = 'OK') =>
  ({ ok: status < 400, status, statusText, json: async () => { if (data === undefined) throw new Error('no json'); return data } })

afterEach(() => vi.unstubAllGlobals())

describe('api', () => {
  it('GETs without a body and returns JSON', async () => {
    const fetch = vi.fn(async () => res({ a: 1 }))
    vi.stubGlobal('fetch', fetch)
    expect(await api('/x')).toEqual({ a: 1 })
    expect(fetch).toHaveBeenCalledWith('/x', { method: 'GET', headers: undefined, body: undefined })
  })

  it('sends JSON bodies', async () => {
    const fetch = vi.fn(async () => res({}))
    vi.stubGlobal('fetch', fetch)
    await api('/x', { method: 'POST', body: { b: 2 } })
    expect(fetch).toHaveBeenCalledWith('/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"b":2}' })
  })

  it('throws the server error with status', async () => {
    vi.stubGlobal('fetch', async () => res({ error: 'nope' }, 403))
    await expect(api('/x')).rejects.toMatchObject({ message: 'nope', status: 403 })
  })

  it('falls back to statusText when the body is not JSON', async () => {
    vi.stubGlobal('fetch', async () => res(undefined, 500, 'Server Error'))
    await expect(api('/x')).rejects.toMatchObject({ message: 'Server Error', status: 500 })
  })
})

describe('upload', () => {
  it('posts form data and returns the result', async () => {
    const fetch = vi.fn(async (_u: string, init: RequestInit) => { expect(init.body).toBeInstanceOf(FormData); return res({ url: '/files/a', name: 'a', size: 1 }) })
    vi.stubGlobal('fetch', fetch)
    expect(await upload('t1', new File(['x'], 'a'))).toEqual({ url: '/files/a', name: 'a', size: 1 })
    expect(fetch.mock.calls[0][0]).toBe('/api/tasks/t1/files')
  })

  it('throws on failure', async () => {
    vi.stubGlobal('fetch', async () => res({ error: 'too big' }, 413))
    await expect(upload('t1', new File(['x'], 'a'))).rejects.toThrow('too big')
    vi.stubGlobal('fetch', async () => res(undefined, 500, 'boom'))
    await expect(upload('t1', new File(['x'], 'a'))).rejects.toThrow('boom')
  })
})

describe('createTask', () => {
  it('creates a blank task and navigates to it', async () => {
    const fetch = vi.fn(async () => res({ id: 'n1' }))
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('location', { href: '' })
    await createTask('p1')
    expect(fetch).toHaveBeenCalledWith('/api/projects/p1/tasks', { method: 'POST', headers: undefined, body: undefined })
    expect(location.href).toBe('/t/n1')
  })

  it('passes template and date suffix', async () => {
    const fetch = vi.fn(async (_u: string, _i: RequestInit) => res({ id: 'n2' }))
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('location', { href: '' })
    await createTask('p1', 'tpl')
    const body = JSON.parse(fetch.mock.calls[0][1].body as string)
    expect(body.template).toBe('tpl')
    expect(typeof body.suffix).toBe('string')
    expect(location.href).toBe('/t/n2')
  })
})

describe('helpers', () => {
  it('builds links and prompts', () => {
    expect(taskLink('abc')).toBe(`${location.origin}/t/abc`)
    expect(aiPrompt('abc')).toContain(taskLink('abc'))
  })

  it('copies via the clipboard', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await copy('hi')
    expect(writeText).toHaveBeenCalledWith('hi')
    expect(document.querySelector('.toast[role=status]')!.textContent).toBe('copied to clipboardhi')
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new Error('denied') } } })
    expect(await copy('no')).toBe(false)
    expect(document.querySelector('.toast.failed b')!.textContent).toMatch(/couldn't copy/)
  })

  it('toast shows one short preview, then goes away', () => {
    vi.useFakeTimers()
    toast('a'.repeat(100))
    toast('  two\n lines <b>x</b> ')
    expect(document.querySelectorAll('.toast')).toHaveLength(1)
    expect(document.querySelector('.toast span')!.textContent).toBe('two lines <b>x</b>')
    toast('b'.repeat(100))
    expect(document.querySelector('.toast span')!.textContent).toBe(`${'b'.repeat(80)}…`)
    vi.advanceTimersByTime(2200)
    expect(document.querySelector('.toast')).toBeNull()
    vi.useRealTimers()
  })

  it('formats dates and times as picked on /profile', () => {
    const at = new Date(2026, 0, 2, 15, 4, 5).toISOString() // local time
    expect(getDateFormat()).toBe('auto')
    expect(fmtDate(at)).toMatch(/2026/)
    expect(fmtDate(at, '24h')).toMatch(/15:04/)
    expect(fmtDate(at, '12h')).toMatch(/3:04\s?PM/i)
    expect(fmtTime(at, '24h')).toMatch(/^15:04:05/)
    setDateFormat('iso')
    expect(getDateFormat()).toBe('iso')
    expect(fmtDate(at)).toBe('2026-01-02 15:04')
    expect(fmtTime(at)).toBe('15:04:05')
    expect(fmtDate(at, 'eu')).toBe('02.01.2026 15:04')
    expect(fmtTime(at, 'eu')).toBe('15:04:05')
    expect(fmtDate(at, 'us')).toBe('1/2/2026 3:04 PM')
    expect(fmtTime(at, 'us')).toBe('3:04:05 PM')
    expect(fmtDate(new Date(2026, 0, 2, 0, 7).toISOString(), 'us')).toBe('1/2/2026 12:07 AM')
    localStorage.setItem('specdrop:datefmt', 'toString')
    expect(getDateFormat()).toBe('auto')
    localStorage.clear()
  })
})
