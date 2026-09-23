import { useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BlockNoteSchema, defaultBlockSpecs, filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from '@blocknote/core'
import { createReactBlockSpec, useCreateBlockNote, SuggestionMenuController, getDefaultReactSlashMenuItems } from '@blocknote/react'
import { BlockNoteView } from '@blocknote/mantine'
import '@blocknote/mantine/style.css'
import { DiagramEditor, DiagramView, KINDS } from './diagram.tsx'
import type { Diagram } from './diagram.tsx'
import { SketchEditor, SketchView, emptySketch } from './sketch.tsx'
import type { Sketch } from './sketch.tsx'
import { upload } from './api.ts'

// Blocks just inserted from the slash menu open their editor right away (not on later page loads).
const openOnMount = new Set<string>()

type ModalEditor<T> = (p: { value: T; onSave: (v: T, png: Blob | null) => Promise<void>; onCancel: () => void }) => ReactNode

// Diagram and sketch blocks: JSON in `data`, a PNG for agents in `png`, preview inline, edit in a fullscreen modal.
function modalBlock<T>(type: 'diagram' | 'sketch', o: {
  empty: (kind: string) => T; isEmpty: (v: T) => boolean; title: (v: T) => string
  View: (p: { value: T }) => ReactNode; Editor: ModalEditor<T>
}) {
  return createReactBlockSpec(
    { type, propSchema: { kind: { default: 'flowchart' }, data: { default: '' }, png: { default: '' } }, content: 'none' },
    {
      render: ({ block, editor }) => {
        const value = (() => { try { return JSON.parse(block.props.data) as T } catch { return o.empty(block.props.kind) } })()
        const [open, setOpen] = useState(() => openOnMount.has(block.id))
        const close = () => { openOnMount.delete(block.id); setOpen(false) }
        return (
          <div className="sd-block" contentEditable={false}>
            <div className="sd-block-head">
              <span className="eyebrow">{o.title(value)}</span>
              {editor.isEditable && <button onClick={() => setOpen(true)}>Edit</button>}
            </div>
            {o.isEmpty(value) ? <div className="sd-empty">Empty — click Edit</div> : <o.View value={value} />}
            {open && createPortal(
              <o.Editor value={value} onCancel={close} onSave={async (next, png) => {
                let url = '' // drop the old image rather than hand agents a stale one
                // ponytail: previous PNG stays on disk; counts toward task quota until the task is deleted
                if (png) {
                  const r = await editor.uploadFile!(new File([png], `${type}.png`, { type: 'image/png' }))
                  url = typeof r === 'string' ? r : r.url
                }
                editor.updateBlock(block, { props: { data: JSON.stringify(next), png: url } })
                close()
              }} />,
              document.body,
            )}
          </div>
        )
      },
    },
  )
}

const DiagramBlock = modalBlock<Diagram>('diagram', {
  empty: (kind) => ({ kind, nodes: [], edges: [] }),
  isEmpty: (d) => !d.nodes?.length,
  title: (d) => `${KINDS[d.kind]?.title ?? d.kind} diagram`,
  View: DiagramView,
  Editor: DiagramEditor,
})

const SketchBlock = modalBlock<Sketch>('sketch', {
  empty: emptySketch,
  isEmpty: (s) => !s.shapes?.length,
  title: () => 'Sketch',
  View: SketchView,
  Editor: SketchEditor,
})

const schema = BlockNoteSchema.create({ blockSpecs: { ...defaultBlockSpecs, diagram: DiagramBlock(), sketch: SketchBlock() } })
type Editor = typeof schema.BlockNoteEditor

const diagramItems = (editor: Editor) => Object.entries(KINDS).map(([kind, k]) => ({
  title: `${k.title} diagram`,
  subtext: 'Boxes and arrows',
  aliases: ['diagram', 'draw', kind],
  group: 'Diagrams',
  icon: <span className="slash-icon">◇</span>,
  onItemClick: () => { openOnMount.add(insertOrUpdateBlockForSlashMenu(editor, { type: 'diagram', props: { kind } }).id) },
})).concat({
  title: 'Sketch',
  subtext: 'Freehand drawing, shapes, text',
  aliases: ['sketch', 'draw', 'freehand', 'drawing', 'paint'],
  group: 'Diagrams',
  icon: <span className="slash-icon">✎</span>,
  onItemClick: () => { openOnMount.add(insertOrUpdateBlockForSlashMenu(editor, { type: 'sketch' }).id) },
})

// Files on the clipboard / in a drop become uploaded blocks. BlockNote only does this when nothing else is there,
// but Finder copies add the filename as text and browsers add an <img> tag, which then win over the file.
// Rich text that carries its own picture (Excel, Docs) keeps pasting as text.
export function droppedFiles(dt: DataTransfer | null): File[] {
  const files = [...(dt?.files ?? [])]
  const html = dt?.getData('text/html')
  const richText = html && new DOMParser().parseFromString(html, 'text/html').body.textContent?.trim()
  return richText ? [] : files
}

const blockType = (mime: string) => (['image', 'video', 'audio'].find((t) => mime.startsWith(`${t}/`)) ?? 'file') as 'image' | 'video' | 'audio' | 'file'

async function insertFiles(editor: Editor, files: File[], at: { id: string }, placement: 'before' | 'after' = 'after') {
  let ref: { id: string; content?: unknown } = editor.getBlock(at.id)!
  for (const file of files) {
    const partial = { type: blockType(file.type), props: { name: file.name } }
    const empty = Array.isArray(ref.content) && !ref.content.length
    const block = empty ? editor.updateBlock(ref, partial) : editor.insertBlocks([partial], ref, placement)[0]
    ref = block
    placement = 'after'
    try {
      editor.updateBlock(block, { props: { url: String(await editor.uploadFile!(file, block.id)) } })
    } catch (e) {
      editor.updateBlock(block, { type: 'paragraph', content: `⚠ upload failed: ${file.name} — ${(e as Error).message}` })
    }
  }
}

type Props = { taskId: string; initial: unknown[]; editable: boolean; onChange: (blocks: unknown[]) => void }

export function InputEditor({ taskId, initial, editable, onChange }: Props) {
  const editor = useCreateBlockNote({
    schema,
    initialContent: initial.length ? (initial as any) : undefined,
    uploadFile: async (file) => (await upload(taskId, file)).url,
    pasteHandler: ({ event, editor, defaultPasteHandler }) => {
      const files = droppedFiles(event.clipboardData)
      if (!files.length) return defaultPasteHandler()
      void insertFiles(editor as Editor, files, editor.getTextCursorPosition().block)
      return true
    },
  })
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const files = editable ? droppedFiles(e.dataTransfer) : []
    const target = (e.target as Element).closest?.('[data-id]')
    const at = target && editor.getBlock(target.getAttribute('data-id')!)
    if (!files.length || !at) return
    e.preventDefault()
    e.stopPropagation()
    const r = target.getBoundingClientRect()
    void insertFiles(editor, files, at, e.clientY < (r.top + r.bottom) / 2 ? 'before' : 'after')
  }
  return (
    <div onDropCapture={onDrop}>
    <BlockNoteView editor={editor} editable={editable} slashMenu={false} onChange={() => onChange(editor.document)}>
      <SuggestionMenuController triggerCharacter="/"
        getItems={async (q) => filterSuggestionItems([...getDefaultReactSlashMenuItems(editor), ...diagramItems(editor)], q)} />
    </BlockNoteView>
    </div>
  )
}
