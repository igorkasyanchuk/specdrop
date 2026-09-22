import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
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

// def: shape added by double-clicking empty canvas
export const KINDS: Record<string, { title: string; shapes: string[]; def: string }> = {
  flowchart: { title: 'Flowchart', shapes: ['terminal', 'process', 'decision', 'io', 'note'], def: 'process' },
  architecture: { title: 'Architecture', shapes: ['service', 'database', 'queue', 'external', 'zone'], def: 'service' },
  state: { title: 'State machine', shapes: ['initial', 'state', 'final'], def: 'state' },
  er: { title: 'ER / data model', shapes: ['entity'], def: 'entity' },
  swimlane: { title: 'Swimlane', shapes: ['lane', 'process', 'decision', 'terminal'], def: 'process' },
}

const SIZE: Record<string, [number, number]> = {
  terminal: [140, 44], process: [160, 56], decision: [150, 90], io: [160, 56], note: [170, 70],
  service: [170, 64], database: [130, 84], queue: [170, 48], external: [160, 56], zone: [380, 260],
  initial: [22, 22], state: [150, 52], final: [28, 28], entity: [210, 150], lane: [960, 170],
}
const DEFAULTS: Record<string, { label: string; sub?: string; tag?: string }> = {
  terminal: { label: 'Start' }, process: { label: 'Step' }, decision: { label: 'Condition?' }, io: { label: 'Input' },
  note: { label: 'Note' }, service: { label: 'Service' }, database: { label: 'Database', tag: 'DB' },
  queue: { label: 'Queue' }, external: { label: 'External', tag: 'EXT' }, zone: { label: 'Zone' },
  initial: { label: '' }, state: { label: 'State' }, final: { label: '' },
  entity: { label: 'table', sub: 'id uuid PK\nname text' }, lane: { label: 'Actor' },
}
const CONTAINERS = ['zone', 'lane']
const NO_TEXT = ['initial', 'final']

// Shapes CSS borders can't draw: stretched SVG outline behind the content.
const OUTLINE: Record<string, React.ReactNode> = {
  decision: <polygon points="50,1 99,50 50,99 1,50" />,
  io: <polygon points="12,1 99,1 88,99 1,99" />,
  database: <path d="M1,10 A49,9 0 0 0 99,10 A49,9 0 0 0 1,10 V90 A49,9 0 0 0 99,90 V10" />,
}

type NData = { shape: string; label: string; sub?: string; tag?: string; accent?: boolean }
type EData = { dashed?: boolean; accent?: boolean; editing?: boolean }
type FNode = Node<NData, 'shape'>
type FEdge = Edge<EData>

const ReadOnly = createContext(false)

function ShapeNode({ id, data, selected }: NodeProps<FNode>) {
  const readOnly = useContext(ReadOnly)
  const [editing, setEditing] = useState(false)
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
      {editing ? <EditForm id={id} data={data} done={() => setEditing(false)} /> : <>
        {data.tag && <span className="sd-tag">{data.tag}</span>}
        {data.label && <div className="sd-label">{data.label}</div>}
        {data.sub && <div className="sd-sub">{data.sub}</div>}
      </>}
      {(['t', 'r', 'b', 'l'] as const).map((p) => (
        <Handle key={p} id={p} type="source" position={{ t: Position.Top, r: Position.Right, b: Position.Bottom, l: Position.Left }[p]} />
      ))}
    </div>
  )
}

function EditForm({ id, data, done }: { id: string; data: NData; done: () => void }) {
  const { updateNodeData } = useReactFlow()
  const [v, setV] = useState({ label: data.label, sub: data.sub ?? '', tag: data.tag ?? '' })
  const commit = (e?: FormEvent) => {
    e?.preventDefault()
    updateNodeData(id, { label: v.label, sub: v.sub || undefined, tag: v.tag || undefined })
    done()
  }
  return (
    <form className="sd-edit nodrag nowheel" onSubmit={commit}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) commit() }}
      onKeyDown={(e) => { if (e.key === 'Escape') done() }}>
      <input autoFocus placeholder="Label" value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} />
      <textarea placeholder={data.shape === 'entity' ? 'Fields, one per line' : 'Subtitle (optional)'} rows={data.shape === 'entity' ? 4 : 1}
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
  const rows = new Map<number, number>()
  return {
    ...d,
    nodes: d.nodes.map((n) => {
      if (n.x != null && n.y != null) return n
      const l = level.get(n.id) ?? 0
      const r = rows.get(l) ?? 0
      rows.set(l, r + 1)
      return { ...n, x: l * 240, y: r * 120 }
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
          dbl-click canvas <b>+{KINDS[kind].def}</b> · dbl-click node/arrow edit · drag select · <kbd>Space</kbd>+drag pan · <kbd>Del</kbd> delete
        </span>
        <span className="grow" />
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
      <ReactFlow
        nodes={nodes} edges={edges} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
        nodeTypes={nodeTypes} edgeTypes={edgeTypes} connectionMode={ConnectionMode.Loose} elevateNodesOnSelect={false}
        onEdgeDoubleClick={(_, e) => setEdges((es) => es.map((x) => (x.id === e.id ? { ...x, data: { ...x.data, editing: true } } : x)))}
        onDoubleClick={(e) => {
          const t = e.target as Element
          const onCanvas = t.classList.contains('react-flow__pane') || (t.closest('.sd-zone, .sd-lane') && !t.closest('.sd-label'))
          if (onCanvas) addAt(KINDS[kind].def, rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }))
        }}
        zoomOnDoubleClick={false} selectionOnDrag panOnDrag={[1, 2]} panOnScroll selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
        snapToGrid snapGrid={[8, 8]} deleteKeyCode={['Backspace', 'Delete']} fitView={init.nodes.length > 0} fitViewOptions={{ maxZoom: 1.2 }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  )
}

export function DiagramView({ value }: { value: Diagram }) {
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
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1} />
          </ReactFlow>
        </ReactFlowProvider>
      </div>
    </ReadOnly.Provider>
  )
}
