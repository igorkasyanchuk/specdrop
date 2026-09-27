import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as RPointerEvent } from 'react'

type Tool = 'pen' | 'line' | 'arrow' | 'rect' | 'ellipse' | 'text'
// p: pen = polyline x,y,x,y…; line/arrow/rect/ellipse = x1,y1,x2,y2; text = x,y. c: palette key (CSS var name).
export type Stroke = { t: Tool; c: string; w: number; p: number[]; text?: string }
// bg: a photo (an upload's URL) under the shapes; the canvas then takes its aspect ratio
export type Sketch = { w: number; h: number; shapes: Stroke[]; bg?: string }

export const emptySketch = (): Sketch => ({ w: 1200, h: 700, shapes: [] })
// a photo is only ever this site's upload: another host's image would taint the PNG export and be fetched by share viewers
type Canvas = { w: number; h: number; bg?: string }
const photoOf = (v: Canvas) => (typeof v.bg === 'string' && v.bg.startsWith('/files/') ? v.bg : undefined)
type Box = { x: number; y: number; w: number; h: number }
const union = (a: Box | null, b: Box): Box => {
  if (!a) return b
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}
// what a preview and the PNG show: the shapes, and the whole photo when there is one
const frame = (v: Canvas, shapes: Stroke[]) => (photoOf(v) ? union(bounds(shapes), { x: 0, y: 0, w: v.w, h: v.h }) : bounds(shapes))

const TOOLS: [Tool | 'eraser', string][] = [
  ['pen', 'Pen'], ['line', 'Line'], ['arrow', 'Arrow'], ['rect', 'Box'], ['ellipse', 'Ellipse'], ['text', 'Text'], ['eraser', 'Eraser'],
]
const COLORS = ['ink', 'accent', 'link', 'ok', 'bad']
const WIDTHS = [2, 4, 8]
const fontSize = (w: number) => 12 + w * 3

function smooth(p: number[]) {
  if (p.length < 4) return `M${p[0]} ${p[1]} l0.01 0`
  let d = `M${p[0]} ${p[1]}`
  for (let i = 2; i < p.length - 2; i += 2) d += ` Q${p[i]} ${p[i + 1]} ${(p[i] + p[i + 2]) / 2} ${(p[i + 1] + p[i + 3]) / 2}`
  return `${d} L${p[p.length - 2]} ${p[p.length - 1]}`
}

function ShapeEl({ s, style }: { s: Stroke; style: CSSProperties }) {
  const [x1, y1, x2, y2] = s.p
  switch (s.t) {
    case 'pen': return <path d={smooth(s.p)} style={style} />
    case 'line': return <line x1={x1} y1={y1} x2={x2} y2={y2} style={style} />
    case 'arrow': {
      const a = Math.atan2(y2 - y1, x2 - x1), l = 10 + s.w * 2
      const head = (d: number) => `${x2 - l * Math.cos(a + d)} ${y2 - l * Math.sin(a + d)}`
      return <path d={`M${x1} ${y1} L${x2} ${y2} M${head(0.45)} L${x2} ${y2} L${head(-0.45)}`} style={style} />
    }
    case 'rect': return <rect x={Math.min(x1, x2)} y={Math.min(y1, y2)} width={Math.abs(x2 - x1)} height={Math.abs(y2 - y1)} rx={4} style={style} />
    case 'ellipse': return <ellipse cx={(x1 + x2) / 2} cy={(y1 + y2) / 2} rx={Math.abs(x2 - x1) / 2} ry={Math.abs(y2 - y1) / 2} style={style} />
    case 'text': return <text x={x1} y={y1} style={{ ...style, fill: style.stroke, stroke: 'none', fontSize: fontSize(s.w), fontFamily: 'var(--mono)' }}>{s.text}</text>
  }
}

const look = (s: Stroke): CSSProperties => ({
  stroke: `var(--${s.c})`, strokeWidth: s.w, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round',
})

function bounds(shapes: Stroke[], pad = 24) {
  const xs: number[] = [], ys: number[] = []
  for (const s of shapes) {
    for (let i = 0; i < s.p.length; i += 2) { xs.push(s.p[i]); ys.push(s.p[i + 1]) }
    if (s.t === 'text') { xs.push(s.p[0] + (s.text?.length ?? 0) * fontSize(s.w) * 0.62); ys.push(s.p[1] - fontSize(s.w)) }
  }
  if (!xs.length) return null
  const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad
  return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y }
}

const Photo = ({ v }: { v: Canvas }) => {
  const url = photoOf(v)
  return url ? <image className="sk-photo" href={url} width={v.w} height={v.h} preserveAspectRatio="xMidYMid meet" /> : null
}

export function SketchView({ value }: { value: Sketch }) {
  const b = frame(value, value.shapes ?? []) ?? { x: 0, y: 0, w: value.w, h: value.h }
  return (
    <svg className="sk-view" viewBox={`${b.x} ${b.y} ${b.w} ${b.h}`} style={{ maxHeight: Math.min(520, b.h) }}>
      <Photo v={value} />
      {(value.shapes ?? []).map((s, i) => <ShapeEl key={i} s={s} style={look(s)} />)}
    </svg>
  )
}

// Standalone SVG can't see page CSS vars/fonts: copy computed styles inline, crop to content, rasterize at 2x.
// A photo goes onto the canvas first, straight from its (same-origin) URL: an SVG loaded as an image can't fetch it.
async function exportPng(svg: SVGSVGElement, v: Sketch): Promise<Blob | null> {
  const b = frame(v, v.shapes)
  if (!b) return null
  const clone = svg.cloneNode(true) as SVGSVGElement
  clone.querySelectorAll('.sk-paper, .sk-photo').forEach((n) => n.remove())
  const src = [...svg.querySelectorAll<SVGElement>('.sk-shape > *')], dst = [...clone.querySelectorAll<SVGElement>('.sk-shape > *')]
  src.forEach((el, i) => {
    const cs = getComputedStyle(el)
    for (const k of ['stroke', 'fill', 'stroke-width', 'font-size', 'font-family'] as const) dst[i].style.setProperty(k, cs.getPropertyValue(k))
  })
  clone.setAttribute('viewBox', `${b.x} ${b.y} ${b.w} ${b.h}`)
  clone.setAttribute('width', String(b.w * 2))
  clone.setAttribute('height', String(b.h * 2))
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' }))
  try {
    const canvas = Object.assign(document.createElement('canvas'), { width: b.w * 2, height: b.h * 2 })
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--paper').trim() || '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const photo = photoOf(v)
    if (photo) {
      const img = new Image()
      img.src = photo
      // a photo that won't load (its file gone): the drawing still goes out
      await img.decode().then(() => {
        // meet: the whole photo, centered in its box, like the editor shows it
        const k = Math.min(v.w / img.naturalWidth, v.h / img.naturalHeight), w = img.naturalWidth * k, h = img.naturalHeight * k
        ctx.drawImage(img, ((v.w - w) / 2 - b.x) * 2, ((v.h - h) / 2 - b.y) * 2, w * 2, h * 2)
      }, () => {})
    }
    const img = new Image()
    img.src = url
    await img.decode()
    ctx.drawImage(img, 0, 0)
    return await new Promise((r) => canvas.toBlob(r, 'image/png'))
  } finally {
    URL.revokeObjectURL(url)
  }
}

// upload: stores a file with the task and returns its URL (a photo to draw over); none, no photo button
type EditorProps = { value: Sketch; onSave: (s: Sketch, png: Blob | null) => Promise<void>; onCancel: () => void; upload?: (f: File) => Promise<string> }
const CANVAS_W = 1200, CANVAS_MAX_H = 2400

export function SketchEditor({ value, onSave, onCancel, upload }: EditorProps) {
  const [shapes, setShapes] = useState<Stroke[]>(value.shapes ?? [])
  // the canvas: its size and the photo under it
  const [canvas, setCanvas] = useState<Canvas>(() => ({ w: value.w, h: value.h, bg: photoOf(value) }))
  const [photoError, setPhotoError] = useState('')
  const [loading, setLoading] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const [history, setHistory] = useState<Stroke[][]>([])
  const [tool, setTool] = useState<Tool | 'eraser'>('pen')
  const [color, setColor] = useState('ink')
  const [width, setWidth] = useState(4)
  const [draft, setDraft] = useState<Stroke | null>(null)
  const [typing, setTyping] = useState<{ x: number; y: number; left: number; top: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const svg = useRef<SVGSVGElement>(null)

  const commit = (next: Stroke[]) => { setHistory((h) => [...h, shapes]); setShapes(next) }
  const undo = () => {
    if (!history.length) return
    setShapes(history[history.length - 1])
    setHistory(history.slice(0, -1))
  }
  const erase = (i: number) => commit(shapes.filter((_, j) => j !== i))

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as Element).closest('input, textarea')) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); undo() }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  const pt = (e: RPointerEvent) => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse())
    return [Math.round(p.x), Math.round(p.y)]
  }
  const down = (e: RPointerEvent<SVGSVGElement>) => {
    if (tool === 'eraser' || e.button !== 0) return
    const [x, y] = pt(e)
    if (tool === 'text') { e.preventDefault(); setTyping({ x, y, left: e.clientX, top: e.clientY }); return }
    e.currentTarget.setPointerCapture(e.pointerId)
    setDraft({ t: tool, c: color, w: width, p: tool === 'pen' ? [x, y] : [x, y, x, y] })
  }
  const move = (e: RPointerEvent) => {
    if (!draft) return
    const [x, y] = pt(e)
    const p = draft.p
    if (draft.t !== 'pen') setDraft({ ...draft, p: [p[0], p[1], x, y] })
    else if (Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) > 2) setDraft({ ...draft, p: [...p, x, y] })
  }
  const up = () => {
    if (!draft) return
    const [x1, y1] = draft.p, [x2, y2] = draft.p.slice(-2)
    if (draft.t === 'pen' || Math.hypot(x2 - x1, y2 - y1) > 3) commit([...shapes, draft])
    setDraft(null)
  }
  const placeText = (text: string) => {
    if (typing && text.trim()) commit([...shapes, { t: 'text', c: color, w: width, p: [typing.x, typing.y], text: text.trim() }])
    setTyping(null)
  }
  const save = async () => {
    setBusy(true)
    const next: Sketch = { ...value, w: canvas.w, h: canvas.h, bg: canvas.bg, shapes }
    if (!next.bg) delete next.bg
    try { await onSave(next, await exportPng(svg.current!, next).catch(() => null)) } finally { setBusy(false) }
  }
  // a photo to draw over: uploaded with the task; the canvas takes its aspect ratio (the shapes stay where they are)
  const setPhoto = async (file?: File) => {
    if (!upload || !file?.type.startsWith('image/')) return
    setLoading(true)
    setPhotoError('')
    try {
      const img = new Image()
      const local = URL.createObjectURL(file)
      img.src = local
      await img.decode().finally(() => URL.revokeObjectURL(local))
      const url = await upload(file)
      // a tall screenshot gets a narrower canvas: the 2x PNG must stay within browser canvas limits (Safari: 16 Mpx)
      const h = (CANVAS_W * img.naturalHeight) / img.naturalWidth, k = Math.min(1, CANVAS_MAX_H / h)
      setCanvas({ w: Math.max(1, Math.round(CANVAS_W * k)), h: Math.max(1, Math.round(h * k)), bg: url })
    } catch (e) {
      setPhotoError(`photo failed: ${(e as Error).message || 'not an image'}`)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="sd-modal">
      <div className="sd-toolbar">
        <span className="eyebrow">Sketch</span>
        {TOOLS.map(([t, label]) => <button key={t} className={tool === t ? 'on' : ''} onClick={() => setTool(t)}>{label}</button>)}
        <span className="sep" />
        {COLORS.map((c) => <button key={c} className={`sk-swatch${color === c ? ' on' : ''}`} style={{ color: `var(--${c})` }} onClick={() => setColor(c)} title={c}>●</button>)}
        <span className="sep" />
        {WIDTHS.map((w) => <button key={w} className={width === w ? 'on' : ''} onClick={() => setWidth(w)} title={`Stroke ${w}px`}>{'━'.repeat(WIDTHS.indexOf(w) + 1)}</button>)}
        <span className="sep" />
        <button onClick={undo} disabled={!history.length} title="Undo (⌘Z)">Undo</button>
        <button onClick={() => commit([])} disabled={!shapes.length}>Clear</button>
        {upload && <>
          <span className="sep" />
          <button onClick={() => picker.current?.click()} disabled={loading} title="Upload a photo or screenshot and draw over it (or drop one on the canvas)">
            {loading ? 'Uploading…' : canvas.bg ? 'Change photo' : 'Photo'}</button>
          {canvas.bg && <button onClick={() => setCanvas({ ...canvas, bg: undefined })} title="Keep the drawing, drop the photo under it">Remove photo</button>}
          <input ref={picker} type="file" accept="image/*" hidden aria-label="Photo to draw over"
            onChange={(e) => { void setPhoto(e.target.files?.[0]); e.target.value = '' }} />
          {photoError && <span className="error">{photoError}</span>}
        </>}
        <span className="grow" />
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
      <div className={`sk-stage tool-${tool}`}
        onDragOver={(e) => { if (upload && e.dataTransfer.types.includes('Files')) e.preventDefault() }}
        onDrop={(e) => { if (!upload) return; e.preventDefault(); void setPhoto(e.dataTransfer.files[0]) }}>
        <svg ref={svg} viewBox={`0 0 ${canvas.w} ${canvas.h}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <rect className="sk-paper" width={canvas.w} height={canvas.h} />
          <Photo v={canvas} />
          {shapes.map((s, i) => (
            <g key={i} className="sk-shape"
              onPointerDown={tool === 'eraser' ? () => erase(i) : undefined}
              onPointerEnter={tool === 'eraser' ? (e) => { if (e.buttons) erase(i) } : undefined}>
              <ShapeEl s={s} style={look(s)} />
              {tool === 'eraser' && <ShapeEl s={s} style={{ ...look(s), stroke: 'transparent', strokeWidth: 18 }} />}
            </g>
          ))}
          {draft && <g className="sk-shape"><ShapeEl s={draft} style={look(draft)} /></g>}
        </svg>
        {typing && (
          <input className="sk-text" autoFocus style={{ left: typing.left, top: typing.top - fontSize(width), color: `var(--${color})`, fontSize: fontSize(width) }}
            onBlur={(e) => placeText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') setTyping(null)
            }} />
        )}
      </div>
    </div>
  )
}
