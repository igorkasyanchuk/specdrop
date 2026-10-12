import { useEffect, useRef, useState } from 'react'
import type { DragEvent, KeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs, filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from '@blocknote/core'
import { createReactBlockSpec, createReactInlineContentSpec, useCreateBlockNote, SuggestionMenuController, getDefaultReactSlashMenuItems } from '@blocknote/react'
import { BlockNoteView } from '@blocknote/mantine'
import '@blocknote/mantine/style.css'
import { DiagramEditor, DiagramView, KINDS } from './diagram.tsx'
import type { Diagram } from './diagram.tsx'
import { SketchEditor, SketchView, emptySketch } from './sketch.tsx'
import type { Sketch } from './sketch.tsx'
import { api, upload } from './api.ts'
import { ConfirmDialog, LANG, Modal, Popover, SPEECH_ERRORS, useColorScheme } from './ui.tsx'

// Blocks just inserted from the slash menu open their editor right away (not on later page loads).
const openOnMount = new Set<string>()

type ModalEditor<T> = (p: { value: T; onSave: (v: T, png: Blob | null) => Promise<void>; onCancel: () => void; upload: (f: File) => Promise<string> }) => ReactNode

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
        const [deleting, setDeleting] = useState(false)
        const close = () => { openOnMount.delete(block.id); setOpen(false) }
        const upload = async (f: File) => { const r = await editor.uploadFile!(f); return typeof r === 'string' ? r : r.url }
        return (
          <div className="sd-block" contentEditable={false}>
            <div className="sd-block-head">
              <span className="eyebrow">{o.title(value)}</span>
              {editor.isEditable && <span className="row-actions">
                <button onClick={() => setOpen(true)}>Edit</button>
                <button onClick={() => setDeleting(true)} title={`Delete this ${type}`}>Delete</button>
              </span>}
            </div>
            {o.isEmpty(value) ? <div className="sd-empty">{editor.isEditable ? 'Empty — click Edit' : 'Empty'}</div> : <o.View value={value} />}
            {open && createPortal(
              <o.Editor value={value} onCancel={close} upload={upload} onSave={async (next, png) => {
                // drop the old image rather than hand agents a stale one
                // ponytail: previous PNG stays on disk; counts toward task quota until the task is deleted
                const url = png ? await upload(new File([png], `${type}.png`, { type: 'image/png' })) : ''
                editor.updateBlock(block, { props: { data: JSON.stringify(next), png: url } })
                close()
              }} />,
              document.body,
            )}
            {deleting && createPortal(
              <ConfirmDialog title={`Delete this ${type}?`} body={`It goes from the spec${o.isEmpty(value) ? '' : ', with everything drawn on it'}.`} action="delete"
                onConfirm={() => { editor.removeBlocks([block]) }} onClose={() => setDeleting(false)} />,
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
  isEmpty: (s) => !s.shapes?.length && !s.bg,
  title: () => 'Sketch',
  View: SketchView,
  Editor: SketchEditor,
})

// @task: a link to another of your tasks; agents get it as a Markdown link they can read for context.
// ponytail: the title is copied when mentioned, so a later rename of that task doesn't show here
const Mention = createReactInlineContentSpec(
  { type: 'mention', propSchema: { id: { default: '' }, title: { default: '' } }, content: 'none' },
  // new tab: a click in the editor must not leave the page being edited
  { render: ({ inlineContent: { props } }) => <a className="mention" href={`/t/${props.id}`} target="_blank" rel="noopener noreferrer">@{props.title || 'Untitled task'}</a> },
)

const schema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, diagram: DiagramBlock(), sketch: SketchBlock() },
  inlineContentSpecs: { ...defaultInlineContentSpecs, mention: Mention },
})
type Editor = typeof schema.BlockNoteEditor

async function mentionItems(editor: Editor, taskId: string, q: string) {
  const found = await api<{ id: string; title: string; sub: string | null; type: string }[]>(`/api/search?q=${encodeURIComponent(q)}`).catch(() => [])
  return found.filter((t) => t.type === 'task' && t.id !== taskId).map((t) => ({
    title: t.title || 'Untitled task',
    subtext: t.sub ?? undefined,
    onItemClick: () => editor.insertInlineContent([{ type: 'mention', props: { id: t.id, title: t.title } }, ' ']),
  }))
}

const diagramItems = (editor: Editor) => Object.entries(KINDS).map(([kind, k]) => ({
  title: `${k.title} diagram`,
  subtext: 'Boxes and arrows',
  aliases: ['diagram', 'draw', kind, ...(k.aliases ?? [])],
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

// /snippet: pick templates marked as snippets and insert their blocks at the cursor (an empty line is replaced)
const snippetItem = (open: () => void) => ({
  title: 'Snippet',
  subtext: 'Insert blocks from your snippet templates',
  aliases: ['snippet', 'snippets', 'template', 'insert'],
  group: 'Snippets',
  icon: <span className="slash-icon">⧉</span>,
  onItemClick: open,
})

function SnippetDialog({ onInsert, onClose }: { onInsert: (ids: string[]) => Promise<void>; onClose: () => void }) {
  const [list, setList] = useState<{ id: string; title: string }[] | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api<{ id: string; title: string; snippet?: number }[]>('/api/templates').then((ts) => setList(ts.filter((t) => t.snippet)), () => setList([]))
  }, [])
  const ids = list?.filter((t) => picked.includes(t.id)).map((t) => t.id) ?? [] // in list order
  const insert = async () => {
    setBusy(true)
    try { await onInsert(ids); onClose() } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  return (
    <Modal className="confirm snippets" label="Insert snippets" onClose={onClose}>
      <p className="confirm-title plain">insert snippets</p>
      {list === null ? <p className="menu-note">loading…</p> : !list.length
        ? <p className="confirm-body">No snippets yet: open a template and tick <b>snippet</b> to offer it here. <a href="/templates">templates →</a></p>
        : <div className="choices">{list.map((t) => (
          <label key={t.id} className="check">
            <input type="checkbox" checked={picked.includes(t.id)}
              onChange={(e) => setPicked(e.target.checked ? [...picked, t.id] : picked.filter((x) => x !== t.id))} />
            {t.title || 'Untitled template'}
          </label>
        ))}</div>}
      {error && <p className="error">{error}</p>}
      <div className="confirm-actions">
        <button onClick={onClose}>cancel</button>
        <button className="primary" disabled={!ids.length || busy} onClick={insert}>{busy ? 'inserting…' : ids.length > 1 ? `insert ${ids.length}` : 'insert'}</button>
      </div>
    </Modal>
  )
}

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

// Voice → text at the cursor, phrase by phrase as the browser recognizes it (a new paragraph at the end when the editor
// isn't focused). Web Speech API (Chrome, Edge, Safari); hidden where missing (Firefox).
// A microphone picked under ⚙ goes to recognition as a track (Chrome 135+); other browsers ignore it and use the system default.
// Browsers end recognition on their own after a silence: it restarts until stop. When the cloud service is out of reach
// ('network': Brave, Arc, offline) Chrome 139+ can recognize on the device; that choice is remembered.
// ponytail: no server-side fallback; a browser without either service can't dictate
const MIC = 'specdrop:mic'
const LOCAL = 'specdrop:speech-local'
const LANGS = ['en-US', 'en-GB', 'uk-UA', 'pl-PL', 'de-DE', 'fr-FR', 'es-ES', 'it-IT', 'pt-BR', 'nl-NL', 'cs-CZ', 'tr-TR', 'ja-JP', 'zh-CN']
const names = new Intl.DisplayNames(['en'], { type: 'language' })
const langName = (l: string) => { try { return names.of(l) ?? l } catch { return l } }
const WHY = SPEECH_ERRORS
// the session can't recover by itself: stop instead of restarting
const FATAL = ['not-allowed', 'service-not-allowed', 'audio-capture', 'network', 'language-not-supported']
const saved = (k: string) => { try { return localStorage.getItem(k) ?? '' } catch { return '' } }
const store = (k: string, v: string) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k) } catch {} }
const CAPTURE: Record<string, string> = {
  NotAllowedError: WHY['not-allowed'],
  NotFoundError: WHY['audio-capture'],
  NotReadableError: 'the microphone is busy in another app or unavailable',
}

function Dictate({ editor }: { editor: Editor }) {
  const [heard, setHeard] = useState<string | null>(null) // words not final yet; null = not listening
  const [audio, setAudio] = useState(false) // the browser reports the mic is open
  const [error, setError] = useState('')
  const [offline, setOffline] = useState<'' | 'downloadable' | 'downloading' | 'ready'>('') // on-device speech can be installed
  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [mic, setMic] = useState(() => saved(MIC))
  const [lang, setLang] = useState(() => saved(LANG))
  const [local, setLocal] = useState(() => !!saved(LOCAL)) // recognize on this device
  const rec = useRef<any>(null)
  const pending = useRef('')
  const touched = useRef(false) // the user has placed a cursor; a blur (e.g. opening ⚙) keeps it
  const atEnd = useRef(false) // this session starts a new paragraph at the end, made with the first words
  const stream = useRef<MediaStream | null>(null)
  const alive = useRef(true) // the permission prompt can take a while: no start after unmount
  const lastWords = useRef(0) // restarts stop after a minute without words, so a forgotten mic closes
  const [asking, setAsking] = useState(false)
  const release = () => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null }
  // labels only show once microphone access was granted
  const listMics = () => navigator.mediaDevices?.enumerateDevices()
    .then((ds) => setMics(ds.filter((d) => d.kind === 'audioinput' && d.label && !['default', 'communications'].includes(d.deviceId))), () => {})
  useEffect(() => editor.onSelectionChange(() => { touched.current = true }), [editor])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; if (rec.current) { rec.current.onend = null; rec.current.abort() } release() } // unmounted (locked, left): drop the rest
  }, [])
  const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition
  if (!Recognition) return null
  const language = lang || navigator.language
  const pick = (id: string) => { setMic(id); store(MIC, id) }
  const goLocal = (on: boolean) => { setLocal(on); store(LOCAL, on ? '1' : '') }
  const put = (text: string) => {
    text = text.trim()
    if (!text) return
    const paragraphAfter = (b: { id: string }) => editor.setTextCursorPosition(editor.insertBlocks([{ type: 'paragraph' }], b, 'after')[0], 'end')
    if (atEnd.current) {
      atEnd.current = false
      const last = editor.document.at(-1)!
      if (last.type === 'paragraph' && Array.isArray(last.content) && !last.content.length) editor.setTextCursorPosition(last, 'end')
      else paragraphAfter(last)
    } else if ('node' in editor.prosemirrorState.selection) paragraphAfter(editor.getTextCursorPosition().block) // a whole block is selected: don't replace it
    const { doc, selection } = editor.prosemirrorState
    const gap = (s: string) => (s && !/\s/.test(s) ? ' ' : '')
    editor.insertInlineContent(gap(doc.textBetween(Math.max(0, selection.from - 1), selection.from)) + text +
      gap(doc.textBetween(selection.to, Math.min(doc.content.size, selection.to + 1))))
  }
  const finish = () => {
    put(pending.current)
    pending.current = ''
    rec.current = null
    release()
    setHeard(null)
    setAudio(false)
  }
  const onDevice = (): Promise<string> =>
    (async () => (await Recognition.available?.({ langs: [language], processLocally: true })) ?? 'unavailable')().catch(() => 'unavailable')
  // one recognition session; a new one follows whenever the browser ends it by itself
  const listen = (track?: MediaStreamTrack) => {
    const r = new Recognition()
    Object.assign(r, { lang: language, continuous: true, interimResults: true })
    if (saved(LOCAL)) r.processLocally = true
    let failed = ''
    const since = Date.now()
    r.onaudiostart = () => setAudio(true)
    r.onresult = (e: any) => {
      lastWords.current = Date.now()
      setError('')
      let rest = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) put(e.results[i][0].transcript)
        else rest += e.results[i][0].transcript
      }
      pending.current = rest
      setHeard(rest.trim())
    }
    r.onerror = (e: any) => {
      if (e.error === 'aborted') return
      failed = e.error
      setError(WHY[e.error] ?? `voice input failed: ${e.error}`)
    }
    const mine = () => alive.current && rec.current === r
    r.onend = async () => {
      put(pending.current)
      pending.current = ''
      setHeard('')
      // cloud out of reach, or this language isn't installed on the device yet
      const local = !!saved(LOCAL)
      if ((failed === 'network' && !local) || (failed === 'language-not-supported' && local)) {
        const state = await onDevice()
        if (state === 'available' && !local && mine()) { goLocal(true); setError(''); return listen(track) }
        if (state === 'downloadable' || state === 'downloading') setOffline('downloadable')
      }
      if (!mine()) return
      const quiet = Date.now() - lastWords.current >= 60_000
      // a failure within a second would restart forever
      if (!FATAL.includes(failed) && Date.now() - since > 1000 && !quiet) return listen(track)
      finish()
      if (quiet && !FATAL.includes(failed)) setError('stopped after a minute without words')
    }
    rec.current = r
    try {
      try { r.start(track) } catch { r.start() } // browsers that reject the track argument
    } catch (e) {
      finish()
      setError(`voice input failed: ${(e as Error).message}`)
    }
  }
  const start = async () => {
    setError('')
    setOffline('')
    let track: MediaStreamTrack | undefined
    // only a picked mic needs its own stream; the default one is opened by recognition itself
    if (mic && navigator.mediaDevices?.getUserMedia) {
      setAsking(true)
      try {
        stream.current = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: mic } } })
        track = stream.current.getAudioTracks()[0]
      } catch (e) {
        const name = (e as Error).name
        const gone = name === 'OverconstrainedError' || name === 'NotFoundError'
        if (gone) pick('')
        return setError(gone ? 'that microphone is gone: using the default next time' : CAPTURE[name] ?? `microphone failed: ${name}`)
      } finally {
        setAsking(false)
      }
      if (!alive.current) return release()
    }
    atEnd.current = !touched.current && !editor.isFocused()
    if (!atEnd.current) editor.focus()
    pending.current = ''
    lastWords.current = Date.now()
    setHeard('')
    listen(track)
  }
  // stop at once: words still being recognized go in as heard (waiting for the browser's own end can hang with a track)
  const stop = () => {
    const r = rec.current
    r.onend = r.onresult = null // nothing may land after the button says stopped
    r.abort()
    finish()
  }
  // the download needs a click (user activation); after it, dictation runs on this device
  const install = async () => {
    setOffline('downloading')
    const ok = await (async () => Recognition.install?.({ langs: [language], processLocally: true }))().catch(() => false)
    setOffline(ok ? 'ready' : 'downloadable')
    if (ok) { goLocal(true); setError('') }
  }
  const listening = heard !== null
  return (
    <div className="dictate">
      <button className={listening ? 'on' : ''} aria-pressed={listening} title="Speak; the text goes in at the cursor (⌘⇧D)" disabled={asking}
        aria-keyshortcuts="Meta+Shift+D Control+Shift+D"
        onMouseDown={(e) => e.preventDefault()} // keep the editor's cursor
        onClick={() => (listening ? stop() : start())}>{listening ? '■ stop' : asking ? '● allow the mic…' : '● dictate'}</button>
      {!listening && (
        <Popover label="⚙" title="Dictation settings" className="mic-menu" onToggle={(open) => { if (open) listMics() }}>
          <label className="menu-row">microphone
            <select aria-label="Microphone" value={mic} onChange={(e) => pick(e.target.value)}>
              <option value="">default</option>
              {mic && !mics.some((d) => d.deviceId === mic) && <option value={mic}>saved microphone</option>}
              {mics.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
            </select>
          </label>
          <label className="menu-row">language
            <select aria-label="Language" value={lang} onChange={(e) => { setLang(e.target.value); store(LANG, e.target.value) }}>
              <option value="">browser ({navigator.language})</option>
              {LANGS.map((l) => <option key={l} value={l}>{langName(l)}</option>)}
            </select>
          </label>
          {local && <p className="menu-row">speech runs on this device
            <button onClick={() => goLocal(false)} title="Use the browser's online speech service again">use online</button></p>}
          <p className="menu-note">{mics.length ? 'Not heard? Also check the mic in the address bar (site settings) and in system sound settings.' : 'Dictate once and allow the mic to list your devices here.'}</p>
        </Popover>
      )}
      {listening && <span className="hint">{heard || (audio ? 'listening…' : 'starting the mic…')}</span>}
      {error && <span className="error">{error}</span>}
      {offline === 'ready' ? <span className="hint">offline speech is ready: press dictate</span>
        : offline && <button onClick={install} disabled={offline === 'downloading'}>{offline === 'downloading' ? 'downloading…' : 'download offline speech'}</button>}
    </div>
  )
}

// Chrome's own ↑/↓ skips a checklist item (its checkbox isn't editable): next to one, move the caret a line ourselves
function checklistArrows(editor: Editor, e: KeyboardEvent) {
  const up = e.key === 'ArrowUp'
  const view = editor.prosemirrorView
  // keys from the diagram / sketch editors and dialogs reach here too: React events bubble out of portals
  if (!up && e.key !== 'ArrowDown' || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing
    || !view.dom.contains(e.target as Node) || document.querySelector('.bn-suggestion-menu, .bn-grid-suggestion-menu')) return
  const { empty, head } = view.state.selection
  if (!empty || !view.endOfTextblock(up ? 'up' : 'down')) return
  // the block above / below, so a diagram or image between two lines is left to the browser; a collapsed toggle's children don't count
  const blocks = [...view.dom.querySelectorAll<HTMLElement>('.bn-block-content')].filter((b) => b.getClientRects().length)
  const at = view.domAtPos(head).node
  // the caret's own line, not a table cell's: a table's rows are left to the browser
  const here = (at instanceof Element ? at : at.parentElement)?.closest('.bn-inline-content')?.parentElement
  const next = here?.matches('.bn-block-content') ? blocks[blocks.indexOf(here) + (up ? -1 : 1)] : undefined
  const to = next?.querySelector<HTMLElement>(':scope > .bn-inline-content')
  if (!here || !next || !to || ![here, next].some((el) => el.dataset.contentType === 'checkListItem')) return
  to.scrollIntoView({ block: 'nearest' }) // posAtCoords finds nothing off screen
  const caret = view.coordsAtPos(head), r = to.getBoundingClientRect()
  const pos = view.posAtCoords({ left: Math.min(Math.max(caret.left, r.left + 1), r.right - 1), top: up ? r.bottom - 4 : r.top + 4 })
  if (!pos) return
  e.preventDefault()
  const { node, offset } = view.domAtPos(pos.pos)
  getSelection()?.collapse(node, offset)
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
  const [snippetsAt, setSnippetsAt] = useState<{ id: string } | null>(null) // /snippet: the block the cursor was in
  const insertSnippets = async (ids: string[]) => {
    const { blocks } = await api<{ blocks: any[] }>(`/api/tasks/${taskId}/snippets`, { method: 'POST', body: { ids } })
    const at = snippetsAt && editor.getBlock(snippetsAt.id)
    if (!blocks.length) return
    if (!at) editor.insertBlocks(blocks, editor.document.at(-1)!, 'after')
    else if (at.type === 'paragraph' && Array.isArray(at.content) && !at.content.length) editor.replaceBlocks([at], blocks)
    else editor.insertBlocks(blocks, at, 'after')
  }
  // BlockNote also fires onChange on remount (e.g. unlocking): only real edits may save, or a stale tab re-saves old text
  const last = useRef<string>(undefined)
  last.current ??= JSON.stringify(editor.document)
  const changed = () => {
    const doc = JSON.stringify(editor.document)
    if (doc !== last.current) { last.current = doc; onChange(editor.document) }
  }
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
    <div onDropCapture={onDrop} onKeyDownCapture={(e) => checklistArrows(editor, e)}>
    <BlockNoteView editor={editor} editable={editable} theme={useColorScheme()} slashMenu={false} onChange={changed}>
      <SuggestionMenuController triggerCharacter="/"
        getItems={async (q) => filterSuggestionItems([...getDefaultReactSlashMenuItems(editor), ...diagramItems(editor),
          snippetItem(() => setSnippetsAt(editor.getTextCursorPosition().block))], q)} />
      <SuggestionMenuController triggerCharacter="@" getItems={(q) => mentionItems(editor, taskId, q)} />
    </BlockNoteView>
    {editable && <Dictate editor={editor} />}
    {snippetsAt && <SnippetDialog onInsert={insertSnippets} onClose={() => setSnippetsAt(null)} />}
    </div>
  )
}
