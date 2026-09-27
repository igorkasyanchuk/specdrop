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

// ---------- wireframes: UI components from a catalog, laid out by drag and drop (like Balsamiq) ----------
// label: the component's own text (caption, field label, title); sub: its lines, one per line (links, list items, table rows
// with | between cells, tab names), a leading * marks the current / picked one; accent: primary, checked, on, warning.
// frame: sits behind whatever is dropped on it
type Wire = { title: string; group: string; size: [number, number]; label: string; sub?: string; hint?: string; lines?: string; frame?: boolean }
export const WIRES: Record<string, Wire> = {
  window: { title: 'Browser window', group: 'Frames', size: [640, 420], label: 'myapp.com', hint: 'Address', frame: true },
  mobile: { title: 'Mobile screen', group: 'Frames', size: [260, 480], label: 'Screen title', frame: true },
  dialog: { title: 'Dialog', group: 'Frames', size: [360, 190], label: 'Dialog title', sub: 'Are you sure you want to do this?', lines: 'Message', frame: true },
  card: { title: 'Card', group: 'Frames', size: [240, 150], label: 'Card title', sub: 'A short description of what this card holds.', lines: 'Text', frame: true },
  box: { title: 'Box', group: 'Frames', size: [200, 120], label: '', hint: 'Caption (optional)', frame: true },
  navbar: { title: 'Header / nav bar', group: 'Navigation', size: [640, 52], label: 'Logo', sub: '*Home\nPricing\nDocs\n[Sign in]', hint: 'Logo / app name',
    lines: 'Links, one per line: * the current page, [Text] a button' },
  sidebar: { title: 'Sidebar menu', group: 'Navigation', size: [180, 300], label: 'My app', sub: '*Dashboard\nProjects\nTeam\nSettings', hint: 'Title',
    lines: 'Items, one per line: * the current one' },
  tabs: { title: 'Tabs', group: 'Navigation', size: [360, 36], label: '', sub: '*Overview\nActivity\nSettings', hint: 'Caption (optional)', lines: 'Tabs, one per line: * the open one' },
  breadcrumbs: { title: 'Breadcrumbs', group: 'Navigation', size: [280, 24], label: 'Home / Projects / Alpha', hint: 'Path, parts split by /' },
  pagination: { title: 'Pagination', group: 'Navigation', size: [230, 32], label: '‹ 1 *2 3 … 9 ›', hint: 'Pages split by spaces: * the current one' },
  footer: { title: 'Footer', group: 'Navigation', size: [640, 56], label: '© 2026 My app', sub: 'Privacy\nTerms\nContact', lines: 'Links, one per line' },
  button: { title: 'Button', group: 'Inputs', size: [120, 36], label: 'Button', hint: 'Caption (Accent: primary)' },
  input: { title: 'Text field', group: 'Inputs', size: [240, 58], label: 'Email', sub: 'you@example.com', hint: 'Field label', lines: 'Placeholder or value' },
  textarea: { title: 'Text area', group: 'Inputs', size: [240, 110], label: 'Message', sub: 'Write something…', hint: 'Field label', lines: 'Placeholder or value' },
  select: { title: 'Dropdown', group: 'Inputs', size: [200, 58], label: 'Country', sub: 'Choose…', hint: 'Field label', lines: 'Selected value' },
  checkbox: { title: 'Checkbox', group: 'Inputs', size: [180, 22], label: 'Remember me', hint: 'Caption (Accent: checked)' },
  radio: { title: 'Radio group', group: 'Inputs', size: [180, 52], label: '', sub: '*Monthly\nYearly', hint: 'Caption (optional)', lines: 'Options, one per line: * the picked one' },
  toggle: { title: 'Toggle', group: 'Inputs', size: [180, 24], label: 'Notifications', hint: 'Caption (Accent: on)' },
  search: { title: 'Search box', group: 'Inputs', size: [240, 36], label: 'Search…', hint: 'Placeholder' },
  heading: { title: 'Heading', group: 'Content', size: [320, 40], label: 'Page title', hint: 'Heading' },
  text: { title: 'Paragraph', group: 'Content', size: [320, 64], label: 'A sentence or two that explain this part of the page.', hint: 'Text (empty: placeholder lines)' },
  image: { title: 'Image', group: 'Content', size: [240, 150], label: '', hint: 'Caption (optional)' },
  avatar: { title: 'Avatar', group: 'Content', size: [150, 40], label: 'Ann Lee', hint: 'Name' },
  list: { title: 'List', group: 'Content', size: [240, 116], label: '', sub: 'First item\nSecond item\nThird item', hint: 'Title (optional)',
    lines: 'Items, one per line: * the selected one' },
  table: { title: 'Table', group: 'Content', size: [380, 116], label: '', sub: 'Name | Status | Date\nFix login | done | Sep 2\nCSV export | draft | Sep 5',
    hint: 'Title (optional)', lines: 'Rows, one per line, cells split by |: the first row is the header' },
  chart: { title: 'Chart', group: 'Content', size: [280, 160], label: 'Revenue', sub: '4 7 5 9 6 8', hint: 'Title', lines: 'Bar heights, split by spaces' },
  video: { title: 'Video', group: 'Content', size: [280, 160], label: '', hint: 'Caption (optional)' },
  alert: { title: 'Alert', group: 'Feedback', size: [360, 44], label: 'Saved. Your changes are live.', hint: 'Message (Accent: warning)' },
  badge: { title: 'Badge', group: 'Feedback', size: [72, 24], label: 'New', hint: 'Text' },
  progressbar: { title: 'Progress bar', group: 'Feedback', size: [240, 22], label: '60%', hint: 'Percent, e.g. 60%' },
  tooltip: { title: 'Tooltip', group: 'Feedback', size: [180, 48], label: 'A helpful hint', hint: 'Text' },
  callout: { title: 'Callout', group: 'Notes', size: [28, 28], label: '1', hint: 'Number' },
}
// the catalog's groups in order; note is the flowchart's sticky note
const CATALOG = [...new Set(Object.values(WIRES).map((w) => w.group))].map((g) => [g, [...Object.keys(WIRES).filter((k) => WIRES[k].group === g), ...(g === 'Notes' ? ['note'] : [])]] as const)

// def: shape added by double-clicking empty canvas; aliases: more words that find it in the slash menu; catalog: shapes come from a side panel
export const KINDS: Record<string, { title: string; shapes: string[]; def: string; aliases?: string[]; catalog?: boolean }> = {
  flowchart: { title: 'Flowchart', shapes: ['terminal', 'process', 'decision', 'io', 'note'], def: 'process' },
  architecture: { title: 'Architecture', shapes: ['service', 'database', 'queue', 'external', 'zone'], def: 'service' },
  state: { title: 'State machine', shapes: ['initial', 'state', 'final'], def: 'state' },
  er: { title: 'ER / data model', shapes: ['entity'], def: 'entity' },
  swimlane: { title: 'Swimlane', shapes: ['lane', 'process', 'decision', 'terminal'], def: 'process' },
  // UI specs: screens (their contents as sub lines) and the user actions between them
  screenflow: { title: 'Screen flow', shapes: ['screen', 'phone', 'action', 'note'], def: 'screen', aliases: ['wireflow'] },
  // UI mockups: components dragged from the catalog; arrows still connect them (flows, annotations)
  wireframe: { title: 'Wireframe', shapes: [...Object.keys(WIRES), 'note'], def: 'box', aliases: ['wireframe', 'mockup', 'ui', 'balsamiq', 'layout', 'screen'], catalog: true },
}

const SIZE: Record<string, [number, number]> = {
  terminal: [140, 44], process: [160, 56], decision: [150, 90], io: [160, 56], note: [170, 70],
  service: [170, 64], database: [130, 84], queue: [170, 48], external: [160, 56], zone: [380, 260],
  initial: [22, 22], state: [150, 52], final: [28, 28], entity: [210, 150], lane: [960, 170],
  screen: [220, 150], phone: [130, 220], action: [150, 36],
  ...Object.fromEntries(Object.entries(WIRES).map(([k, w]) => [k, w.size])),
}
const DEFAULTS: Record<string, { label: string; sub?: string; tag?: string }> = {
  terminal: { label: 'Start' }, process: { label: 'Step' }, decision: { label: 'Condition?' }, io: { label: 'Input' },
  note: { label: 'Note' }, service: { label: 'Service' }, database: { label: 'Database', tag: 'DB' },
  queue: { label: 'Queue' }, external: { label: 'External', tag: 'EXT' }, zone: { label: 'Zone' },
  initial: { label: '' }, state: { label: 'State' }, final: { label: '' },
  entity: { label: 'table', sub: 'id uuid PK\nname text' }, lane: { label: 'Actor' },
  screen: { label: 'Screen', sub: 'Header\nList of items\n[ Primary button ]' }, phone: { label: 'Mobile', sub: 'Title\nContent\n[ Button ]' },
  action: { label: 'Tap / click' },
  ...Object.fromEntries(Object.entries(WIRES).map(([k, w]) => [k, { label: w.label, sub: w.sub }])),
}
const CONTAINERS = ['zone', 'lane']
const BEHIND = [...CONTAINERS, ...Object.keys(WIRES).filter((k) => WIRES[k].frame)] // drawn under the other nodes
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
  // the shape names a class: an unknown one (output diagrams come from anyone with the link) must not pick up .sd-modal & co.
  const look = Object.hasOwn(SIZE, s) ? s : 'process'
  const wire = Object.hasOwn(WIRES, look)
  return (
    <div className={`sd-node sd-${look}${wire ? ' wire' : ''}${data.accent ? ' accent' : ''}`} onDoubleClick={(e) => {
      if (readOnly || NO_TEXT.includes(s)) return
      if (CONTAINERS.includes(s) && !(e.target as Element).closest('.sd-label')) return // canvas adds a node inside
      e.stopPropagation()
      setEditing(true)
    }}>
      {!readOnly && <NodeResizer isVisible={selected} minWidth={16} minHeight={16} />}
      {OUTLINE[look] && <svg className="sd-outline" viewBox="0 0 100 100" preserveAspectRatio="none">{OUTLINE[look]}</svg>}
      {editing ? <EditForm id={id} data={data} done={stopEditing} next={spawn ? () => spawn(id) : undefined} />
        : wire ? <WireArt data={data} /> : <>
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
  const wire = Object.hasOwn(WIRES, data.shape) ? WIRES[data.shape] : undefined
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
      <input autoFocus onFocus={(e) => e.target.select()} placeholder={wire?.hint ?? 'Label'} value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })}
        onKeyDown={(e) => {
          if (e.key !== 'Tab' || e.shiftKey || !next) return
          commit(e) // Tab: keep typing the next step
          next()
        }} />
      {/* a component without lines has only its text */}
      {(!wire || wire.lines) && <textarea placeholder={wire?.lines ?? LINES[data.shape] ?? 'Subtitle (optional)'} rows={wire || LINES[data.shape] ? 4 : 1}
        value={v.sub} onChange={(e) => setV({ ...v, sub: e.target.value })} />}
      {!wire && <input placeholder="Tag (optional)" value={v.tag} onChange={(e) => setV({ ...v, tag: e.target.value })} />}
      <button type="submit">OK</button>
    </form>
  )
}

// one line of a component's sub: a leading * marks the current / picked one
const lines = (sub?: string) => (sub ?? '').split('\n').filter((l) => l.trim()).map((l) => ({ on: /^\s*\*/.test(l), text: l.replace(/^\s*\*\s*/, '') }))
const on = (b: boolean, cls: string) => (b ? `${cls} on` : cls)
const Icon = ({ d, w = 12 }: { d: string; w?: number }) => (
  <svg className="w-ico" width={w} height={w} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden><path d={d} /></svg>
)
const CHEVRON = 'M3 4.5l3 3 3-3', LENS = 'M5 1.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7M7.6 7.6L10.5 10.5', CROSS = 'M3 3l6 6M9 3l-6 6'

// what a catalog component looks like; everything is driven by its text, so an agent can write one as JSON too
function WireArt({ data: { shape, label, sub, accent } }: { data: NData }) {
  const items = lines(sub)
  const texts = items.map((it) => it.text)
  switch (shape) {
    case 'window': return <><div className="w-bar"><span className="w-dots" /><span className="w-url">{label}</span></div><div className="w-body" /></>
    case 'mobile': return <><div className="w-status"><span>9:41</span><span>▮▮▮</span></div>{label && <div className="w-title">{label}</div>}<div className="w-body" /></>
    case 'dialog': return <>
      <div className="w-title">{label}<Icon d={CROSS} /></div><div className="w-text w-body">{sub}</div>
      <div className="w-foot"><span className="w-btn">Cancel</span><span className="w-btn on">OK</span></div></>
    case 'card': return <>{label && <div className="w-title">{label}</div>}<div className="w-text">{sub}</div></>
    case 'box': case 'image': case 'video': return <>
      {shape === 'image' && <svg className="w-cross" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        <path d="M0 0L100 100M100 0L0 100" stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke" /></svg>}
      {shape === 'video' && <span className="w-play" />}
      {label && <span className="w-cap">{label}</span>}</>
    case 'navbar': case 'footer': return <>
      <span className={shape === 'navbar' ? 'w-logo' : 'w-small'}>{label}</span><span className="w-grow" />
      {items.map((it, i) => (/^\[.*\]$/.test(it.text)
        ? <span key={i} className="w-btn">{it.text.slice(1, -1)}</span>
        : <span key={i} className={on(it.on, 'w-link')}>{it.text}</span>))}</>
    case 'sidebar': case 'list': case 'radio': return <>
      {label && <div className="w-title">{label}</div>}
      {items.map((it, i) => <div key={i} className={on(it.on, 'w-item')}>{shape === 'radio' && <span className={on(it.on, 'w-dot')} />}{it.text}</div>)}</>
    case 'tabs': return <>{label && <span className="w-small">{label}</span>}{items.map((it, i) => <span key={i} className={on(it.on, 'w-tab')}>{it.text}</span>)}</>
    case 'breadcrumbs': return <>{label.split('/').map((p, i, all) => <span key={i} className={i === all.length - 1 ? 'w-here' : 'w-link'}>{p.trim()}</span>)}</>
    case 'pagination': return <>{label.split(/\s+/).filter(Boolean).map((p, i) => <span key={i} className={on(p.startsWith('*'), 'w-page')}>{p.replace(/^\*/, '')}</span>)}</>
    case 'button': case 'badge': case 'callout': case 'heading': return <span className="w-cap">{label}</span>
    case 'input': case 'textarea': case 'select': return <>
      {label && <span className="w-small">{label}</span>}
      <div className="w-field"><span>{sub}</span>{shape === 'select' && <Icon d={CHEVRON} />}</div></>
    case 'checkbox': return <><span className={on(!!accent, 'w-box')}>{accent && <Icon d="M2.5 6.5l2.5 2.5 4.5-5.5" w={10} />}</span><span>{label}</span></>
    case 'toggle': return <><span className={on(!!accent, 'w-toggle')} /><span>{label}</span></>
    case 'search': return <><Icon d={LENS} /><span>{label}</span></>
    case 'text': return label ? <span className="w-text">{label}</span> : <span className="w-bars"><i /><i /><i /></span>
    case 'avatar': return <><span className="w-face">{label.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()}</span><span>{label}</span></>
    case 'table': {
      const rows = texts.map((r) => r.split('|').map((c) => c.trim()))
      return <>{label && <div className="w-title">{label}</div>}<table><tbody>{rows.map((r, i) => (
        <tr key={i}>{r.map((c, j) => (i ? <td key={j}>{c}</td> : <th key={j}>{c}</th>))}</tr>))}</tbody></table></>
    }
    case 'chart': {
      const ns = (sub ?? '').split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n) && n >= 0).slice(0, 40)
      const max = Math.max(1, ...ns)
      return <>{label && <div className="w-small">{label}</div>}<div className="w-chart">{ns.map((n, i) => <i key={i} style={{ height: `${(n / max) * 100}%` }} />)}</div></>
    }
    case 'alert': return <><Icon d="M6 1.5v6M6 10v.5" /><span>{label}</span></>
    case 'progressbar': {
      const pct = Math.min(100, Math.max(0, parseFloat(label) || 0))
      return <><span className="w-track"><i style={{ width: `${pct}%` }} /></span><span className="w-small">{label}</span></>
    }
    case 'tooltip': return <span className="w-tip">{label}</span>
    default: return null
  }
}

// the side panel of a wireframe: every component as a small live preview, grouped; drag one onto the canvas or click it
const DRAG = 'application/x-specdrop-shape'
function Catalog({ onAdd }: { onAdd: (shape: string) => void }) {
  const [q, setQ] = useState('')
  const match = (k: string) => `${WIRES[k]?.title ?? 'Sticky note'} ${WIRES[k]?.group ?? ''} ${k}`.toLowerCase().includes(q.trim().toLowerCase())
  const groups = CATALOG.map(([g, ks]) => [g, ks.filter(match)] as const).filter(([, ks]) => ks.length)
  return (
    <aside className="wire-catalog" aria-label="Components">
      <input className="field" type="search" placeholder="find a component…" aria-label="Find a component" value={q} onChange={(e) => setQ(e.target.value)} />
      {groups.map(([g, ks]) => (
        <section key={g}>
          <p className="eyebrow">{g.toLowerCase()}</p>
          <div className="wire-tiles">{ks.map((k) => {
            const [w, h] = SIZE[k]
            const title = WIRES[k]?.title ?? 'Sticky note'
            return (
              // not a <button>: Firefox won't start a drag from one
              <div key={k} className="wire-tile" role="button" tabIndex={0} draggable title={`${title}: drag onto the canvas, or click to add`} aria-label={`Add ${title}`}
                onDragStart={(e) => { e.dataTransfer.setData(DRAG, k); e.dataTransfer.effectAllowed = 'copy' }} onClick={() => onAdd(k)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onAdd(k) } }}>
                <span className="wire-thumb" aria-hidden>
                  <span className={`sd-node sd-${k}${WIRES[k] ? ' wire' : ''}`} style={{ width: w, height: h, transform: `scale(${Math.min(1, 84 / w, 44 / h)})` }}>
                    {WIRES[k] ? <WireArt data={{ shape: k, ...DEFAULTS[k] }} /> : <div className="sd-label">{DEFAULTS[k].label}</div>}
                  </span>
                </span>
                <span className="wire-name">{title}</span>
              </div>
            )
          })}</div>
        </section>
      ))}
      {!groups.length && <p className="menu-note">no such component</p>}
    </aside>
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
  const [w, h] = Object.hasOwn(SIZE, shape) ? SIZE[shape] : [160, 56] // not SIZE['constructor']: shapes come from anyone with the link
  return {
    id, type: 'shape', position: { x, y }, width: w, height: h,
    zIndex: BEHIND.includes(shape) ? -1 : 0, data: { shape, ...DEFAULTS[shape] },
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
  const catalog = !!KINDS[kind].catalog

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
        {!catalog && KINDS[kind].shapes.map((s) => <button key={s} onClick={() => add(s)}>+ {s}</button>)}
        {!catalog && <span className="sep" />}
        <button onClick={() => toggle('accent')} title="Highlight selected nodes/edges">Accent</button>
        <button onClick={() => toggle('dashed')} title="Dashed selected edges">Dashed</button>
        <button onClick={editLabel} title="Label the selected arrow (or double-click it)">Label</button>
        <button onClick={straighten} title="Line up selected nodes, or the ends of selected arrows, so arrows run straight">Straighten</button>
        {catalog
          ? <span className="hint">drag components from the left · dbl-click to edit its text (<b>*</b> marks the current item) · <b>Accent</b>: primary, checked, on · drag a dot: arrow · <kbd>Del</kbd> delete</span>
          : <span className="hint">
            dbl-click canvas <b>+{KINDS[kind].def}</b> · <kbd>Tab</kbd> / click dot: add connected · dbl-click edit · drag select · <kbd>Space</kbd>+drag pan · <kbd>Del</kbd> delete
          </span>}
        <span className="grow" />
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
      <div className="sd-body">
      {catalog && <Catalog onAdd={add} />}
      <Spawn.Provider value={spawn}>
      <ReactFlow
        nodes={nodes} edges={edges} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
        onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }}
        onDrop={(e) => {
          const shape = e.dataTransfer.getData(DRAG)
          if (!Object.hasOwn(SIZE, shape)) return
          e.preventDefault()
          addAt(shape, rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }))
        }}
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
