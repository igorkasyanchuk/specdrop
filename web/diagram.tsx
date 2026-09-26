import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, Handle, Position, NodeResizer, BaseEdge,
  EdgeLabelRenderer, ConnectionMode, MarkerType, SelectionMode, addEdge, getSmoothStepPath, useNodesState, useEdgesState,
  useReactFlow, getNodesBounds, getViewportForBounds,
} from '@xyflow/react'
import type { Node, Edge, NodeProps, EdgeProps, Connection, XYPosition } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { toPng } from 'html-to-image'
import type { Diagram, DiagramEdge } from '../server/markdown.ts'

export type { Diagram }

// def: shape added by double-clicking empty canvas; aliases: more words that find it in the slash menu
export const KINDS: Record<string, { title: string; shapes: string[]; def: string; aliases?: string[] }> = {
  flowchart: { title: 'Flowchart', shapes: ['terminal', 'process', 'decision', 'io', 'note'], def: 'process' },
  architecture: { title: 'Architecture', shapes: ['service', 'database', 'queue', 'external', 'zone'], def: 'service' },
  state: { title: 'State machine', shapes: ['initial', 'state', 'final'], def: 'state' },
  er: { title: 'ER / data model', shapes: ['entity'], def: 'entity' },
  swimlane: { title: 'Swimlane', shapes: ['lane', 'process', 'decision', 'terminal'], def: 'process' },
  // UI specs: screens (their contents as sub lines) and the user actions between them
  screenflow: { title: 'Screen flow', shapes: ['screen', 'phone', 'action', 'note'], def: 'screen', aliases: ['wireflow', 'wireframe', 'ui', 'mockup'] },
}

const SIZE: Record<string, [number, number]> = {
  terminal: [140, 44], process: [160, 56], decision: [150, 90], io: [160, 56], note: [170, 70],
  service: [170, 64], database: [130, 84], queue: [170, 48], external: [160, 56], zone: [380, 260],
  initial: [22, 22], state: [150, 52], final: [28, 28], entity: [210, 150], lane: [960, 170],
  screen: [220, 150], phone: [130, 220], action: [150, 36],
}
const DEFAULTS: Record<string, { label: string; sub?: string; tag?: string }> = {
  terminal: { label: 'Start' }, process: { label: 'Step' }, decision: { label: 'Condition?' }, io: { label: 'Input' },
  note: { label: 'Note' }, service: { label: 'Service' }, database: { label: 'Database', tag: 'DB' },
  queue: { label: 'Queue' }, external: { label: 'External', tag: 'EXT' }, zone: { label: 'Zone' },
  initial: { label: '' }, state: { label: 'State' }, final: { label: '' },
  entity: { label: 'table', sub: 'id uuid PK\nname text' }, lane: { label: 'Actor' },
  screen: { label: 'Screen', sub: 'Header\nList of items\n[ Primary button ]' }, phone: { label: 'Mobile', sub: 'Title\nContent\n[ Button ]' },
  action: { label: 'Tap / click' },
}
const CONTAINERS = ['zone', 'lane']
// shapes whose sub is a list, one per line
const LINES: Record<string, string> = { entity: 'Fields, one per line', screen: 'What’s on it, one per line', phone: 'What’s on it, one per line' }
const NO_TEXT = ['initial', 'final']

// Shapes CSS borders can't draw: stretched SVG outline behind the content.
const OUTLINE: Record<string, React.ReactNode> = {
  decision: <polygon points="50,1 99,50 50,99 1,50" />,
  io: <polygon points="12,1 99,1 88,99 1,99" />,
  database: <path d="M1,10 A49,9 0 0 0 99,10 A49,9 0 0 0 1,10 V90 A49,9 0 0 0 99,90 V10" />,
}

type NData = { shape: string; label: string; sub?: string; tag?: string; accent?: boolean; editing?: boolean }
type EData = { dashed?: boolean; accent?: boolean; editing?: boolean }
type FNode = Node<NData, 'shape'>
type FEdge = Edge<EData>

const ReadOnly = createContext(false)
// Editor-only: add a default node connected to `id` on `side` (clicking a connection dot).
const Spawn = createContext<((id: string, side?: string) => void) | null>(null)

function ShapeNode({ id, data, selected }: NodeProps<FNode>) {
  const readOnly = useContext(ReadOnly)
  const spawn = useContext(Spawn)
  const { updateNodeData } = useReactFlow()
  const [editing, setEditing] = useState(!!data.editing) // spawned nodes open with the label in focus
  const stopEditing = () => { setEditing(false); if (data.editing) updateNodeData(id, { editing: undefined }) }
  const s = data.shape
  return (
    <div className={`sd-node sd-${s}${data.accent ? ' accent' : ''}`} onDoubleClick={(e) => {
      if (readOnly || NO_TEXT.includes(s)) return
      if (CONTAINERS.includes(s) && !(e.target as Element).closest('.sd-label')) return // canvas adds a node inside
      e.stopPropagation()
      setEditing(true)
    }}>
      {!readOnly && <NodeResizer isVisible={selected} minWidth={16} minHeight={16} />}
      {OUTLINE[s] && <svg className="sd-outline" viewBox="0 0 100 100" preserveAspectRatio="none">{OUTLINE[s]}</svg>}
      {editing ? <EditForm id={id} data={data} done={stopEditing} next={spawn ? () => spawn(id) : undefined} /> : <>
        {data.tag && <span className="sd-tag">{data.tag}</span>}
        {data.label && <div className="sd-label">{data.label}</div>}
        {data.sub && <div className="sd-sub">{data.sub}</div>}
      </>}
      {(['t', 'r', 'b', 'l'] as const).map((p) => (
        <Handle key={p} id={p} type="source" position={{ t: Position.Top, r: Position.Right, b: Position.Bottom, l: Position.Left }[p]}
          onClick={spawn && !CONTAINERS.includes(s) ? () => spawn(id, p) : undefined} />
      ))}
    </div>
  )
}

function EditForm({ id, data, done, next }: { id: string; data: NData; done: () => void; next?: () => void }) {
  const { updateNodeData } = useReactFlow()
  const [v, setV] = useState({ label: data.label, sub: data.sub ?? '', tag: data.tag ?? '' })
  const commit = (e?: { preventDefault(): void }) => {
    e?.preventDefault()
    updateNodeData(id, { label: v.label, sub: v.sub || undefined, tag: v.tag || undefined })
    done()
  }
  return (
    <form className="sd-edit nodrag nowheel" onSubmit={commit}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) commit() }}
      onKeyDown={(e) => {
        e.stopPropagation() // React Flow's node a11y handler swallows Enter
        const input = (e.target as Element).tagName === 'INPUT'
        if (e.key === 'Escape') done()
        else if (e.key === 'Enter' && (input || e.metaKey || e.ctrlKey)) commit(e)
      }}>
      <input autoFocus onFocus={(e) => e.target.select()} placeholder="Label" value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })}
        onKeyDown={(e) => {
          if (e.key !== 'Tab' || e.shiftKey || !next) return
          commit(e) // Tab: keep typing the next step
          next()
        }} />
      <textarea placeholder={LINES[data.shape] ?? 'Subtitle (optional)'} rows={LINES[data.shape] ? 4 : 1}
        value={v.sub} onChange={(e) => setV({ ...v, sub: e.target.value })} />
      <input placeholder="Tag (optional)" value={v.tag} onChange={(e) => setV({ ...v, tag: e.target.value })} />
      <button type="submit">OK</button>
    </form>
  )
}

const nodeTypes = { shape: ShapeNode }

function LabelEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, label, data, style, markerEnd }: EdgeProps<FEdge>) {
  const readOnly = useContext(ReadOnly)
  const { setEdges } = useReactFlow<FNode, FEdge>()
  const [path, x, y] = getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: 6 })
  const editing = !readOnly && data?.editing
  const set = (patch: Partial<FEdge>) => setEdges((es) => es.map((e) => (e.id === id ? { ...e, ...patch, data: { ...e.data, editing: false } } : e)))
  return (
    <>
      <BaseEdge path={path} style={style} markerEnd={markerEnd} interactionWidth={18} />
      {(label || editing) && (
        <EdgeLabelRenderer>
          <div className={`sd-edge-label nodrag nopan${data?.accent ? ' accent' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
            onDoubleClick={() => !readOnly && setEdges((es) => es.map((e) => (e.id === id ? { ...e, data: { ...e.data, editing: true } } : e)))}>
            {editing
              ? <input autoFocus defaultValue={(label as string) ?? ''} placeholder="label"
                  onBlur={(e) => set({ label: e.target.value.trim() || undefined })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key === 'Escape') { e.currentTarget.value = (label as string) ?? ''; e.currentTarget.blur() }
                  }} />
              : label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

const edgeTypes = { label: LabelEdge }

const edgeLook = (d: EData) => ({
  type: 'label',
  data: d,
  style: { stroke: d.accent ? 'var(--accent)' : 'var(--edge)', strokeWidth: d.accent ? 1.6 : 1.2, strokeDasharray: d.dashed ? '5 4' : undefined },
  markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: d.accent ? 'var(--accent)' : 'var(--edge)' },
})

function newNode(shape: string, x: number, y: number, id = crypto.randomUUID().slice(0, 8)): FNode {
  const [w, h] = SIZE[shape] ?? [160, 56]
  return {
    id, type: 'shape', position: { x, y }, width: w, height: h,
    zIndex: CONTAINERS.includes(shape) ? -1 : 0, data: { shape, ...DEFAULTS[shape] },
  }
}

// Nodes without x/y (typical for AI-written diagrams) get a left-to-right layered layout.
export function layout(d: Diagram): Diagram {
  d = { ...d, nodes: d.nodes ?? [], edges: d.edges ?? [] } // output rows are written by anyone with the link
  const inner = d.nodes.filter((n) => !CONTAINERS.includes(n.shape))
  const incoming = new Set(d.edges.map((e) => e.to))
  const level = new Map<string, number>()
  const queue = inner.filter((n) => !incoming.has(n.id)).map((n) => n.id)
  if (!queue.length && inner[0]) queue.push(inner[0].id)
  queue.forEach((id) => level.set(id, 0))
  for (let i = 0; i < queue.length; i++)
    for (const e of d.edges)
      if (e.from === queue[i] && !level.has(e.to)) { level.set(e.to, level.get(queue[i])! + 1); queue.push(e.to) }
  // columns 240 apart and rows 120, more where a node is bigger (screens, tables)
  const size = (n: Diagram['nodes'][number]) => [n.w ?? SIZE[n.shape]?.[0] ?? 160, n.h ?? SIZE[n.shape]?.[1] ?? 56]
  const widest = new Map<number, number>()
  for (const n of inner) if (n.x == null || n.y == null) widest.set(level.get(n.id) ?? 0, Math.max(widest.get(level.get(n.id) ?? 0) ?? 0, size(n)[0]))
  const colX = (l: number) => Array.from({ length: l }, (_, i) => Math.max(240, (widest.get(i) ?? 0) + 80)).reduce((a, b) => a + b, 0)
  const nextY = new Map<number, number>()
  return {
    ...d,
    nodes: d.nodes.map((n) => {
      if (n.x != null && n.y != null) return n
      const l = level.get(n.id) ?? 0
      const y = nextY.get(l) ?? 0
      nextY.set(l, y + Math.max(120, size(n)[1] + 40))
      return { ...n, x: colX(l), y }
    }),
  }
}

const side = (dx: number, dy: number) => (Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'r' : 'l') : dy > 0 ? 'b' : 't')
const opposite: Record<string, string> = { r: 'l', l: 'r', t: 'b', b: 't' }

export function toFlow(d: Diagram): { nodes: FNode[]; edges: FEdge[] } {
  const nodes = d.nodes.map((n) => {
    const node = newNode(n.shape, n.x ?? 0, n.y ?? 0, n.id)
    node.data = { shape: n.shape, label: n.label ?? '', sub: n.sub, tag: n.tag, accent: n.accent }
    if (n.w) node.width = n.w
    if (n.h) node.height = n.h
    return node
  })
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const center = (n: FNode) => ({ x: n.position.x + (n.width ?? 0) / 2, y: n.position.y + (n.height ?? 0) / 2 })
  const edges = d.edges.filter((e) => byId.has(e.from) && byId.has(e.to)).map((e: DiagramEdge, i): FEdge => {
    const a = center(byId.get(e.from)!), b = center(byId.get(e.to)!)
    const s = e.fromSide ?? side(b.x - a.x, b.y - a.y)
    return {
      id: e.id ?? `e${i}`, source: e.from, target: e.to, label: e.label,
      sourceHandle: s, targetHandle: e.toSide ?? opposite[s], ...edgeLook({ dashed: e.dashed, accent: e.accent }),
    }
  })
  return { nodes, edges }
}

function fromFlow(kind: string, nodes: FNode[], edges: FEdge[]): Diagram {
  return {
    kind,
    nodes: nodes.map((n) => ({
      id: n.id, shape: n.data.shape, label: n.data.label, sub: n.data.sub, tag: n.data.tag, accent: n.data.accent || undefined,
      x: Math.round(n.position.x), y: Math.round(n.position.y),
      w: Math.round(n.width ?? n.measured?.width ?? 0), h: Math.round(n.height ?? n.measured?.height ?? 0),
    })),
    edges: edges.map((e) => ({
      id: e.id, from: e.source, to: e.target, fromSide: e.sourceHandle ?? undefined, toSide: e.targetHandle ?? undefined,
      label: (e.label as string) || undefined, dashed: e.data?.dashed || undefined, accent: e.data?.accent || undefined,
    })),
  }
}

const dims = (n: FNode) => ({ w: n.width ?? n.measured?.width ?? 0, h: n.height ?? n.measured?.height ?? 0 })
const mid = (n: FNode) => ({ x: n.position.x + dims(n).w / 2, y: n.position.y + dims(n).h / 2 })

// Move nodes so connected handles share an axis and smoothstep arrows draw as one straight segment.
// 2+ nodes selected: line them up on a row/column (whichever they already spread along), anchored on the first.
// 1 node selected: align it to its first neighbour. Otherwise: align each selected arrow's target to its source.
export function straightened(nodes: FNode[], edges: FEdge[]): FNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const moves = new Map<string, { x?: number; y?: number }>()
  const align = (move: FNode, to: FNode) => {
    const a = mid(to), b = mid(move)
    moves.set(move.id, Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? { y: a.y } : { x: a.x })
  }
  const sel = nodes.filter((n) => n.selected && !CONTAINERS.includes(n.data.shape))
  if (sel.length >= 2) {
    const xs = sel.map((n) => mid(n).x), ys = sel.map((n) => mid(n).y)
    const row = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys)
    const anchor = sel.reduce((a, n) => ((row ? mid(n).x < mid(a).x : mid(n).y < mid(a).y) ? n : a))
    for (const n of sel) moves.set(n.id, row ? { y: mid(anchor).y } : { x: mid(anchor).x })
  } else if (sel.length === 1) {
    const e = edges.find((e) => e.source === sel[0].id || e.target === sel[0].id)
    const other = e && byId.get(e.source === sel[0].id ? e.target : e.source)
    if (other) align(sel[0], other)
  } else {
    for (const e of edges.filter((e) => e.selected)) {
      const s = byId.get(e.source), t = byId.get(e.target)
      if (s && t) align(t, s)
    }
  }
  return nodes.map((n) => {
    const m = moves.get(n.id)
    if (!m) return n
    const { w, h } = dims(n)
    return { ...n, position: { x: m.x != null ? m.x - w / 2 : n.position.x, y: m.y != null ? m.y - h / 2 : n.position.y } }
  })
}

async function exportPng(nodes: FNode[]): Promise<Blob | null> {
  const el = document.querySelector<HTMLElement>('.sd-modal .react-flow__viewport')
  if (!el || !nodes.length) return null
  const b = getNodesBounds(nodes)
  const w = Math.min(3000, b.width + 80), h = Math.min(3000, b.height + 80)
  const vp = getViewportForBounds(b, w, h, 0.1, 2, '40px')
  // html-to-image loses CSS-var fills on SVG children: pin them inline for the capture
  const outlines = [...el.querySelectorAll<SVGElement>('.sd-outline > *')]
  for (const o of outlines) { const cs = getComputedStyle(o); o.style.fill = cs.fill; o.style.stroke = cs.stroke }
  const modal = el.closest('.sd-modal')!
  modal.classList.add('exporting')
  try {
    const url = await toPng(el, {
      backgroundColor: getComputedStyle(document.body).getPropertyValue('--paper').trim(),
      width: w, height: h, pixelRatio: 2, skipFonts: true,
      style: { width: `${w}px`, height: `${h}px`, transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})` },
      filter: (n) => !(n instanceof Element && /react-flow__(handle|resize-control)/.test(n.className as string)),
    })
    return (await fetch(url)).blob()
  } finally {
    modal.classList.remove('exporting')
    for (const o of outlines) { o.style.fill = ''; o.style.stroke = '' }
  }
}

type EditorProps = { value: Diagram; onSave: (d: Diagram, png: Blob | null) => Promise<void>; onCancel: () => void }

export function DiagramEditor(props: EditorProps) {
  return <ReactFlowProvider><Editor {...props} /></ReactFlowProvider>
}

function Editor({ value, onSave, onCancel }: EditorProps) {
  const init = useMemo(() => toFlow(layout(value)), [value])
  const [nodes, setNodes, onNodesChange] = useNodesState(init.nodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(init.edges)
  const [busy, setBusy] = useState(false)
  const rf = useReactFlow()
  const kind = KINDS[value.kind] ? value.kind : 'flowchart'

  const onConnect = useCallback((c: Connection) => setEdges((es) => addEdge({ ...c, ...edgeLook({}) }, es)), [setEdges])
  const addAt = (shape: string, p: XYPosition) => {
    const [w, h] = SIZE[shape]
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...newNode(shape, p.x - w / 2, p.y - h / 2), selected: true }])
  }
  const add = (shape: string) => {
    const r = document.querySelector('.sd-modal .react-flow')!.getBoundingClientRect()
    const shift = (nodes.length % 8) * 24 // cascade so new nodes don't stack exactly
    addAt(shape, rf.screenToFlowPosition({ x: r.x + r.width / 2 + shift, y: r.y + r.height / 2 + shift }))
  }
  const editLabel = () => {
    const e = edges.find((x) => x.selected)
    if (e) setEdges((es) => es.map((x) => (x.id === e.id ? { ...x, data: { ...x.data, editing: true } } : x)))
  }
  const straighten = () => setNodes((ns) => straightened(ns, edges))

  // New default node next to `fromId`, connected from its `side` handle, label opened for typing.
  // Side defaults to the one the node already flows out of, else right.
  const spawn = useCallback((fromId: string, side?: string) => {
    const from = rf.getNode(fromId) as FNode | undefined
    if (!from || CONTAINERS.includes(from.data.shape)) return
    const all = rf.getNodes() as FNode[]
    const s = side ?? (rf.getEdges() as FEdge[]).find((e) => e.source === fromId)?.sourceHandle ?? 'r'
    const shape = KINDS[kind].def
    const [w, h] = SIZE[shape]
    const f = dims(from), c = mid(from)
    const [dx, dy] = ({ r: [1, 0], l: [-1, 0], b: [0, 1], t: [0, -1] } as Record<string, number[]>)[s]
    let x = dx ? c.x + dx * (f.w / 2 + 80 + w / 2) : c.x
    let y = dy ? c.y + dy * (f.h / 2 + 64 + h / 2) : c.y
    const taken = (x: number, y: number) => all.some((n) => !CONTAINERS.includes(n.data.shape)
      && Math.abs(mid(n).x - x) < (dims(n).w + w) / 2 + 8 && Math.abs(mid(n).y - y) < (dims(n).h + h) / 2 + 8)
    for (let i = 0; i < 12 && taken(x, y); i++) { if (dx) y += h + 32; else x += w + 32 } // slide sideways to a free spot
    const node = { ...newNode(shape, x - w / 2, y - h / 2), selected: true }
    node.data = { ...node.data, editing: true }
    // rf.* shares React Flow's update queue with updateNodeData, so a label commit can't re-select the old node
    rf.setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), node])
    rf.setEdges((es) => [...es.map((e) => ({ ...e, selected: false })),
      { id: `e-${node.id}`, source: fromId, target: node.id, sourceHandle: s, targetHandle: opposite[s], ...edgeLook({}) }])
    const r = document.querySelector('.sd-modal .react-flow')!.getBoundingClientRect()
    const p = rf.flowToScreenPosition({ x, y })
    if (p.x < r.left + w || p.x > r.right - w || p.y < r.top + h || p.y > r.bottom - h)
      rf.setCenter(x, y, { zoom: rf.getZoom(), duration: 250 })
  }, [rf, kind])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || (e.target as Element).closest('input, textarea')) return
      const sel = rf.getNodes().filter((n) => n.selected)
      if (sel.length !== 1) return
      e.preventDefault()
      spawn(sel[0].id)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [rf, spawn])
  const toggle = (key: 'accent' | 'dashed') => {
    if (key === 'accent') setNodes((ns) => ns.map((n) => (n.selected ? { ...n, data: { ...n.data, accent: !n.data.accent } } : n)))
    setEdges((es) => es.map((e) => (e.selected ? { ...e, ...edgeLook({ ...e.data, [key]: !e.data?.[key] }) } : e)))
  }
  const save = async () => {
    setBusy(true)
    try { await onSave(fromFlow(kind, nodes, edges), await exportPng(nodes).catch(() => null)) } finally { setBusy(false) }
  }

  return (
    <div className="sd-modal">
      <div className="sd-toolbar">
        <span className="eyebrow">{KINDS[kind].title}</span>
        {KINDS[kind].shapes.map((s) => <button key={s} onClick={() => add(s)}>+ {s}</button>)}
        <span className="sep" />
        <button onClick={() => toggle('accent')} title="Highlight selected nodes/edges">Accent</button>
        <button onClick={() => toggle('dashed')} title="Dashed selected edges">Dashed</button>
        <button onClick={editLabel} title="Label the selected arrow (or double-click it)">Label</button>
        <button onClick={straighten} title="Line up selected nodes, or the ends of selected arrows, so arrows run straight">Straighten</button>
        <span className="hint">
          dbl-click canvas <b>+{KINDS[kind].def}</b> · <kbd>Tab</kbd> / click dot: add connected · dbl-click edit · drag select · <kbd>Space</kbd>+drag pan · <kbd>Del</kbd> delete
        </span>
        <span className="grow" />
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
      <Spawn.Provider value={spawn}>
      <ReactFlow
        nodes={nodes} edges={edges} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
        nodeTypes={nodeTypes} edgeTypes={edgeTypes} connectionMode={ConnectionMode.Loose} elevateNodesOnSelect={false}
        onEdgeDoubleClick={(_, e) => setEdges((es) => es.map((x) => (x.id === e.id ? { ...x, data: { ...x.data, editing: true } } : x)))}
        onDoubleClick={(e) => {
          const t = e.target as Element
          const onCanvas = t.classList.contains('react-flow__pane') || (t.closest('.sd-zone, .sd-lane') && !t.closest('.sd-label'))
          if (onCanvas) addAt(KINDS[kind].def, rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }))
        }}
        zoomOnDoubleClick={false} connectOnClick={false} selectionOnDrag panOnDrag={[1, 2]} panOnScroll selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
        snapToGrid snapGrid={[8, 8]} deleteKeyCode={['Backspace', 'Delete']} fitView={init.nodes.length > 0} fitViewOptions={{ maxZoom: 1.2 }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1} />
        <Controls showInteractive={false} />
      </ReactFlow>
      </Spawn.Provider>
    </div>
  )
}

// Read mode: the whole screen, drag to pan, scroll or pinch to zoom, Esc closes. onNodeClick: mind maps open a node.
type ViewProps = { value: Diagram; onNodeClick?: (id: string) => void }
const FILL = { maxZoom: 2, padding: 0.05 }
const clicks = (on?: (id: string) => void) => (on ? { className: 'clickable', onNodeClick: (_: unknown, n: { id: string }) => on(n.id) } : {})
export function DiagramViewer({ value, onClose, onNodeClick, title }: ViewProps & { onClose: () => void; title?: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  // the flow mounts once the dialog is open: measured inside a closed (display: none) dialog, it fits a 0×0 pane
  const [open, setOpen] = useState(false)
  useEffect(() => { ref.current?.showModal(); setOpen(true) }, [])
  const { nodes, edges } = useMemo(() => toFlow(layout(value)), [value])
  return (
    <dialog ref={ref} className="sd-modal" aria-label="Diagram" onCancel={(e) => { e.preventDefault(); onClose() }}>
      <div className="sd-toolbar">
        <span className="eyebrow">{title ?? KINDS[value.kind]?.title ?? 'Diagram'}</span>
        <span className="hint">drag to pan · scroll or pinch to zoom · <kbd>Esc</kbd> closes</span>
        <span className="grow" />
        <button onClick={onClose}>Close</button>
      </div>
      {open && <ReadOnly.Provider value={true}>
        <ReactFlowProvider>
          {/* fills the screen: a small diagram grows up to 2x, a big one shrinks to fit */}
          <ReactFlow
            nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} connectionMode={ConnectionMode.Loose}
            fitView fitViewOptions={FILL} minZoom={0.1} maxZoom={4} nodesDraggable={false} nodesConnectable={false} elementsSelectable={false}
            zoomOnDoubleClick={false} proOptions={{ hideAttribution: true }} {...clicks(onNodeClick)}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1} />
            <Controls showInteractive={false} fitViewOptions={FILL} />
          </ReactFlow>
        </ReactFlowProvider>
      </ReadOnly.Provider>}
    </dialog>
  )
}

export function DiagramView({ value, onNodeClick }: ViewProps) {
  const { nodes, edges } = useMemo(() => toFlow(layout(value)), [value])
  const b = getNodesBounds(nodes)
  const height = Math.max(160, Math.min(520, b.height + 80))
  return (
    <ReadOnly.Provider value={true}>
      <div className="sd-view" style={{ height }}>
        <ReactFlowProvider>
          <ReactFlow
            nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} connectionMode={ConnectionMode.Loose}
            fitView fitViewOptions={{ maxZoom: 1 }} nodesDraggable={false} nodesConnectable={false} elementsSelectable={false}
            panOnDrag={false} zoomOnScroll={false} zoomOnPinch={false} zoomOnDoubleClick={false} preventScrolling={false}
            {...clicks(onNodeClick)}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1} />
          </ReactFlow>
        </ReactFlowProvider>
      </div>
    </ReadOnly.Provider>
  )
}
