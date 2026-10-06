import { beforeAll, describe, expect, test, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { Node, Edge } from '@xyflow/react'
import { toPng } from 'html-to-image'
import { DiagramEditor, DiagramView, DiagramViewer, WIRES, layout, snap, straightened, toFlow } from './diagram.tsx'
import type { Diagram } from './diagram.tsx'

vi.mock('html-to-image', () => ({ toPng: vi.fn(async () => 'data:image/png;base64,AA==') }))

// React Flow measures nodes through ResizeObserver + offsetWidth; jsdom reports nothing.
beforeAll(() => {
  globalThis.ResizeObserver = class {
    cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) { this.cb = cb }
    observe(target: HTMLElement) {
      this.cb([{ target, contentRect: { width: target.offsetWidth, height: target.offsetHeight } } as any], this as any)
    }
    unobserve() {}
    disconnect() {}
  } as any
  const size = (dim: 'width' | 'height', fallback: number) => function (this: HTMLElement) {
    return parseFloat(this.style[dim]) || (this.classList.contains('react-flow') ? fallback : 10)
  }
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: size('width', 1000) })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: size('height', 800) })
})

const sample: Diagram = {
  kind: 'flowchart',
  nodes: [
    { id: 'a', shape: 'terminal', label: 'Start' },
    { id: 'b', shape: 'decision', label: 'Ok?', tag: 'Q', sub: 'maybe', accent: true },
    { id: 'c', shape: 'process', label: 'Do', x: 600, y: 0, w: 100, h: 40 },
  ],
  edges: [{ from: 'a', to: 'b', label: 'go' }, { id: 'x', from: 'b', to: 'c', dashed: true, accent: true }],
}

type N = Node<any, 'shape'>
const n = (id: string, x: number, y: number, extra: Partial<N> = {}): N =>
  ({ id, type: 'shape', position: { x, y }, width: 100, height: 40, data: { shape: 'process', label: id }, ...extra })

describe('layout', () => {
  test('layers unplaced nodes left to right, keeps placed ones', () => {
    const d = layout({
      kind: 'flowchart',
      nodes: [
        { id: 'a', shape: 'process', label: '' }, { id: 'b', shape: 'process', label: '' },
        { id: 'c', shape: 'process', label: '' }, { id: 'p', shape: 'process', label: '', x: 5, y: 6 },
        { id: 'z', shape: 'zone', label: '' },
      ],
      edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'c' }],
    })
    expect(d.nodes.map((n) => [n.id, n.x, n.y])).toEqual([['a', 0, 0], ['b', 240, 0], ['c', 240, 120], ['p', 5, 6], ['z', 0, 120]])
  })

  test('cycles start from the first node; missing arrays tolerated', () => {
    const d = layout({ kind: 'state', nodes: [{ id: 'a', shape: 'state', label: '' }, { id: 'b', shape: 'state', label: '' }],
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] })
    expect(d.nodes.map((n) => n.x)).toEqual([0, 240])
    expect(layout({ kind: 'er' } as Diagram)).toEqual({ kind: 'er', nodes: [], edges: [] })
  })

  test('big nodes (screens) push the next column and row further out', () => {
    const d = layout({ kind: 'screenflow', nodes: [
      { id: 's1', shape: 'screen', label: '' }, { id: 's2', shape: 'screen', label: '' }, { id: 'p', shape: 'phone', label: '' },
      { id: 'a', shape: 'action', label: '' },
    ], edges: [{ from: 's1', to: 'a' }, { from: 's2', to: 'p' }] })
    // screens are 220 × 150, phones 130 × 220
    expect(d.nodes.map((n) => [n.id, n.x, n.y])).toEqual([['s1', 0, 0], ['s2', 0, 190], ['p', 300, 0], ['a', 300, 260]])
  })
})

describe('toFlow', () => {
  test('picks handle sides from relative position, drops dangling edges', () => {
    const { nodes, edges } = toFlow({
      kind: 'flowchart',
      nodes: [
        { id: 'a', shape: 'process', label: 'A', x: 0, y: 0 }, { id: 'r', shape: 'process', label: 'R', x: 400, y: 0 },
        { id: 'l', shape: 'process', label: 'L', x: -400, y: 0 }, { id: 'd', shape: 'process', label: 'D', x: 0, y: 400 },
        { id: 'u', shape: 'mystery', label: undefined as any, x: 0, y: -400, w: 10, h: 20 },
      ],
      edges: [
        { from: 'a', to: 'r' }, { from: 'a', to: 'l' }, { from: 'a', to: 'd' }, { from: 'a', to: 'u' },
        { from: 'a', to: 'r', fromSide: 'b', toSide: 'b' }, { from: 'a', to: 'ghost' },
      ],
    })
    expect(edges.map((e) => `${e.sourceHandle}${e.targetHandle}`)).toEqual(['rl', 'lr', 'bt', 'tb', 'bb'])
    expect(nodes[4]).toMatchObject({ width: 10, height: 20, data: { label: '' } })
  })
})

describe('straightened', () => {
  const sel = { selected: true }
  test('2+ selected nodes line up on the axis they spread along', () => {
    const row = straightened([n('a', 0, 0, sel), n('b', 300, 50, sel), n('z', 0, 0, { ...sel, data: { shape: 'zone' } })], [])
    expect(row.map((x) => x.position)).toEqual([{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 0, y: 0 }])
    const col = straightened([n('a', 0, 300, sel), n('b', 30, 0, sel)], [])
    expect(col.map((x) => x.position)).toEqual([{ x: 30, y: 300 }, { x: 30, y: 0 }])
  })

  test('1 selected node aligns to its first neighbour', () => {
    const e = [{ id: 'e', source: 'b', target: 'a' }] as Edge[]
    expect(straightened([n('a', 0, 0, sel), n('b', 300, 50)], e)[0].position).toEqual({ x: 0, y: 50 })
    expect(straightened([n('a', 0, 0), n('b', 30, 300, sel)], e)[1].position).toEqual({ x: 0, y: 300 })
    const lonely = [n('a', 0, 0, sel)]
    expect(straightened(lonely, [])).toEqual(lonely)
  })

  test('otherwise selected arrows pull their target in line; measured sizes used', () => {
    const nodes = [n('a', 0, 0), n('b', 300, 50, { width: undefined, height: undefined, measured: { width: 100, height: 40 } }), n('c', 0, 0, { width: undefined })]
    const edges = [{ id: '1', source: 'a', target: 'b', selected: true }, { id: '2', source: 'a', target: 'gone', selected: true }, { id: '3', source: 'a', target: 'c' }] as Edge[]
    expect(straightened(nodes, edges).map((x) => x.position)).toEqual([{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 0, y: 0 }])
  })
})

describe('DiagramView', () => {
  test('read-only: no editing, no resize handles', () => {
    const { container } = render(<DiagramView value={sample} />)
    expect(container.querySelectorAll('.react-flow__node')).toHaveLength(3)
    fireEvent.doubleClick(screen.getByText('Start'))
    fireEvent.doubleClick(screen.getByText('go'))
    expect(container.querySelector('input')).toBeNull()
    expect(container.querySelector('.react-flow__resize-control')).toBeNull()
    expect((container.firstChild as HTMLElement).style.height).toBe('170px')
  })

  test('tall diagrams cap the height', () => {
    const { container } = render(<DiagramView value={{ kind: 'x', nodes: [{ id: 'a', shape: 'lane', label: 'L', x: 0, y: 0, h: 900 }], edges: [] }} />)
    expect((container.firstChild as HTMLElement).style.height).toBe('520px')
  })
})

describe('DiagramViewer', () => {
  test('read mode: full screen, no editing; Close and Esc close it', () => {
    const onClose = vi.fn()
    render(<DiagramViewer value={sample} onClose={onClose} />)
    const dialog = screen.getByRole('dialog', { name: 'Diagram' }) as HTMLDialogElement
    expect(dialog.open).toBe(true)
    screen.getByText('Flowchart')
    expect(dialog.querySelectorAll('.react-flow__node')).toHaveLength(3)
    fireEvent.doubleClick(screen.getByText('Start'))
    expect(dialog.querySelector('input')).toBeNull()
    expect(dialog.querySelector('.react-flow__controls')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  test('unknown kind: a plain title', () => {
    render(<DiagramViewer value={{ kind: 'x', nodes: [], edges: [] }} onClose={() => {}} />)
    screen.getByText('Diagram', { selector: '.eyebrow' })
  })
})

function setup(value: Diagram = sample) {
  const onSave = vi.fn(async (_d: Diagram, _png: Blob | null) => {})
  const onCancel = vi.fn()
  const r = render(<DiagramEditor value={value} onSave={onSave} onCancel={onCancel} />)
  const node = (id: string) => r.container.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!
  const edge = (id: string) => r.container.querySelector<HTMLElement>(`.react-flow__edge[data-id="${id}"]`)!
  // a key that stays down (no keyup) would keep React Flow's Meta / Shift from counting as multi-select
  const select = (id: string) => { fireEvent.keyDown(node(id), { key: 'Enter' }); fireEvent.keyUp(node(id), { key: 'Enter' }) }
  const saved = async () => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    return onSave.mock.calls.at(-1)!
  }
  const ids = () => [...r.container.querySelectorAll('.react-flow__node')].map((e) => e.getAttribute('data-id'))
  return { ...r, onSave, onCancel, node, edge, select, saved, ids }
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const tab = (opts = {}) => fireEvent.keyDown(document.body, { key: 'Tab', ...opts })

describe('DiagramEditor', () => {
  const png = () => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('png'))

  test('saves the diagram and a PNG of it', async () => {
    png()
    const { saved, container } = setup()
    const [d, blob] = await saved()
    expect(d.kind).toBe('flowchart')
    expect(d.nodes.map((n) => [n.id, n.x, n.y, n.w, n.h])).toEqual([['a', 0, 0, 140, 44], ['b', 240, 0, 150, 90], ['c', 600, 0, 100, 40]])
    expect(d.nodes[1]).toMatchObject({ tag: 'Q', sub: 'maybe', accent: true })
    expect(d.edges).toEqual([
      { id: 'e0', from: 'a', to: 'b', fromSide: 'r', toSide: 'l', label: 'go', dashed: undefined, accent: undefined },
      { id: 'x', from: 'b', to: 'c', fromSide: 'r', toSide: 'l', label: undefined, dashed: true, accent: true },
    ])
    expect(await blob!.text()).toBe('png')
    const opts = vi.mocked(toPng).mock.calls.at(-1)![1]!
    const handle = container.querySelector('.react-flow__handle')!
    expect(opts.filter!(handle as HTMLElement)).toBe(false)
    expect(opts.filter!(container.querySelector<HTMLElement>('.sd-label')!)).toBe(true)
    expect(opts.filter!(document.createTextNode('x') as any)).toBe(true)
    expect(container.querySelector('.sd-modal')!.classList.contains('exporting')).toBe(false)
  })

  test('export failure or empty diagram saves without a PNG; unknown kind falls back to flowchart', async () => {
    vi.mocked(toPng).mockRejectedValueOnce(new Error('canvas'))
    const a = setup()
    expect((await a.saved())[1]).toBeNull()
    a.unmount()
    const b = setup({ kind: 'nope', nodes: [], edges: [] })
    expect(screen.getByText('Flowchart')).toBeTruthy()
    expect(await b.saved()).toEqual([{ kind: 'flowchart', nodes: [], edges: [] }, null])
    click('Cancel')
    expect(b.onCancel).toHaveBeenCalled()
  })

  test('toolbar and double-click add default shapes', async () => {
    const { container, ids, saved } = setup({ kind: 'architecture', nodes: [], edges: [] })
    click('+ database')
    click('+ zone')
    expect(ids()).toHaveLength(2)
    fireEvent.doubleClick(container.querySelector('.react-flow__pane')!, { clientX: 100, clientY: 100 })
    expect(ids()).toHaveLength(3)
    fireEvent.doubleClick(container.querySelector('.sd-zone')!) // inside a zone: adds a node
    expect(ids()).toHaveLength(4)
    fireEvent.doubleClick(container.querySelector('.react-flow__controls')!) // not canvas
    expect(ids()).toHaveLength(4)
    const [d] = await saved()
    expect(d.nodes.map((n) => n.shape)).toEqual(['database', 'zone', 'service', 'service'])
    expect(d.nodes[0]).toMatchObject({ label: 'Database', tag: 'DB', w: 130, h: 84 })
  })

  test('double-click edits a label; Enter commits, Escape cancels, blur inside keeps editing', async () => {
    const { container, saved } = setup()
    fireEvent.doubleClick(screen.getByText('Start'))
    const form = () => container.querySelector('form.sd-edit') as HTMLFormElement
    const [label, sub, tag] = [...form().querySelectorAll('input, textarea')] as HTMLInputElement[]
    expect(sub.placeholder).toBe('Subtitle (optional)')
    fireEvent.change(label, { target: { value: 'Begin' } })
    fireEvent.change(sub, { target: { value: 'here' } })
    fireEvent.change(tag, { target: { value: 'T' } })
    fireEvent.blur(label, { relatedTarget: sub })
    fireEvent.keyDown(sub, { key: 'Enter' }) // newline in textarea
    fireEvent.keyDown(label, { key: 'Tab', shiftKey: true })
    expect(form()).toBeTruthy()
    fireEvent.keyDown(label, { key: 'Enter' })
    expect(form()).toBeNull()
    expect((await saved())[0].nodes[0]).toMatchObject({ label: 'Begin', sub: 'here', tag: 'T' })

    fireEvent.doubleClick(screen.getByText('Begin'))
    fireEvent.change(form().querySelector('input')!, { target: { value: 'Nope' } })
    fireEvent.keyDown(form().querySelector('input')!, { key: 'Escape' })
    expect(screen.getByText('Begin')).toBeTruthy()

    fireEvent.doubleClick(screen.getByText('Ok?'))
    fireEvent.change(form().querySelector('textarea')!, { target: { value: '' } })
    fireEvent.change(form().querySelectorAll('input')[1], { target: { value: '' } })
    fireEvent.keyDown(form().querySelector('textarea')!, { key: 'Enter', ctrlKey: true })
    expect((await saved())[0].nodes[1]).toMatchObject({ sub: undefined, tag: undefined })

    fireEvent.doubleClick(screen.getByText('Do'))
    fireEvent.change(form().querySelector('input')!, { target: { value: 'Done' } })
    fireEvent.blur(form().querySelector('input')!)
    expect(screen.getByText('Done')).toBeTruthy()

    fireEvent.doubleClick(screen.getByText('Done'))
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(form()).toBeNull()
  })

  test('entity fields, containers and text-less shapes', () => {
    const { container } = setup({
      kind: 'er', edges: [],
      nodes: [{ id: 'e', shape: 'entity', label: 'users', x: 0, y: 0 }, { id: 'z', shape: 'zone', label: 'Zone', x: 0, y: 300 },
        { id: 'i', shape: 'initial', label: '', x: 500, y: 0 }],
    })
    fireEvent.doubleClick(container.querySelector('.sd-initial')!)
    expect(container.querySelector('form')).toBeNull()
    fireEvent.doubleClick(screen.getByText('Zone'))
    expect(container.querySelector('form')).toBeTruthy()
    fireEvent.keyDown(container.querySelector('form input')!, { key: 'Escape' })
    fireEvent.doubleClick(screen.getByText('users'))
    expect(container.querySelector('textarea')!.placeholder).toBe('Fields, one per line')
  })

  test('Tab spawns a connected node and keeps typing; dots spawn on their side', async () => {
    const { container, select, ids, node, saved } = setup()
    tab() // nothing selected
    expect(ids()).toHaveLength(3)
    select('a')
    tab()
    expect(ids()).toHaveLength(4)
    const input = () => container.querySelector('form.sd-edit input') as HTMLInputElement
    fireEvent.change(input(), { target: { value: 'Next' } })
    fireEvent.keyDown(input(), { key: 'Tab' })
    expect(ids()).toHaveLength(5)
    expect(screen.getByText('Next')).toBeTruthy()
    fireEvent.keyDown(input(), { key: 'Escape' })
    fireEvent.doubleClick(screen.getByText('go'))
    const edgeInput = container.querySelector('.sd-edge-label input')!
    fireEvent.keyDown(edgeInput, { key: 'Tab' }) // typing elsewhere: not a canvas shortcut
    fireEvent.blur(edgeInput)
    expect(ids()).toHaveLength(5)

    fireEvent.click(node('c').querySelector('[data-handleid="b"]')!)
    fireEvent.click(node('c').querySelector('[data-handleid="t"]')!)
    fireEvent.click(node('c').querySelector('[data-handleid="l"]')!)
    fireEvent.click(node('c').querySelector('[data-handleid="l"]')!) // same spot taken: slides down
    const [d] = await saved()
    expect(d.nodes).toHaveLength(9)
    const spawned = d.edges.filter((e) => e.from === 'c')
    expect(spawned.map((e) => `${e.fromSide}${e.toSide}`)).toEqual(['bt', 'tb', 'lr', 'lr'])
    const [l1, l2] = spawned.slice(2).map((e) => d.nodes.find((n) => n.id === e.to)!)
    expect(l1.x).toBe(l2.x)
    expect(l2.y).toBeGreaterThan(l1.y!)
    expect(d.edges.find((e) => e.from === 'a' && e.to !== 'b')!.fromSide).toBe('r') // follows a's existing flow
  })

  test('spawn stays put when the new node is on screen, and never from containers', () => {
    const { container, select, ids, node } = setup({ kind: 'swimlane', edges: [],
      nodes: [{ id: 'l', shape: 'lane', label: 'Lane', x: 0, y: 0 }, { id: 'p', shape: 'process', label: 'P', x: 0, y: 0 }] })
    const rf = container.querySelector('.react-flow')!
    vi.spyOn(rf, 'getBoundingClientRect').mockReturnValue({ left: -5000, top: -5000, right: 5000, bottom: 5000, x: -5000, y: -5000, width: 10000, height: 10000 } as DOMRect)
    expect(node('l').querySelector('.react-flow__handle')!.getAttribute('onclick')).toBeNull()
    fireEvent.click(node('l').querySelector('.react-flow__handle')!)
    select('l')
    tab()
    expect(ids()).toHaveLength(2)
    select('p')
    tab()
    expect(ids()).toHaveLength(3)
  })

  test('edge labels: double-click to edit, Enter saves, Escape reverts, blank clears', async () => {
    const { container, edge, saved } = setup()
    const input = () => container.querySelector('.sd-edge-label input') as HTMLInputElement
    fireEvent.doubleClick(screen.getByText('go'))
    fireEvent.change(input(), { target: { value: 'went' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(screen.getByText('went')).toBeTruthy()
    fireEvent.doubleClick(screen.getByText('went'))
    fireEvent.change(input(), { target: { value: 'xx' } })
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(screen.getByText('went')).toBeTruthy()
    fireEvent.doubleClick(edge('x'))
    expect(input().value).toBe('')
    fireEvent.change(input(), { target: { value: 'yes' } })
    fireEvent.keyDown(input(), { key: 'a' })
    fireEvent.blur(input())
    fireEvent.doubleClick(screen.getByText('went'))
    fireEvent.change(input(), { target: { value: '  ' } })
    fireEvent.blur(input())
    expect((await saved())[0].edges.map((e) => e.label)).toEqual([undefined, 'yes'])
  })

  test('Label, Accent, Dashed and Straighten act on the selection', async () => {
    const { container, edge, select, saved } = setup()
    click('Label') // no edge selected
    expect(container.querySelector('.sd-edge-label input')).toBeNull()
    fireEvent.click(edge('e0'))
    click('Label')
    expect(container.querySelector('.sd-edge-label input')).toBeTruthy()
    fireEvent.blur(container.querySelector('.sd-edge-label input')!)
    fireEvent.click(edge('e0'))
    click('Accent')
    click('Dashed')
    click('Straighten')
    select('a')
    click('Accent')
    let [d] = await saved()
    expect(d.edges[0]).toMatchObject({ accent: true, dashed: true, label: 'go' })
    expect(d.nodes[0].accent).toBe(true)
    expect(d.nodes[1].y).toBe(-23) // b's centre lined up with a's

    fireEvent.keyDown(document.body, { key: 'Meta' })
    select('c')
    fireEvent.keyUp(document.body, { key: 'Meta' })
    click('Straighten')
    ;[d] = await saved()
    expect(d.nodes[2].y).toBe(2) // c lined up with a (the leftmost of the selection)
  })

  test('dragging from one dot to another connects them', async () => {
    const { node, saved } = setup({ kind: 'flowchart', edges: [],
      nodes: [{ id: 'a', shape: 'process', label: 'A', x: 0, y: 0 }, { id: 'b', shape: 'process', label: 'B', x: 400, y: 0 }] })
    const from = node('a').querySelector('[data-handleid="r"]')!, to = node('b').querySelector('[data-handleid="l"]')!
    const at = vi.fn(() => from as Element)
    document.elementFromPoint = at
    fireEvent.mouseDown(from, { button: 0, clientX: 1, clientY: 1 })
    at.mockReturnValue(to)
    fireEvent.mouseMove(document, { clientX: 200, clientY: 1 })
    fireEvent.mouseUp(document, { clientX: 200, clientY: 1 })
    const [d] = await saved()
    expect(d.edges).toMatchObject([{ from: 'a', to: 'b', fromSide: 'r', toSide: 'l' }])
  })
})

describe('wireframes', () => {
  const W = (nodes: Diagram['nodes']): Diagram => ({ kind: 'wireframe', nodes, edges: [] })
  const at = (id: string, shape: string, label: string, sub?: string, accent?: boolean) => ({ id, shape, label, sub, accent, x: 0, y: 0 })

  test('components draw from their text: * marks the current item, | splits table cells, accent turns things on', () => {
    const { container } = render(<DiagramView value={W([
      at('n', 'navbar', 'Shop', '*Cart\nOrders\n[Sign out]'), at('t', 'table', '', 'Item | Qty\nMug | 1'),
      at('b', 'button', 'Pay', undefined, true), at('c', 'checkbox', 'Remember me', undefined, true), at('r', 'radio', '', '*Monthly\nYearly'),
      at('p', 'pagination', '‹ 1 *2 3 ›'), at('g', 'progressbar', '60%'), at('h', 'chart', 'Sales', '1 3 x 2'), at('a', 'avatar', 'ann lee'),
      at('x', 'text', ''), at('crumbs', 'breadcrumbs', 'Home / Docs'),
    ])} />)
    const q = (sel: string) => container.querySelector<HTMLElement>(sel)!
    expect(q('.sd-navbar').classList.contains('wire')).toBe(true)
    expect([...container.querySelectorAll('.sd-navbar .w-link')].map((l) => [l.textContent, l.classList.contains('on')])).toEqual([['Cart', true], ['Orders', false]])
    expect(q('.sd-navbar .w-btn').textContent).toBe('Sign out')
    expect([...container.querySelectorAll('.sd-table th')].map((c) => c.textContent)).toEqual(['Item', 'Qty'])
    expect([...container.querySelectorAll('.sd-table td')].map((c) => c.textContent)).toEqual(['Mug', '1'])
    expect(q('.sd-button').classList.contains('accent')).toBe(true)
    expect(q('.sd-checkbox .w-box').classList.contains('on')).toBe(true)
    expect([...container.querySelectorAll('.sd-radio .w-dot')].map((d) => d.classList.contains('on'))).toEqual([true, false])
    expect(q('.sd-pagination .w-page.on').textContent).toBe('2')
    expect(q('.sd-progressbar .w-track i').style.width).toBe('60%')
    expect([...container.querySelectorAll('.sd-chart .w-chart i')].map((i) => (i as HTMLElement).style.height)).toEqual(['33.33333333333333%', '100%', '66.66666666666666%'])
    expect(q('.sd-avatar .w-face').textContent).toBe('AL')
    expect(container.querySelectorAll('.sd-text .w-bars i')).toHaveLength(3) // no text yet: placeholder lines
    expect(q('.sd-breadcrumbs .w-here').textContent).toBe('Docs')
  })

  test('an unknown shape (output from anyone with the link) draws as a plain box, never with a page class like .sd-modal', () => {
    const { container } = render(<DiagramView value={W([at('m', 'modal', 'Overlay'), at('p', 'constructor', 'Proto')])} />)
    expect(container.querySelector('.sd-modal')).toBeNull()
    expect(container.querySelectorAll('.sd-node.sd-process')).toHaveLength(2)
    expect(container.querySelector('.wire')).toBeNull()
  })

  test('the catalog: grouped components, searchable; click adds one, a drop adds it where it lands; frames go behind', async () => {
    const { container, ids, saved } = setup(W([]))
    const catalog = screen.getByRole('complementary', { name: 'Components' })
    expect([...catalog.querySelectorAll('.eyebrow')].map((e) => e.textContent)).toEqual(['frames', 'navigation', 'inputs', 'content', 'feedback', 'desktop', 'mobile', 'system', 'notes'])
    expect(screen.queryByRole('button', { name: '+ button' })).toBeNull() // no toolbar buttons: the catalog has them
    expect(catalog.querySelector('.wire-thumb .sd-button')).not.toBeNull() // a live preview
    fireEvent.change(screen.getByLabelText('Find a component'), { target: { value: 'drop' } })
    expect([...catalog.querySelectorAll('.wire-name')].map((e) => e.textContent)).toEqual(['Dropdown'])
    fireEvent.change(screen.getByLabelText('Find a component'), { target: { value: 'zzz' } })
    screen.getByText('no such component')
    fireEvent.change(screen.getByLabelText('Find a component'), { target: { value: '' } })
    click('Add Browser window')
    expect(ids()).toHaveLength(1)
    const data = new Map<string, string>()
    const dataTransfer = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? '', get types() { return [...data.keys()] }, effectAllowed: '', dropEffect: '' }
    fireEvent.dragStart(screen.getByRole('button', { name: 'Add Button' }), { dataTransfer })
    const pane = container.querySelector('.sd-modal .react-flow')!
    expect(fireEvent.dragOver(pane, { dataTransfer })).toBe(false) // accepted
    fireEvent.drop(pane, { dataTransfer, clientX: 300, clientY: 200 })
    expect(ids()).toHaveLength(2)
    // other drags (files, text) are not components
    const other = { getData: () => 'hello', types: ['text/plain'] }
    expect(fireEvent.dragOver(pane, { dataTransfer: other })).toBe(true)
    fireEvent.drop(pane, { dataTransfer: other })
    expect(ids()).toHaveLength(2)
    expect([...container.querySelectorAll<HTMLElement>('.react-flow__node')].map((n) => n.style.zIndex)).toEqual(['-1', '0'])
    const [d] = await saved()
    expect(d.nodes.map((n) => [n.shape, n.label, n.w, n.h])).toEqual([['window', 'myapp.com', 640, 420], ['button', 'Button', 120, 36]])
  })

  test('editing a component: its own placeholders, lines only where it has them, no tag', () => {
    const { node } = setup(W([at('b', 'button', 'Pay'), at('l', 'list', '', 'a\nb')]))
    fireEvent.doubleClick(node('b').querySelector('.sd-node')!)
    expect(screen.getByPlaceholderText('Caption (Accent: primary)')).toBeTruthy()
    expect(node('b').querySelector('textarea')).toBeNull()
    expect(screen.queryByPlaceholderText('Tag (optional)')).toBeNull()
    fireEvent.keyDown(screen.getByPlaceholderText('Caption (Accent: primary)'), { key: 'Escape' })
    fireEvent.doubleClick(node('l').querySelector('.sd-node')!)
    expect(node('l').querySelector('textarea')!.getAttribute('placeholder')).toBe('Items, one per line: * the selected one')
  })

  test('102 components, each drawn in the catalog without a crash', () => {
    expect(Object.keys(WIRES)).toHaveLength(102)
    const { container } = render(<DiagramView value={W(Object.keys(WIRES).map((k, i) => ({ id: k, shape: k, label: `L${i}`, sub: 'a\n*b\n-\n|\nc | d' })))} />)
    expect(container.querySelectorAll('.sd-node.wire')).toHaveLength(102)
  })

  test('UX and system components draw from their text: suggestions, swatches, slides, time played, an API method', () => {
    const { container } = render(<DiagramView value={W([
      at('co', 'combobox', 'City', 'Lon\n*London\nLeeds'), at('nu', 'numberfield', 'Guests', '2'), at('ti', 'timepicker', 'At', '9:30'),
      at('cp', 'colorpicker', '', 'red\n*blue\nurl(x)'), at('ca', 'carousel', '2 / 4'), at('av', 'avatars', '+3', 'Ann Lee\nBo Chen'),
      at('au', 'audio', 'Ep', '1:00 / 4:00'), at('ri', 'ring', '72%'), at('cm', 'coachmark', 'Tip', 'Drag it\n1/3\n[Skip]\n[Next]'),
      at('db', 'db', 'users', 'email\nname'), at('api', 'api', 'post /api/signup', '201'), at('ap', 'api', 'webhook'),
      at('ev', 'event', 'user.signed_up'), at('ac', 'actor', 'Customer'),
    ])} />)
    const q = (sel: string) => container.querySelector<HTMLElement>(sel)!
    const all = (sel: string) => [...container.querySelectorAll<HTMLElement>(sel)]
    expect(q('.sd-combobox .w-field').textContent).toBe('Lon')
    expect(all('.sd-combobox .w-item').map((e) => [e.textContent, e.classList.contains('on')])).toEqual([['London', true], ['Leeds', false]])
    expect(q('.sd-numberfield .w-field').textContent).toBe('−2+')
    expect(q('.sd-timepicker .w-ico')).not.toBeNull()
    expect(all('.sd-colorpicker .w-swatch').map((e) => [e.style.background, e.classList.contains('on')]))
      .toEqual([['rgb(229, 72, 77)', false], ['rgb(0, 144, 255)', true], ['var(--surface)', false]]) // only palette names
    expect(all('.sd-carousel .w-dots-row i').map((e) => e.className)).toEqual(['', 'on', '', ''])
    expect(all('.sd-avatars .w-face').map((e) => e.textContent)).toEqual(['AL', 'BC', '+3'])
    expect(q('.sd-audio .w-track i').style.width).toBe('25%')
    expect(q('.sd-ring .w-ring').style.background).toContain('72%')
    expect(all('.sd-coachmark .w-btn').map((e) => [e.textContent, e.className])).toEqual([['Skip', 'w-btn'], ['Next', 'w-btn on']])
    expect(q('.sd-coachmark .w-small').textContent).toBe('1/3')
    expect(q('.sd-db .sd-outline')).not.toBeNull() // a cylinder
    expect(all('.sd-db .w-small').map((e) => e.textContent)).toEqual(['email', 'name'])
    expect(q('.sd-api .w-method').textContent).toBe('POST')
    expect(all('.sd-api .w-method')).toHaveLength(1) // no method: just the label
    expect(q('.sd-event .w-ico')).not.toBeNull()
    expect(q('.sd-actor svg')).not.toBeNull()
  })

  test('the new components draw from their text too', () => {
    const { container } = render(<DiagramView value={W([
      at('st', 'stepper', '', 'Account\nPlan\n*Pay\nDone'), at('ca', 'calendar', 'May', '3 17'), at('ra', 'rating', '3.6'),
      at('bg', 'buttongroup', '', 'Day\n*Week'), at('tr', 'tree', '', 'src\n  *app.ts\nREADME'), at('me', 'menu', '', 'Cut | ⌘X\n-\n*Paste'),
      at('se', 'settings', '', 'Wi-Fi | Home\nBluetooth | on\nAbout'), at('ot', 'otp', '4 2'), at('pi', 'piechart', '', '1 3'),
      at('li', 'linechart', '', '0 5'), at('ac', 'actionsheet', '', '*Delete\nCancel'), at('sa', 'stat', 'Churn', '4%\n-1%'),
      at('he', 'hero', 'Hi', 'text\n[Go]\n[More]'), at('pr', 'pricing', 'Pro', '$9\nA\n[Buy]'), at('ch', 'chat', '', 'hi\n*yo'),
      at('pa', 'password', 'Password', '••'), at('sl', 'slider', 'Vol', '30%'), at('cl', 'checklist', '', '*a\nb'),
    ])} />)
    const q = (sel: string) => container.querySelector<HTMLElement>(sel)!
    const all = (sel: string) => [...container.querySelectorAll<HTMLElement>(sel)]
    expect(all('.sd-stepper .w-step').map((e) => e.className)).toEqual(['w-step done', 'w-step done', 'w-step on', 'w-step'])
    expect(all('.sd-stepper b').map((e) => e.textContent)).toEqual(['✓', '✓', '3', '4'])
    expect(all('.sd-calendar .w-day.on').map((e) => e.textContent)).toEqual(['3', '17'])
    expect(q('.sd-rating .w-stars').textContent).toBe('★★★★★') // 4 on, 1 off
    expect(q('.sd-rating .w-stars i').textContent).toBe('★')
    expect(q('.sd-buttongroup .w-seg.on').textContent).toBe('Week')
    expect(all('.sd-tree .w-item').map((e) => [e.textContent, e.style.paddingLeft, e.classList.contains('on')])).toEqual([['▾src', '6px', false], ['app.ts', '18px', true], ['README', '6px', false]])
    expect(container.querySelectorAll('.sd-menu hr')).toHaveLength(1)
    expect(q('.sd-menu .w-item').textContent).toBe('Cut⌘X')
    expect(q('.sd-settings .w-toggle').classList.contains('on')).toBe(true)
    expect(all('.sd-settings .w-small').map((e) => e.textContent)).toEqual(['Home ›', ' ›'])
    expect(all('.sd-otp .w-digit').map((e) => e.textContent + (e.classList.contains('on') ? '|' : ''))).toEqual(['4', '2', '|', '', '', ''])
    expect(q('.sd-piechart .w-pie').style.background).toContain('conic-gradient')
    expect(q('.sd-linechart polyline').getAttribute('points')).toBe('0,100 100,0')
    expect(all('.sd-actionsheet .w-opt').map((e) => e.className)).toEqual(['w-opt on', 'w-opt w-cancel'])
    expect(q('.sd-stat .w-down').textContent).toBe('-1%')
    expect(all('.sd-hero .w-btn').map((e) => e.className)).toEqual(['w-btn on', 'w-btn'])
    expect(all('.sd-pricing .w-feat').map((e) => e.textContent)).toEqual(['A'])
    expect(q('.sd-chat .w-msg.on').textContent).toBe('yo')
    expect(q('.sd-password .w-ico')).not.toBeNull()
    expect(q('.sd-slider .w-track b').style.left).toBe('30%')
    expect(all('.sd-checklist .w-box').map((e) => e.classList.contains('on'))).toEqual([true, false])
  })

  test('fill is a palette name; anything else (output from anyone with the link) draws unfilled', () => {
    const { container } = render(<DiagramView value={W([{ ...at('a', 'button', 'A'), fill: 'blue' }, { ...at('b', 'button', 'B'), fill: 'url(x)' }, { ...at('c', 'button', 'C'), fill: 'constructor' }])} />)
    const [a, b, c] = container.querySelectorAll<HTMLElement>('.sd-node')
    expect(a.classList.contains('filled')).toBe(true)
    expect(a.style.getPropertyValue('--node-fill')).toContain('#0090ff')
    for (const x of [b, c]) { expect(x.classList.contains('filled')).toBe(false); expect(x.getAttribute('style')).toBeNull() }
  })

  test('Front / Back move the selection above or under the rest; fill swatches paint it; both saved', async () => {
    const { node, select, saved } = setup(W([
      { ...at('w', 'window', 'site'), w: 300, h: 200 }, { ...at('b', 'button', 'Go'), x: 20, y: 20 }, { ...at('d', 'dialog', 'Sure?'), x: 10, y: 10, z: 3 },
    ]))
    expect(['w', 'b', 'd'].map((id) => node(id).style.zIndex)).toEqual(['-1', '0', '3'])
    click('Front') // nothing selected
    select('w')
    click('Front')
    click('Fill yellow')
    let [d] = await saved()
    expect(d.nodes.map((n) => [n.id, n.z, n.fill])).toEqual([['w', 4, 'yellow'], ['b', 0, undefined], ['d', 3, undefined]])
    click('Back')
    click('No fill')
    ;[d] = await saved()
    expect(d.nodes.map((n) => [n.id, n.z, n.fill])).toEqual([['w', -1, undefined], ['b', 0, undefined], ['d', 3, undefined]])
  })
})

test('dragging a node snaps it to the others and shows guides until it is dropped', async () => {
  const { node, container, saved } = setup({ kind: 'flowchart', edges: [], nodes: [
    { id: 'a', shape: 'process', label: 'A', x: 0, y: 100, w: 100, h: 40 }, { id: 'b', shape: 'process', label: 'B', x: 300, y: 100, w: 100, h: 40 },
  ] })
  const mouse = (type: string, target: EventTarget, clientX: number, clientY: number) =>
    act(() => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY })
      Object.defineProperty(e, 'view', { value: window }) // d3-drag listens on the event's window; jsdom won't take it in the constructor
      target.dispatchEvent(e)
    })
  mouse('mousedown', node('b'), 350, 120)
  // jsdom has no layout: the grid-snapped drag lands b a few px off a's row, and the guides pull it back
  mouse('mousemove', window, 340, 110)
  mouse('mousemove', window, 339, 109)
  expect(container.querySelectorAll('.sd-guides line').length).toBeGreaterThan(0)
  mouse('mouseup', window, 339, 109)
  expect(container.querySelectorAll('.sd-guides line')).toHaveLength(0)
  await act(() => new Promise((r) => setTimeout(r, 1))) // d3-drag swallows the click right after a drag
  const [d] = await saved()
  expect(d.nodes[1].y).toBe(100)
  expect(d.nodes[1].x).not.toBe(300) // it did move
})

test('⌘C / ⌘V copy the selection and the arrows inside it; ⌘X cuts, and pastes it back in place', async () => {
  const { node, ids, select, saved } = setup({ kind: 'flowchart', edges: [{ from: 'a', to: 'b', label: 'go' }, { from: 'b', to: 'c' }], nodes: [
    { id: 'a', shape: 'process', label: 'A', x: 0, y: 0, w: 100, h: 40 }, { id: 'b', shape: 'process', label: 'B', x: 200, y: 0, w: 100, h: 40, fill: 'blue' },
    { id: 'c', shape: 'process', label: 'C', x: 400, y: 0, w: 100, h: 40 },
  ] })
  const key = (k: string, target: Element = document.body) => act(() => { fireEvent.keyDown(target, { key: k, metaKey: true }); fireEvent.keyUp(target, { key: k }) })
  await key('v') // nothing copied yet
  expect(ids()).toHaveLength(3)
  select('a')
  act(() => { fireEvent.keyDown(document.body, { key: 'Meta' }) })
  select('b')
  act(() => { fireEvent.keyUp(document.body, { key: 'Meta' }) })
  await key('c')
  await key('v')
  await key('v')
  let [d] = await saved()
  expect(d.nodes.slice(3).map((n) => [n.label, n.x, n.y, n.w, n.fill])).toEqual([['A', 24, 24, 100, undefined], ['B', 224, 24, 100, 'blue'], ['A', 48, 48, 100, undefined], ['B', 248, 48, 100, 'blue']])
  expect(new Set(d.nodes.map((n) => n.id)).size).toBe(7)
  const [a1, b1] = d.nodes.slice(3).map((n) => n.id)
  expect(d.edges.slice(2)[0]).toMatchObject({ from: a1, to: b1, label: 'go' }) // b -> c is not inside the selection
  expect(d.edges).toHaveLength(4)
  select('c')
  await key('x')
  expect(ids()).not.toContain('c')
  await key('v')
  ;[d] = await saved()
  expect(d.nodes.at(-1)).toMatchObject({ label: 'C', x: 400, y: 0 })
  // typing in a node's text: the field's own copy and paste
  fireEvent.doubleClick(node('a').querySelector('.sd-node')!)
  await key('v', screen.getByDisplayValue('A'))
  expect(ids()).toHaveLength(7)
})

test('a selected node resizes from its edges and corners, beside its body so a clipping shape can\'t hide them', () => {
  const { node, select } = setup({ kind: 'wireframe', edges: [], nodes: [{ id: 't', shape: 'table', label: '', sub: 'a | b', x: 0, y: 0, w: 200, h: 80 }] })
  expect(node('t').querySelector('.react-flow__resize-control')).toBeNull()
  select('t')
  expect(node('t').querySelectorAll(':scope > .react-flow__resize-control.handle')).toHaveLength(4)
  expect(node('t').querySelectorAll(':scope > .react-flow__resize-control.line')).toHaveLength(4)
  expect(node('t').querySelector('.sd-node .react-flow__resize-control, .sd-node .react-flow__handle')).toBeNull()
})

describe('snap', () => {
  const box = (x: number, y: number, w = 100, h = 40) => ({ x, y, w, h })
  test('a dragged node snaps its left, center or right to another within 6px, and shows the lines it shares', () => {
    // left edge 4px off the other's left; middle 3px off its middle
    expect(snap(box(104, 203), [box(100, 0), box(0, 200)])).toEqual({
      x: 100, y: 200,
      guides: [
        { x1: 100, x2: 100, y1: 0, y2: 240 }, { x1: 150, x2: 150, y1: 0, y2: 240 }, { x1: 200, x2: 200, y1: 0, y2: 240 },
        { x1: 100, x2: 100, y1: 200, y2: 240 }, // its left on the other's right
        { y1: 200, y2: 200, x1: 0, x2: 200 }, { y1: 220, y2: 220, x1: 0, x2: 200 }, { y1: 240, y2: 240, x1: 0, x2: 200 },
      ],
    })
  })
  test('the nearest line wins: a smaller box centers on a bigger one; nothing near stays put', () => {
    expect(snap(box(43, 500, 20, 20), [box(0, 0)])).toEqual({ x: 40, y: 500, guides: [{ x1: 50, x2: 50, y1: 0, y2: 520 }] })
    expect(snap(box(500, 500), [box(0, 0)])).toEqual({ x: 500, y: 500, guides: [] })
    expect(snap(box(3, 3), [])).toEqual({ x: 3, y: 3, guides: [] })
  })
})
