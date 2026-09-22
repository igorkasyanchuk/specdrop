import { useState } from 'react'
import type { ReactNode } from 'react'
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

type Props = { taskId: string; initial: unknown[]; editable: boolean; onChange: (blocks: unknown[]) => void }

export function InputEditor({ taskId, initial, editable, onChange }: Props) {
  const editor = useCreateBlockNote({
    schema,
    initialContent: initial.length ? (initial as any) : undefined,
    uploadFile: async (file) => (await upload(taskId, file)).url,
  })
  return (
    <BlockNoteView editor={editor} editable={editable} slashMenu={false} onChange={() => onChange(editor.document)}>
      <SuggestionMenuController triggerCharacter="/"
        getItems={async (q) => filterSuggestionItems([...getDefaultReactSlashMenuItems(editor), ...diagramItems(editor)], q)} />
    </BlockNoteView>
  )
}
