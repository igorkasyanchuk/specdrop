import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, Handle, Position, NodeResizer,
  ConnectionMode, MarkerType, addEdge, useNodesState, useEdgesState, useReactFlow, getNodesBounds, getViewportForBounds,
} from '@xyflow/react'
import type { Node, Edge, NodeProps, Connection } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { toPng } from 'html-to-image'
import type { Diagram, DiagramEdge } from '../server/markdown.ts'

export type { Diagram }

export const KINDS: Record<string, { title: string; shapes: string[] }> = {
  flowchart: { title: 'Flowchart', shapes: ['terminal', 'process', 'decision', 'io', 'note'] },
  architecture: { title: 'Architecture', shapes: ['service', 'database', 'queue', 'external', 'zone'] },
  state: { title: 'State machine', shapes: ['initial', 'state', 'final'] },
  er: { title: 'ER / data model', shapes: ['entity'] },
  swimlane: { title: 'Swimlane', shapes: ['lane', 'process', 'decision', 'terminal'] },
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
type EData = { dashed?: boolean; accent?: boolean }
type FNode = Node<NData, 'shape'>
type FEdge = Edge<EData>

const ReadOnly = createContext(false)

function ShapeNode({ id, data, selected }: NodeProps<FNode>) {
  const readOnly = useContext(ReadOnly)
  const [editing, setEditing] = useState(false)
  const s = data.shape
  return (
    <div className={`sd-node sd-${s}${data.accent ? ' accent' : ''}`} onDoubleClick={() => !readOnly && !NO_TEXT.includes(s) && setEditing(true)}>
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

const edgeLook = (d: EData) => ({
  type: 'smoothstep',
  data: d,
  style: { stroke: d.accent ? 'var(--accent)' : 'var(--muted)', strokeWidth: d.accent ? 1.6 : 1.2, strokeDasharray: d.dashed ? '5 4' : undefined },
  markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: d.accent ? 'var(--accent)' : 'var(--muted)' },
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
  const add = (shape: string) => {
    const [w, h] = SIZE[shape]
    const r = document.querySelector('.sd-modal .react-flow')!.getBoundingClientRect()
    const shift = (nodes.length % 8) * 24 // cascade so new nodes don't stack exactly
    const p = rf.screenToFlowPosition({ x: r.x + r.width / 2 + shift, y: r.y + r.height / 2 + shift })
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...newNode(shape, p.x - w / 2, p.y - h / 2), selected: true }])
  }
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
        <span className="hint">Double-click to edit · drag from a dot to connect · Backspace deletes</span>
        <span className="grow" />
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
      <ReactFlow
        nodes={nodes} edges={edges} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
        nodeTypes={nodeTypes} connectionMode={ConnectionMode.Loose} elevateNodesOnSelect={false}
        onEdgeDoubleClick={(_, e) => {
          const label = prompt('Arrow label', (e.label as string) ?? '')
          if (label !== null) setEdges((es) => es.map((x) => (x.id === e.id ? { ...x, label } : x)))
        }}
        snapToGrid snapGrid={[8, 8]} deleteKeyCode={['Backspace', 'Delete']} fitView fitViewOptions={{ maxZoom: 1.2 }}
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
            nodes={nodes} edges={edges} nodeTypes={nodeTypes} connectionMode={ConnectionMode.Loose}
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
