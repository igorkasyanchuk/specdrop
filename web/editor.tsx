import { useState } from 'react'
import { createPortal } from 'react-dom'
import { BlockNoteSchema, defaultBlockSpecs, filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from '@blocknote/core'
import { createReactBlockSpec, useCreateBlockNote, SuggestionMenuController, getDefaultReactSlashMenuItems } from '@blocknote/react'
import { BlockNoteView } from '@blocknote/mantine'
import '@blocknote/mantine/style.css'
import { DiagramEditor, DiagramView, KINDS } from './diagram.tsx'
import type { Diagram } from './diagram.tsx'
import { upload } from './api.ts'

// Blocks just inserted from the slash menu open the diagram editor right away (not on later page loads).
const openOnMount = new Set<string>()

const DiagramBlock = createReactBlockSpec(
  {
    type: 'diagram',
    propSchema: { kind: { default: 'flowchart' }, data: { default: '' }, png: { default: '' } },
    content: 'none',
  },
  {
    render: ({ block, editor }) => {
      const parsed = (() => { try { return JSON.parse(block.props.data) as Diagram } catch { return null } })()
      const d: Diagram = parsed ?? { kind: block.props.kind, nodes: [], edges: [] }
      const [open, setOpen] = useState(() => openOnMount.has(block.id))
      const close = () => { openOnMount.delete(block.id); setOpen(false) }
      return (
        <div className="sd-block" contentEditable={false}>
          <div className="sd-block-head">
            <span className="eyebrow">{KINDS[d.kind]?.title ?? d.kind} diagram</span>
            {editor.isEditable && <button onClick={() => setOpen(true)}>Edit</button>}
          </div>
          {d.nodes.length ? <DiagramView value={d} /> : <div className="sd-empty">Empty diagram</div>}
          {open && createPortal(
            <DiagramEditor value={d} onCancel={close} onSave={async (next, png) => {
              let url = '' // drop the old image rather than hand agents a stale one
              // ponytail: previous PNG stays on disk; counts toward task quota until the task is deleted
              if (png) {
                const r = await editor.uploadFile!(new File([png], 'diagram.png', { type: 'image/png' }))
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

const schema = BlockNoteSchema.create({ blockSpecs: { ...defaultBlockSpecs, diagram: DiagramBlock() } })
type Editor = typeof schema.BlockNoteEditor

const diagramItems = (editor: Editor) => Object.entries(KINDS).map(([kind, k]) => ({
  title: `${k.title} diagram`,
  subtext: 'Boxes and arrows',
  aliases: ['diagram', 'draw', kind],
  group: 'Diagrams',
  icon: <span className="slash-icon">◇</span>,
  onItemClick: () => { openOnMount.add(insertOrUpdateBlockForSlashMenu(editor, { type: 'diagram', props: { kind } }).id) },
}))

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
