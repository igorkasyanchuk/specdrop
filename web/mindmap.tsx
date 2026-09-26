import { createContext, useContext, useMemo, useRef, useState } from 'react'
import type { Diagram } from './diagram.tsx'
import { DiagramView, DiagramViewer } from './diagram.tsx'
import { InputEditor } from './editor.tsx'
import { ConfirmDialog, Modal, SaveState, useAutosave } from './ui.tsx'
import type { MindNode } from '../server/markdown.ts'

export type { MindNode }
export type Pick = { item: number; node?: string; label: string }
// A brainstorm owner's ticks for "create task": output items (key `12`) and mind map nodes (key `12:nodeId`).
export const Picks = createContext<{ has: (key: string) => boolean; toggle: (key: string, pick: Pick) => void } | null>(null)

const DX = 220, DY = 72
const mean = (ns: number[]) => ns.reduce((a, b) => a + b, 0) / ns.length

// Root in the middle, its branches split to the right and left; a leaf takes the next row, a parent sits between its children.
export function mindmapDiagram(root: MindNode, picked: (id: string) => boolean = () => false): Diagram {
  const nodes: Diagram['nodes'] = [], edges: Diagram['edges'] = []
  const node = (n: MindNode, x: number, y: number) => {
    nodes.push({ id: n.id, shape: x ? 'process' : 'terminal', label: n.label || 'untitled', tag: n.blocks?.length ? '≡' : undefined,
      accent: picked(n.id) || undefined, x, y })
    for (const c of n.children) edges.push({ from: n.id, to: c.id })
  }
  const place = (n: MindNode, depth: number, dir: number, row: { n: number }): number => {
    const y = n.children.length ? mean(n.children.map((c) => place(c, depth + 1, dir, row))) : row.n++ * DY
    node(n, dir * depth * DX, y)
    return y
  }
  const half = Math.ceil(root.children.length / 2)
  const sides = [root.children.slice(0, half), root.children.slice(half)].map((list, i) => {
    const row = { n: 0 }, from = nodes.length
    for (const c of list) place(c, 1, i ? -1 : 1, row)
    return { from, to: nodes.length, rows: row.n }
  })
  const rows = Math.max(1, ...sides.map((s) => s.rows))
  for (const s of sides) for (let i = s.from; i < s.to; i++) nodes[i].y! += ((rows - s.rows) * DY) / 2
  node(root, 0, ((rows - 1) * DY) / 2)
  return { kind: 'mindmap', nodes, edges }
}

const find = (n: MindNode, id: string, path: MindNode[] = []): { node: MindNode; path: MindNode[] } | undefined =>
  n.id === id ? { node: n, path } : n.children.reduce<ReturnType<typeof find>>((hit, c) => hit ?? find(c, id, [...path, n]), undefined)
// a copy of the tree with node `id` replaced by fn's result (null drops it with its branch)
const edit = (n: MindNode, id: string, fn: (n: MindNode) => MindNode | null): MindNode | null =>
  n.id === id ? fn(n) : { ...n, children: n.children.map((c) => edit(c, id, fn)).filter((c) => c !== null) }
const subtree = (n: MindNode): MindNode[] => [n, ...n.children.flatMap(subtree)]

// Output item: the map (click a node to read its notes in a side panel), an outline for keyboards and phones, full screen.
// The owner edits nodes in the panel; every change saves the whole map.
export function MindmapItem({ id, data, url, taskId, owner }: { id: number; data: any; url: string; taskId: string; owner: boolean }) {
  const [root, setRoot] = useState<MindNode>(data.root)
  const [open, setOpen] = useState<string | null>(null)
  const [full, setFull] = useState(false)
  const [fresh, setFresh] = useState<string | null>(null) // a branch just added: its label is selected for typing
  const [focus, setFocus] = useState<string | null>(null) // drilled down: the map shows this node's branch
  const { save, state } = useAutosave(url)
  const picks = useContext(Picks)
  const at = focus ? find(root, focus) : undefined // its node deleted: the whole map again
  const shown = at?.node ?? root
  const diagram = useMemo(() => mindmapDiagram(shown, (n) => !!picks?.has(`${id}:${n}`)), [shown, picks, id])
  const title = String(data.title || root.label || 'mind map')
  const change = (nodeId: string, fn: (n: MindNode) => MindNode | null) => {
    const next = edit(root, nodeId, fn) ?? root
    setRoot(next)
    save({ title: data.title ?? '', root: next })
  }
  const hit = open ? find(root, open) : undefined
  const pickKey = (n: MindNode) => `${id}:${n.id}`
  const openNode = (nodeId: string | null) => { setFresh(null); setOpen(nodeId) }
  const drill = (nodeId: string) => setFocus(nodeId === root.id ? null : nodeId)
  const crumbs = at && (
    <nav className="node-path" aria-label="Mind map path">
      {at.path.map((p) => <button key={p.id} className="linkish" onClick={() => drill(p.id)}>{p.label || 'untitled'}</button>)}
      <span>{shown.label || 'untitled'}</span>
    </nav>
  )
  return (
    <div className="mindmap">
      <div className="mindmap-head">
        <span className="eyebrow">mind map · {title}</span>
        <span className="grow" />
        {owner && state !== 'saved' && <SaveState state={state} />}
        <button onClick={() => setFull(true)}>full screen</button>
      </div>
      {crumbs}
      {/* re-fit when nodes come or go: the inline view can't be panned */}
      <DiagramView key={`${shown.id}:${diagram.nodes.length}`} value={diagram} onNodeClick={openNode} />
      <details className="mindmap-outline">
        <summary>outline</summary>
        <Outline node={root} onOpen={openNode} />
      </details>
      {full && <DiagramViewer value={diagram} title={crumbs || `mind map · ${title}`} onNodeClick={openNode} onClose={() => setFull(false)} />}
      {hit && <NodePanel key={hit.node.id} node={hit.node} path={hit.path} taskId={taskId} owner={owner} fresh={fresh === hit.node.id}
        onOpen={openNode} onClose={() => openNode(null)}
        onDrill={hit.node.children.length && hit.node.id !== shown.id ? () => { drill(hit.node.id); openNode(null) } : undefined}
        picked={!!picks?.has(pickKey(hit.node))} onPick={() => picks?.toggle(pickKey(hit.node), { item: id, node: hit.node.id, label: hit.node.label })}
        onChange={(patch) => change(hit.node.id, (n) => ({ ...n, ...patch }))}
        onAdd={() => {
          const child = { id: crypto.randomUUID().slice(0, 8), label: 'new idea', children: [] }
          change(hit.node.id, (n) => ({ ...n, children: [...n.children, child] }))
          setFresh(child.id)
          setOpen(child.id)
        }}
        onDelete={hit.path.length ? () => {
          // picks in the deleted branch would fail the create
          for (const n of subtree(hit.node)) if (picks?.has(pickKey(n))) picks.toggle(pickKey(n), { item: id, label: '' })
          change(hit.node.id, () => null)
          openNode(hit.path.at(-1)!.id)
        } : undefined} />}
    </div>
  )
}

function Outline({ node, onOpen }: { node: MindNode; onOpen: (id: string) => void }) {
  return (
    <ul>
      <li>
        <button className="linkish" onClick={() => onOpen(node.id)}>{node.label || 'untitled'}</button>{node.blocks?.length ? <span className="muted"> ≡</span> : null}
        {node.children.map((c) => <Outline key={c.id} node={c} onOpen={onOpen} />)}
      </li>
    </ul>
  )
}

// One node: its path, label, notes (blocks, same editor as a spec) and branches. Owners edit, pick it, add or delete branches.
function NodePanel({ node, path, taskId, owner, fresh, picked, onPick, onOpen, onClose, onChange, onAdd, onDelete, onDrill }: {
  node: MindNode; path: MindNode[]; taskId: string; owner: boolean; fresh: boolean; picked: boolean; onPick: () => void; onOpen: (id: string) => void
  onClose: () => void; onChange: (patch: Partial<MindNode>) => void; onAdd: () => void; onDelete?: () => void; onDrill?: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const select = useRef(fresh) // once: a later click in the label places the cursor
  const branches = subtree(node).length - 1
  return (
    <Modal className="side-panel" label={`Mind map node: ${node.label}`} onClose={onClose}>
      <div className="side-panel-head">
        {!!path.length && <nav className="node-path">{path.map((p) => (
          <button key={p.id} className="linkish" onClick={() => onOpen(p.id)}>{p.label || 'untitled'}</button>
        ))}</nav>}
        <button className="x" aria-label="Close" title="Close (Esc)" onClick={onClose}>×</button>
      </div>
      {owner
        ? <input className="title-input" aria-label="Node label" placeholder="untitled" value={node.label} autoFocus={fresh}
            onFocus={(e) => { if (select.current) e.target.select(); select.current = false }} onChange={(e) => onChange({ label: e.target.value })} />
        : <h2>{node.label || 'untitled'}</h2>}
      {owner && (
        <div className="row-actions">
          <label className="check"><input type="checkbox" checked={picked} onChange={onPick} /> pick for a task</label>
          <button onClick={onAdd}>+ branch</button>
          {onDelete && <button onClick={() => (branches || node.blocks?.length ? setConfirm(true) : onDelete())}>delete</button>}
        </div>
      )}
      <p className="eyebrow section-label">notes</p>
      {owner || node.blocks?.length
        ? <div className="editor-wrap"><InputEditor taskId={taskId} initial={node.blocks ?? []} editable={owner} onChange={(blocks) => onChange({ blocks: blocks as MindNode['blocks'] })} /></div>
        : <p className="muted">no notes</p>}
      {!!node.children.length && <>
        <p className="eyebrow section-label">branches</p>
        <ul className="node-branches">{node.children.map((c) => (
          <li key={c.id}><button className="linkish" onClick={() => onOpen(c.id)}>{c.label || 'untitled'}</button></li>
        ))}</ul>
        {onDrill && <button onClick={onDrill} title="Show only this node and its branches in the map">drill down: map this branch</button>}
      </>}
      {confirm && onDelete && <ConfirmDialog title={`delete “${node.label || 'untitled'}”?`} action="delete"
        body={branches ? `Its notes and ${branches} branch${branches === 1 ? '' : 'es'} below it go too.` : 'Its notes go too.'}
        onConfirm={onDelete} onClose={() => setConfirm(false)} />}
    </Modal>
  )
}
