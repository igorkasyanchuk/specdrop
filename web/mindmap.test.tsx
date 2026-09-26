import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useMemo, useState } from 'react'
import { MindmapItem, Picks, mindmapDiagram } from './mindmap.tsx'
import type { MindNode } from './mindmap.tsx'

vi.mock('./editor.tsx', () => ({
  InputEditor: ({ initial, editable, onChange }: { initial: unknown[]; editable: boolean; onChange: (v: unknown[]) => void }) => (
    <div data-testid="notes" data-editable={String(editable)}>{JSON.stringify(initial)}
      <button onClick={() => onChange([{ type: 'paragraph', content: 'note' }])}>type a note</button></div>
  ),
}))
vi.mock('./diagram.tsx', () => ({
  DiagramView: ({ value, onNodeClick }: { value: { nodes: { id: string; label: string; accent?: boolean }[] }; onNodeClick: (id: string) => void }) => (
    <div>{value.nodes.map((n) => <button key={n.id} data-accent={String(!!n.accent)} onClick={() => onNodeClick(n.id)}>node {n.label}</button>)}</div>
  ),
  DiagramViewer: ({ title, onClose }: { title: string; onClose: () => void }) => <div role="dialog">{title}<button onClick={onClose}>Close</button></div>,
}))

const leaf = (id: string, label: string, extra: Partial<MindNode> = {}): MindNode => ({ id, label, children: [], ...extra })
const tree = (): MindNode => ({ id: 'r', label: 'Login', children: [
  { id: 'a', label: 'Passwordless', children: [leaf('a1', 'Magic link', { blocks: [{ type: 'paragraph' }] }), leaf('a2', 'Passkeys')] },
  leaf('b', 'Password'),
  leaf('c', 'SSO'),
] })

let fetch: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
  vi.stubGlobal('fetch', fetch)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const saved = () => fetch.mock.calls.map(([u, i]) => [u, i.method, JSON.parse(i.body)])
const node = (label: string) => screen.getByRole('button', { name: `node ${label}` })

describe('mindmapDiagram', () => {
  it('root in the middle, branches split right and left, parents between their children', () => {
    const d = mindmapDiagram(tree(), (id) => id === 'b')
    const at = Object.fromEntries(d.nodes.map((n) => [n.id, n]))
    expect(d.kind).toBe('mindmap')
    expect([at.a1.x, at.a.x, at.r.x, at.c.x]).toEqual([440, 220, 0, -220])
    expect([at.a1.y, at.a2.y, at.a.y, at.b.y]).toEqual([0, 72, 36, 144])
    expect(at.c.y).toBe(72) // the shorter left side is centred on the right one
    expect(at.r).toMatchObject({ shape: 'terminal', y: 72 })
    expect(at.a).toMatchObject({ shape: 'process', label: 'Passwordless', tag: undefined })
    expect(at.a1.tag).toBe('≡') // has notes
    expect(at.b.accent).toBe(true)
    expect(d.edges).toContainEqual({ from: 'r', to: 'c' })
    expect(d.edges).toHaveLength(5)
    expect(mindmapDiagram(leaf('x', '')).nodes).toEqual([expect.objectContaining({ id: 'x', label: 'untitled', x: 0, y: 0 })])
  })
})

describe('MindmapItem', () => {
  const url = '/api/tasks/t1/runs/r1/items/7'
  // like TaskPage: picks are state, so a toggle re-renders the map
  let picks: Map<string, unknown>
  function Harness({ owner }: { owner: boolean }) {
    const [m, setM] = useState(() => new Map<string, unknown>())
    picks = m
    const ctx = useMemo(() => ({ has: (k: string) => m.has(k), toggle: (k: string, p: unknown) => setM((o) => { const n = new Map(o); if (!n.delete(k)) n.set(k, p); return n }) }), [m])
    return <Picks.Provider value={owner ? ctx : null}><MindmapItem id={7} data={{ title: 'Ideas', root: tree() }} url={url} taskId="t1" owner={owner} /></Picks.Provider>
  }
  const mount = (owner = true) => render(<Harness owner={owner} />)

  it('a node opens its panel: path, label, notes, branches; the outline and full screen open nodes too', async () => {
    mount()
    screen.getByText('mind map · Ideas')
    fireEvent.click(node('Passwordless'))
    const panel = screen.getByRole('dialog', { name: 'Mind map node: Passwordless' })
    expect(within(panel).getByLabelText('Node label')).toHaveProperty('value', 'Passwordless')
    within(panel).getByRole('button', { name: 'Login' }) // path
    expect(screen.getByTestId('notes').dataset.editable).toBe('true')
    fireEvent.click(within(panel).getByRole('button', { name: 'Magic link' })) // a branch
    screen.getByRole('dialog', { name: 'Mind map node: Magic link' })
    expect(screen.getByTestId('notes').textContent).toContain('paragraph')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Passwordless' })) // back up the path
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'SSO' })) // outline
    screen.getByRole('dialog', { name: 'Mind map node: SSO' })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByText('full screen'))
    screen.getByText('mind map · Ideas', { selector: '[role=dialog]' })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  })

  it('the owner renames, writes notes, adds and deletes branches; each change saves the whole map', async () => {
    mount()
    fireEvent.click(node('SSO'))
    fireEvent.change(screen.getByLabelText('Node label'), { target: { value: 'Single sign-on' } })
    fireEvent.click(screen.getByText('type a note'))
    await act(async () => { await vi.advanceTimersByTimeAsync(700) })
    const [[u, method, body]] = saved()
    expect([u, method, body.title]).toEqual([url, 'PUT', 'Ideas'])
    expect(body.root.children[2]).toEqual({ id: 'c', label: 'Single sign-on', blocks: [{ type: 'paragraph', content: 'note' }], children: [] })
    node('Single sign-on')

    // + branch opens the new node with its label selected; pick it
    fireEvent.click(screen.getByText('+ branch'))
    const label = screen.getByLabelText('Node label') as HTMLInputElement
    expect(label.value).toBe('new idea')
    expect(document.activeElement).toBe(label)
    fireEvent.click(screen.getByLabelText('pick for a task'))
    const id = [...picks.keys()][0]
    expect(picks.get(id)).toEqual({ item: 7, node: id.split(':')[1], label: 'new idea' })
    expect(node('new idea').dataset.accent).toBe('true')
    // selected once: reopened later, the label isn't grabbed again
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(node('new idea'))
    expect(document.activeElement).not.toBe(screen.getByLabelText('Node label'))

    // deleting a leaf needs no confirmation, drops its pick and closes the panel
    fireEvent.click(screen.getByText('delete'))
    expect(picks.size).toBe(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: 'node new idea' })).toBeNull()

    // a node with branches asks first; the root can't be deleted
    fireEvent.click(node('Magic link'))
    fireEvent.click(screen.getByLabelText('pick for a task')) // a pick in the branch about to go
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(node('Passwordless'))
    fireEvent.click(screen.getByText('delete'))
    screen.getByText('Its notes and 2 branches below it go too.')
    await act(async () => { fireEvent.click(screen.getByText('delete', { selector: '.confirm-actions button' })) })
    expect(screen.queryByRole('button', { name: 'node Magic link' })).toBeNull()
    expect(picks.size).toBe(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(node('Login'))
    expect(screen.queryByText('delete')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(700) })
    expect(saved().at(-1)![2].root.children.map((c: MindNode) => c.label)).toEqual(['Password', 'Single sign-on'])
  })

  it('a click on the backdrop closes the panel; clicks inside it (padding too) and drags that end outside don\'t', () => {
    mount()
    fireEvent.click(node('SSO'))
    const panel = screen.getByRole('dialog', { name: 'Mind map node: SSO' })
    // jsdom boxes are 0×0 at 0,0: (0, 0) is inside, (5, 5) outside
    fireEvent.mouseDown(panel, { clientX: 0, clientY: 0 })
    fireEvent.click(panel, { clientX: 0, clientY: 0 })
    fireEvent.mouseDown(within(panel).getByLabelText('Node label'), { clientX: 5, clientY: 5 })
    fireEvent.click(panel, { clientX: 5, clientY: 5 })
    screen.getByRole('dialog', { name: 'Mind map node: SSO' })
    fireEvent.mouseDown(panel, { clientX: 5, clientY: 5 })
    fireEvent.click(panel, { clientX: 5, clientY: 5 })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a leaf with notes asks too', () => {
    mount()
    fireEvent.click(node('Magic link'))
    fireEvent.click(screen.getByText('delete'))
    screen.getByText('Its notes go too.')
  })

  it('drill down: the map shows one branch, breadcrumbs lead back up; viewers can too', () => {
    mount(false)
    fireEvent.click(node('Passwordless'))
    fireEvent.click(screen.getByText('drill down: map this branch'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: 'node SSO' })).toBeNull()
    node('Magic link')
    expect(screen.getByRole('navigation', { name: 'Mind map path' }).textContent).toBe('LoginPasswordless')
    fireEvent.click(node('Passwordless')) // already the map's root
    expect(screen.queryByText('drill down: map this branch')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByText('full screen'))
    within(screen.getByRole('dialog')).getByRole('navigation', { name: 'Mind map path' })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Mind map path' })).getByRole('button', { name: 'Login' }))
    expect(screen.queryByRole('navigation', { name: 'Mind map path' })).toBeNull()
    fireEvent.click(node('SSO'))
    expect(screen.queryByText('drill down: map this branch')).toBeNull() // a leaf has nothing below
  })

  it('deleting the branch you drilled into shows the whole map again', async () => {
    mount()
    fireEvent.click(node('Passwordless'))
    fireEvent.click(screen.getByText('drill down: map this branch'))
    fireEvent.click(node('Passwordless'))
    fireEvent.click(screen.getByText('delete'))
    await act(async () => { fireEvent.click(screen.getByText('delete', { selector: '.confirm-actions button' })) })
    node('SSO')
    expect(screen.queryByRole('navigation', { name: 'Mind map path' })).toBeNull()
  })

  it('viewers read: no label field, picks or edits; a node without notes says so', () => {
    mount(false)
    fireEvent.click(node('SSO'))
    screen.getByRole('heading', { name: 'SSO' })
    expect(screen.queryByLabelText('Node label')).toBeNull()
    expect(screen.queryByText('+ branch')).toBeNull()
    screen.getByText('no notes')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(node('Magic link'))
    expect(screen.getByTestId('notes').dataset.editable).toBe('false')
  })
})
