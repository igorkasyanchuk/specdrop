import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { useContext } from 'react'

vi.mock('./task.tsx', () => ({ TaskPage: ({ id, template }: { id: string; template?: boolean }) => <p>{template ? 'template' : 'task'} {id}</p> }))
vi.mock('./pages.tsx', async () => {
  const { MeContext } = await import('./shell.tsx')
  return {
    Admin: () => <p>admin</p>,
    Docs: () => <p>docs</p>,
    ProjectSettings: ({ id }: { id: string }) => <p>settings {id}</p>,
    Landing: () => <p>landing</p>,
    Login: () => <p>login</p>,
    ProjectPage: ({ id }: { id: string }) => <p>project {id}</p>,
    Projects: () => <p>projects {useContext(MeContext)?.email}</p>,
    Templates: ({ notes }: { notes?: boolean }) => <p>{notes ? 'notes' : 'templates'}</p>,
  }
})

const res = (data: unknown, status = 200) => ({ ok: status < 400, status, statusText: 'x', json: async () => data })
const user = { id: 'u1', email: 'ann@x.io', admin: 1 }

afterEach(() => { vi.unstubAllGlobals(); document.getElementById('root')?.remove() })

const visit = async (pathname: string, me: typeof user | null = user) => {
  const replace = vi.fn()
  vi.stubGlobal('location', { pathname, replace, origin: 'http://x' })
  vi.stubGlobal('fetch', vi.fn(async () => me ? res({ user: me }) : res({ error: 'no' }, 401)))
  const { App } = await import('./main.tsx')
  const r = render(<App />)
  expect(r.container.innerHTML).toBe('')
  await act(async () => {})
  return { ...r, replace }
}

describe('App routing', () => {
  it.each([
    ['/', 'projects ann@x.io'],
    ['/login', 'login'],
    ['/p/abc-1', 'project abc-1'],
    ['/p/abc-1/settings', 'settings abc-1'],
    ['/docs', 'docs'],
    ['/t/t-1', 'task t-1'],
    ['/templates', 'templates'],
    ['/templates/tp1', 'template tp1'],
    ['/notes', 'notes'],
    ['/notes/n1', 'template n1'], // TaskPage tells a note by its row
    ['/admin', 'admin'],
  ])('%s → %s', async (path, text) => {
    await visit(path)
    screen.getByText(text)
  })

  it('unknown path → 404', async () => {
    await visit('/nope')
    screen.getByText('404')
  })

  it('public task works logged out', async () => {
    await visit('/t/t-2', null)
    screen.getByText('task t-2')
  })

  it('docs work logged out', async () => {
    await visit('/docs', null)
    screen.getByText('docs')
  })

  it('login page works logged out', async () => {
    await visit('/login', null)
    screen.getByText('login')
  })

  it('home is the landing page when logged out', async () => {
    await visit('/', null)
    screen.getByText('landing')
  })

  it('private pages redirect to /login when logged out', async () => {
    const { replace, container } = await visit('/templates', null)
    expect(replace).toHaveBeenCalledWith('/login')
    expect(container.innerHTML).toBe('')
  })

  it('mounts into #root when present', async () => {
    vi.resetModules()
    const root = document.createElement('div')
    root.id = 'root'
    document.body.append(root)
    const reload = vi.fn()
    vi.stubGlobal('location', { pathname: '/login', replace() {}, reload })
    vi.stubGlobal('fetch', vi.fn(async () => res({ user })))
    await act(async () => { await import('./main.tsx') })
    await act(async () => {})
    expect(root.textContent).toBe('login')
    // back/forward from the bfcache reloads, so lists aren't stale
    dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }))
    expect(reload).not.toHaveBeenCalled()
    dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    expect(reload).toHaveBeenCalledOnce()
    const sel = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'picked text' } as Selection)
    document.dispatchEvent(new Event('copy', { bubbles: true }))
    expect(document.querySelector('.toast span')!.textContent).toBe('picked text')
    const input = Object.assign(document.createElement('input'), { value: 'abcdef' })
    document.body.append(input)
    input.focus()
    input.setSelectionRange(1, 4)
    input.dispatchEvent(new Event('copy', { bubbles: true }))
    expect(document.querySelector('.toast span')!.textContent).toBe('bcd')
    sel.mockReturnValue({ toString: () => '' } as Selection)
    input.remove()
    document.querySelector('.toast')!.remove()
    document.dispatchEvent(new Event('copy', { bubbles: true }))
    expect(document.querySelector('.toast')).toBeNull()
  })
})
