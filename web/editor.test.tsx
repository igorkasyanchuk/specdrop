import { describe, expect, test, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { InputEditor, droppedFiles } from './editor.tsx'

vi.mock('html-to-image', () => ({ toPng: vi.fn(async () => 'data:image/png;base64,AA==') }))

const diagram = { kind: 'flowchart', nodes: [{ id: 'a', shape: 'process', label: 'Alpha', x: 0, y: 0 }], edges: [] }
const blocks = [
  { id: 'p', type: 'paragraph', content: 'hello' },
  { id: 'd', type: 'diagram', props: { kind: 'flowchart', data: JSON.stringify(diagram) } },
  { id: 'u', type: 'diagram', props: { kind: 'bpmn', data: '' } },
  { id: 's', type: 'sketch', props: { data: 'not json' } },
]

async function setup(initial: unknown[] = blocks, editable = true) {
  const onChange = vi.fn()
  const r = render(<InputEditor taskId="t1" editable={editable} onChange={onChange} initial={initial} />)
  await act(async () => {})
  const block = (id: string) => r.container.querySelector<HTMLElement>(`.bn-block[data-id="${id}"]`)!
  const doc = () => onChange.mock.calls.at(-1)![0] as any[]
  return { ...r, onChange, block, doc }
}
const click = async (el: Element) => act(async () => { fireEvent.click(el) })
const button = (name: string) => screen.getByRole('button', { name })

describe('InputEditor', () => {
  test('previews diagram and sketch blocks, tolerating bad data', async () => {
    const { block } = await setup()
    expect(block('d').querySelector('.eyebrow')!.textContent).toBe('Flowchart diagram')
    expect(block('d').textContent).toContain('Alpha')
    expect(block('u').textContent).toContain('bpmn diagram')
    expect(block('u').textContent).toContain('Empty — click Edit')
    expect(block('s').textContent).toContain('Sketch')
    expect(block('s').textContent).toContain('Empty — click Edit')
    expect(document.querySelector('.sd-modal')).toBeNull()
  })

  test('toggling editable (lock/unlock) does not report a change', async () => {
    const { rerender, onChange } = await setup(blocks, false)
    rerender(<InputEditor taskId="t1" editable onChange={onChange} initial={blocks} />)
    await act(async () => {})
    rerender(<InputEditor taskId="t1" editable={false} onChange={onChange} initial={blocks} />)
    await act(async () => {})
    expect(onChange).not.toHaveBeenCalled()
  })

  test('read-only hides Edit (and doesn’t ask to click it); empty input gets a blank document', async () => {
    const a = await setup(blocks, false)
    expect(a.container.querySelector('.sd-block-head button')).toBeNull()
    expect(a.block('s').querySelector('.sd-empty')!.textContent).toBe('Empty')
    a.unmount()
    const b = await setup([])
    expect(b.container.querySelector('.bn-block')).toBeTruthy()
  })

  test('saving a diagram uploads its PNG and stores both', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (u) =>
      String(u).startsWith('data:') ? new Response('png') : Response.json({ url: '/files/t1/x/diagram.png' }))
    const { block, doc } = await setup()
    await click(block('d').querySelector('button')!)
    expect(document.querySelector('.sd-modal')).toBeTruthy()
    await click(button('+ decision'))
    await click(button('Save'))
    expect(document.querySelector('.sd-modal')).toBeNull()
    const [url, init] = fetch.mock.calls.at(-1)!
    expect(url).toBe('/api/tasks/t1/files')
    expect(((init!.body as FormData).get('file') as File).name).toBe('diagram.png')
    const saved = doc().find((b) => b.id === 'd')
    expect(saved.props.png).toBe('/files/t1/x/diagram.png')
    expect(JSON.parse(saved.props.data).nodes.map((n: any) => n.shape)).toEqual(['process', 'decision'])
  })

  test('saving an empty sketch drops the old image; cancel keeps the block', async () => {
    const { block, doc } = await setup([{ id: 's', type: 'sketch', props: { data: '', png: '/files/t1/old.png' } }])
    await click(block('s').querySelector('button')!)
    await click(button('Cancel'))
    expect(document.querySelector('.sd-modal')).toBeNull()
    await click(block('s').querySelector('button')!)
    await click(button('Save'))
    expect(doc()[0].props).toMatchObject({ png: '', data: JSON.stringify({ w: 1200, h: 700, shapes: [] }) })
  })

  test('Delete removes a sketch or diagram block after asking; cancel keeps it', async () => {
    const { block, doc } = await setup()
    const del = (id: string) => [...block(id).querySelectorAll('button')].find((b) => b.textContent === 'Delete')!
    await click(del('s'))
    screen.getByText('Delete this sketch?')
    await click(button('cancel'))
    expect(block('s')).toBeTruthy()
    await click(del('s'))
    await click(button('delete'))
    expect(doc().map((b) => b.id)).not.toContain('s')
    await click(del('d'))
    screen.getByText('Delete this diagram?')
    screen.getByText('It goes from the spec, with everything drawn on it.')
    await click(button('delete'))
    expect(doc().map((b) => b.type)).not.toContain('sketch')
    expect(doc().filter((b) => b.type === 'diagram')).toHaveLength(1)
  })

  const typeChar = async (container: Element, ch: string) => {
    const view = (container.querySelector('.ProseMirror') as any).editor.view
    await act(async () => {
      view.focus()
      const { from, to } = view.state.selection
      view.someProp('handleTextInput', (f: any) => f(view, from, to, ch, () => view.state.tr.insertText(ch, from, to)))
    })
    await act(async () => {})
  }

  test('@ links another task: searched, inserted as a mention, rendered as a link', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([
      { id: 't1', title: 'This one', sub: 'P', type: 'task' },
      { id: 't2', title: 'Login bug', sub: 'Alpha', type: 'task' },
      { id: 't3', title: '', sub: null, type: 'task' },
      { id: 'tp', title: 'Tpl', sub: null, type: 'template' },
      { id: 'p1', title: 'Proj', sub: '', type: 'project' },
    ]))
    const { container, doc, unmount } = await setup([{ id: 'p', type: 'paragraph', content: 'x' }])
    await typeChar(container, '@')
    await act(async () => {})
    expect(String(fetch.mock.calls.at(-1)![0])).toBe('/api/search?q=')
    expect(screen.queryByText('This one')).toBeNull() // not itself
    expect(screen.queryByText('Tpl')).toBeNull()
    screen.getByText('Untitled task')
    await click(screen.getByText('Login bug'))
    expect(doc()[0].content[0]).toMatchObject({ type: 'mention', props: { id: 't2', title: 'Login bug' } })
    unmount()
    await setup([{ id: 'p', type: 'paragraph', content: [{ type: 'mention', props: { id: 't2', title: '' } }] }], false)
    expect(screen.getByText('@Untitled task').getAttribute('href')).toBe('/t/t2')
  })

  test('slash menu inserts diagram and sketch blocks with their editor open', async () => {
    const { container, doc } = await setup([{ id: 'p', type: 'paragraph', content: 'x' }])
    const slash = () => typeChar(container, '/')
    await slash()
    expect(screen.getByText('Heading 1')).toBeTruthy() // default items stay
    await click(screen.getByText('State machine diagram'))
    expect(document.querySelector('.sd-modal .eyebrow')!.textContent).toBe('State machine')
    await click(button('Cancel'))
    expect(doc().some((b) => b.type === 'diagram' && b.props.kind === 'state')).toBe(true)

    // screen flow: listed with the others, and found by its aliases too
    await slash()
    for (const ch of 'wirefr') await typeChar(container, ch)
    await click(screen.getByText('Screen flow diagram'))
    expect(document.querySelector('.sd-modal .eyebrow')!.textContent).toBe('Screen flow')
    expect([...document.querySelectorAll('.sd-toolbar button')].map((b) => b.textContent)).toEqual(expect.arrayContaining(['+ screen', '+ phone', '+ action']))
    await click(button('Cancel'))
    expect(doc().some((b) => b.type === 'diagram' && b.props.kind === 'screenflow')).toBe(true)

    await slash()
    await click(screen.getByText('Sketch'))
    expect(document.querySelector('.sd-modal .eyebrow')!.textContent).toBe('Sketch')
    await click(button('Cancel'))
    expect(doc().some((b) => b.type === 'sketch')).toBe(true)
  })

  describe('/snippet', () => {
    const snippetBlocks = [{ type: 'paragraph', content: 'from snippet', children: [] }, { type: 'heading', content: 'second', children: [] }]
    const mockApi = (post: () => Response = () => Response.json({ blocks: snippetBlocks })) => vi.spyOn(globalThis, 'fetch').mockImplementation(async (u) =>
      String(u) === '/api/templates'
        ? Response.json([{ id: 's1', title: 'Checklist', snippet: 1 }, { id: 'n1', title: 'Plain template', snippet: 0 }, { id: 's2', title: '', snippet: 1 }])
        : post())
    const text = (b: any) => b.content.map((c: any) => c.text).join('')
    const openPicker = async (container: Element) => {
      await typeChar(container, '/')
      await click(screen.getByText('Snippet'))
      await act(async () => {})
      return document.querySelector('dialog.snippets') as HTMLDialogElement
    }

    test('picks snippet templates and inserts their blocks after the line, in list order', async () => {
      const fetch = mockApi()
      const { container, doc } = await setup([{ id: 'p', type: 'paragraph', content: 'x' }])
      const dlg = await openPicker(container)
      expect(dlg.open).toBe(true)
      expect(screen.queryByText('Plain template')).toBeNull() // only templates marked as snippets
      expect((button('insert') as HTMLButtonElement).disabled).toBe(true)
      fireEvent.click(screen.getByLabelText('Untitled template'))
      fireEvent.click(screen.getByLabelText('Checklist'))
      await click(button('insert 2'))
      const [url, init] = fetch.mock.calls.at(-1)!
      expect(url).toBe('/api/tasks/t1/snippets')
      expect(JSON.parse(String(init!.body))).toEqual({ ids: ['s1', 's2'] })
      expect(document.querySelector('dialog.snippets')).toBeNull()
      expect(doc().map((b) => [b.type, text(b)]).slice(0, 3)).toEqual([['paragraph', 'x'], ['paragraph', 'from snippet'], ['heading', 'second']])
    })

    test('an empty line is replaced; unticking, errors and cancel', async () => {
      mockApi(() => Response.json({ error: 'Snippet not found' }, { status: 404 }))
      const { container, doc } = await setup([{ id: 'p', type: 'paragraph', content: [] }])
      await openPicker(container)
      fireEvent.click(screen.getByLabelText('Checklist'))
      fireEvent.click(screen.getByLabelText('Checklist'))
      expect((button('insert') as HTMLButtonElement).disabled).toBe(true)
      fireEvent.click(screen.getByLabelText('Checklist'))
      await click(button('insert'))
      screen.getByText('Snippet not found')
      await click(button('cancel'))
      expect(document.querySelector('dialog.snippets')).toBeNull()

      vi.mocked(fetch).mockRestore()
      mockApi()
      await openPicker(container)
      fireEvent.click(screen.getByLabelText('Checklist'))
      await click(button('insert'))
      expect(doc().map((b) => text(b)).slice(0, 2)).toEqual(['from snippet', 'second'])
    })

    test('no snippets yet: says how to make one; Esc closes; an empty snippet inserts nothing', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))
      const { container, unmount } = await setup([{ id: 'p', type: 'paragraph', content: 'x' }])
      const dlg = await openPicker(container)
      screen.getByText(/No snippets yet/)
      fireEvent(dlg, new Event('cancel', { cancelable: true }))
      expect(document.querySelector('dialog.snippets')).toBeNull()
      unmount()

      vi.mocked(fetch).mockRestore()
      mockApi(() => Response.json({ blocks: [] }))
      const { container: c2, onChange } = await setup([{ id: 'q', type: 'paragraph', content: 'y' }])
      await openPicker(c2)
      fireEvent.click(screen.getByLabelText('Checklist'))
      const edits = onChange.mock.calls.length
      await click(button('insert'))
      expect(onChange.mock.calls.length).toBe(edits)
    })
  })
})

// jsdom has no DataTransfer; the handlers only read files, types and getData.
const transfer = (files: File[], data: Record<string, string> = {}) =>
  ({ files, types: [...Object.keys(data), ...(files.length ? ['Files'] : [])], getData: (t: string) => data[t] ?? '' }) as unknown as DataTransfer
const png = new File(['png'], 'shot.png', { type: 'image/png' })
const pdf = new File(['%PDF'], 'spec.pdf', { type: 'application/pdf' })

describe('pasting and dropping files', () => {
  // what ProseMirror's own paste/drop fallbacks touch in jsdom
  globalThis.ClipboardEvent ??= class extends Event {} as any
  document.elementFromPoint ??= () => null
  test('droppedFiles: files win unless the clipboard also has real rich text', () => {
    expect(droppedFiles(null)).toEqual([])
    expect(droppedFiles(transfer([png], { 'text/plain': 'shot.png' }))).toEqual([png])
    expect(droppedFiles(transfer([png], { 'text/html': '<meta charset="utf-8"><img src="x">' }))).toEqual([png])
    expect(droppedFiles(transfer([png], { 'text/html': '<table><tr><td>A1</td></tr></table>' }))).toEqual([])
  })

  const uploads = () => vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u, init) =>
    Response.json({ url: `/files/t1/x/${((init!.body as FormData).get('file') as File).name}` }))
  const paste = async (el: Element, dt: DataTransfer) => act(async () => {
    const e = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'clipboardData', { value: dt })
    el.dispatchEvent(e)
  })
  const drop = async (el: Element, dt: DataTransfer, clientY = 0) => act(async () => {
    const e = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperties(e, { dataTransfer: { value: dt }, clientY: { value: clientY } })
    el.dispatchEvent(e)
  })

  test('pasted files become uploaded image/file blocks; the first fills an empty paragraph', async () => {
    uploads()
    const { container, doc } = await setup([{ id: 'e', type: 'paragraph', content: '' }])
    await paste(container.querySelector('.ProseMirror')!, transfer([png, pdf], { 'text/plain': 'shot.png' }))
    expect(doc().map((b) => [b.type, b.props.name, b.props.url])).toEqual([
      ['image', 'shot.png', '/files/t1/x/shot.png'],
      ['file', 'spec.pdf', '/files/t1/x/spec.pdf'],
    ])
  })

  test('pastes without files go to the default handler', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    const { container } = await setup([{ id: 'p', type: 'paragraph', content: 'x' }])
    await paste(container.querySelector('.ProseMirror')!, transfer([], { 'text/plain': 'plain' }))
    expect(fetch).not.toHaveBeenCalled()
  })

  test('a failed upload leaves a visible note instead of an empty block', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: 'Task storage quota exceeded' }, { status: 413 }))
    const { container, doc } = await setup([{ id: 'p', type: 'paragraph', content: 'x' }])
    await paste(container.querySelector('.ProseMirror')!, transfer([pdf]))
    await act(async () => {})
    expect(doc()[1].type).toBe('paragraph')
    expect(doc()[1].content[0].text).toBe('⚠ upload failed: spec.pdf — Task storage quota exceeded')
  })

  test('dropped files land before or after the block under the pointer', async () => {
    uploads()
    const { block, doc } = await setup([{ id: 'a', type: 'paragraph', content: 'a' }, { id: 'b', type: 'paragraph', content: 'b' }])
    vi.spyOn(block('b'), 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 120 } as DOMRect)
    await drop(block('b'), transfer([pdf]), 105)
    await drop(block('b'), transfer([png]), 115)
    expect(doc().map((x) => x.props.name ?? x.content[0].text)).toEqual(['a', 'spec.pdf', 'b', 'shot.png'])
  })

  test('drops are ignored when read-only, without files, or outside a block', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    const ro = await setup([{ id: 'a', type: 'paragraph', content: 'a' }], false)
    await drop(ro.block('a'), transfer([pdf]))
    ro.unmount()
    const { block, container } = await setup([{ id: 'a', type: 'paragraph', content: 'a' }])
    await drop(block('a'), transfer([], { 'text/plain': 'x' }))
    await drop(container.firstElementChild!, transfer([pdf]))
    expect(fetch).not.toHaveBeenCalled()
  })

  // SpeechRecognition results: a list of alternatives, flagged final once the phrase is settled
  const said = (resultIndex: number, ...phrases: [string, boolean][]) =>
    ({ resultIndex, results: phrases.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) })
  const texts = (doc: any[]) => doc.map((b) => b.content.map((c: any) => c.text).join(''))

  test('dictation types each phrase as it is recognized; stop keeps the words still coming in', async () => {
    let rec: any
    const abort = vi.fn()
    vi.stubGlobal('webkitSpeechRecognition', class { start() { rec = this } stop() {} abort = abort })
    const { doc, onChange, unmount } = await setup([{ id: 'a', type: 'paragraph', content: 'first' }])
    await click(button('● dictate'))
    await click(button('■ stop'))
    expect(onChange).not.toHaveBeenCalled() // nothing said: no stray empty paragraph
    await click(button('● dictate'))
    expect(rec.continuous).toBe(true)
    screen.getByText('starting the mic…')
    await act(async () => rec.onaudiostart())
    screen.getByText('listening…')
    expect(screen.queryByTitle('Dictation settings')).toBeNull() // no picker while listening
    await act(async () => rec.onresult(said(0, ['hello', true])))
    expect(texts(doc())).toEqual(['first', 'hello']) // not focused: a new paragraph at the end
    await act(async () => rec.onresult(said(1, ['hello', true], [' big world', false])))
    screen.getByText('big world')
    expect(texts(doc())).toEqual(['first', 'hello'])
    await click(button('■ stop'))
    expect(abort).toHaveBeenCalledTimes(2)
    expect(texts(doc())).toEqual(['first', 'hello big world'])
    screen.getByText('● dictate')
    await click(button('● dictate'))
    await act(async () => { rec.onerror({ error: 'not-allowed' }); rec.onend() })
    screen.getByText(/microphone access was blocked/)
    screen.getByText('● dictate')
    await click(button('● dictate'))
    await act(async () => rec.onerror({ error: 'network' }))
    screen.getByText(/can't reach a speech service/)
    await act(async () => rec.onerror({ error: 'bad-grammar' }))
    screen.getByText('voice input failed: bad-grammar')
    await act(async () => rec.onerror({ error: 'aborted' }))
    screen.getByText('voice input failed: bad-grammar')
    const before = texts(doc())
    await act(async () => rec.onresult(said(0, ['dropped', false])))
    unmount()
    expect(abort).toHaveBeenCalledTimes(3)
    expect(rec.onend).toBeNull() // aborting on unmount must not insert 'dropped' into a locked editor
    expect(texts(doc())).toEqual(before)
    vi.unstubAllGlobals()
  })

  test('dictation: phrases go in at the cursor with spaces around them', async () => {
    let rec: any
    vi.stubGlobal('SpeechRecognition', class { start() { rec = this } stop() {} abort() {} })
    const { container, doc, unmount } = await setup([{ id: 'a', type: 'paragraph', content: 'a' }, { id: 'b', type: 'paragraph', content: 'b' }])
    await act(async () => { container.querySelector<HTMLElement>('.ProseMirror')!.focus() }) // cursor at the start
    await click(button('● dictate'))
    await act(async () => rec.onresult(said(0, ['one', true])))
    await act(async () => rec.onresult(said(1, ['one', true], ['two', true])))
    await act(async () => rec.onend())
    expect(texts(doc())).toEqual(['one two a', 'b'])
    screen.getByText('● dictate')
    await act(async () => { container.querySelector<HTMLElement>('.ProseMirror')!.blur() }) // e.g. opening ⚙
    await click(button('● dictate'))
    await act(async () => rec.onresult(said(0, ['three', true])))
    await act(async () => rec.onend())
    expect(texts(doc())).toEqual(['one two three a', 'b']) // the cursor was kept
    unmount()
    vi.unstubAllGlobals()
  })

  test('dictation: a microphone picked under ⚙ goes to recognition as a track; capture errors explain themselves', async () => {
    let rec: any, arg: any
    vi.stubGlobal('SpeechRecognition', class { start(t: any) { rec = this; arg = t } stop() {} abort() {} })
    const track = { stop: vi.fn() }
    const getUserMedia = vi.fn(async (_: unknown) => ({ getAudioTracks: () => [track], getTracks: () => [track] }))
    let devices: { kind: string; deviceId: string; label: string }[] = [{ kind: 'audioinput', deviceId: 'm1', label: '' }] // no labels before access
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, enumerateDevices: async () => devices } })
    const fail = (name: string) => getUserMedia.mockRejectedValueOnce(Object.assign(new Error(name), { name }))
    const mic = () => screen.getByLabelText<HTMLSelectElement>('Microphone')
    const cog = () => act(async () => { fireEvent.click(screen.getByTitle('Dictation settings')) })
    const { unmount } = await setup([{ id: 'a', type: 'paragraph', content: 'x' }])
    expect(screen.queryByLabelText('Microphone')).toBeNull() // folded under ⚙
    await cog()
    expect([...mic().options].map((o) => o.textContent)).toEqual(['default'])
    screen.getByText(/allow the mic to list/)
    await click(button('● dictate')) // default mic: recognition opens it itself
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(arg).toBeUndefined()
    await click(button('■ stop'))
    devices = [
      { kind: 'audioinput', deviceId: 'default', label: 'Default' },
      { kind: 'audioinput', deviceId: 'm1', label: 'MacBook Mic' },
      { kind: 'audioinput', deviceId: 'm2', label: 'USB Mic' },
      { kind: 'videoinput', deviceId: 'c1', label: 'Cam' },
    ]
    await cog()
    expect([...mic().options].map((o) => o.textContent)).toEqual(['default', 'MacBook Mic', 'USB Mic'])
    screen.getByText(/site settings/)
    fireEvent.change(mic(), { target: { value: 'm2' } })
    expect(localStorage.getItem('specdrop:mic')).toBe('m2')
    await click(button('● dictate'))
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: { deviceId: { exact: 'm2' } } })
    expect(arg).toBe(track)
    await click(button('■ stop'))
    expect(track.stop).toHaveBeenCalled()
    fail('OverconstrainedError') // unplugged
    await click(button('● dictate'))
    screen.getByText(/that microphone is gone/)
    await cog()
    expect(mic().value).toBe('')
    localStorage.setItem('specdrop:mic', 'gone-id')
    const saved = await setup([{ id: 'a', type: 'paragraph', content: 'x' }])
    await act(async () => { fireEvent.click(saved.getAllByTitle('Dictation settings').at(-1)!) })
    expect((saved.getAllByLabelText('Microphone').at(-1) as HTMLSelectElement).selectedOptions[0].textContent).toBe('saved microphone')
    saved.unmount()
    for (const [name, text] of [['NotAllowedError', /microphone access was blocked/], ['NotReadableError', /busy in another app/], ['AbortError', /^microphone failed: AbortError$/]] as const) {
      fireEvent.change(mic(), { target: { value: 'm1' } })
      fail(name)
      await click(button('● dictate'))
      screen.getByText(text)
    }
    // a slow permission prompt: a second click is ignored, and unmounting before it resolves frees the mic
    let grant!: (s: any) => void
    getUserMedia.mockImplementationOnce(() => new Promise((r) => { grant = r }))
    await click(button('● dictate'))
    expect(button('● allow the mic…')).toHaveProperty('disabled', true)
    await click(button('● allow the mic…'))
    expect(getUserMedia).toHaveBeenCalledTimes(6)
    track.stop.mockClear()
    rec = null
    unmount()
    await act(async () => grant({ getAudioTracks: () => [track], getTracks: () => [track] }))
    expect(track.stop).toHaveBeenCalled()
    expect(rec).toBeNull()
    vi.stubGlobal('SpeechRecognition', class { start(t: any) { if (t) throw new TypeError('no tracks'); rec = this } stop() {} abort() {} })
    const retry = await setup([{ id: 'a', type: 'paragraph', content: 'x' }])
    await click(button('● dictate'))
    expect(rec).not.toBeNull() // retried without the track
    await click(button('■ stop'))
    retry.unmount()
    vi.stubGlobal('SpeechRecognition', class { start() { throw new Error('already started') } abort() {} })
    await setup([{ id: 'a', type: 'paragraph', content: 'x' }])
    await click(button('● dictate'))
    screen.getByText('voice input failed: already started')
    screen.getByText('● dictate')
    delete (navigator as any).mediaDevices
    localStorage.clear()
    vi.unstubAllGlobals()
  })

  test('dictation keeps listening through silences; unreachable cloud speech falls back to this device', async () => {
    let rec: any, now = 0
    const recs: any[] = []
    const available = vi.fn(async (_: unknown) => 'available')
    const install = vi.fn(async (_: unknown) => true)
    vi.stubGlobal('SpeechRecognition', Object.assign(class { start() { rec = this; recs.push(this) } stop() {} abort() {} }, { available, install }))
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const { doc, unmount } = await setup([{ id: 'a', type: 'paragraph' }])
    await click(button('● dictate'))
    expect(rec.lang).toBe(navigator.language)
    expect(rec.processLocally).toBeUndefined()
    await act(async () => rec.onresult(said(0, ['one', false])))
    now += 8000 // the browser gives up after a silence
    await act(async () => { rec.onerror({ error: 'no-speech' }); rec.onend() })
    expect(recs).toHaveLength(2) // …and a new session takes over
    screen.getByText(/heard nothing yet/)
    screen.getByText('■ stop')
    await act(async () => rec.onresult(said(0, ['two', true])))
    expect(screen.queryByText(/heard nothing yet/)).toBeNull()
    expect(texts(doc())).toEqual(['one two'])
    await act(async () => rec.onend()) // ended right away: no restart loop
    expect(recs).toHaveLength(2)
    screen.getByText('● dictate')
    await click(button('● dictate'))
    now += 61_000 // a minute without words: the mic closes
    await act(async () => { rec.onerror({ error: 'no-speech' }); rec.onend() })
    expect(recs).toHaveLength(3)
    screen.getByText('● dictate')
    screen.getByText('stopped after a minute without words')
    // the cloud service is out of reach: on-device recognition, remembered
    await click(button('● dictate'))
    now += 5000
    await act(async () => { rec.onerror({ error: 'network' }); await rec.onend() })
    expect(available).toHaveBeenLastCalledWith({ langs: [navigator.language], processLocally: true })
    expect(recs).toHaveLength(5)
    expect(rec.processLocally).toBe(true)
    expect(localStorage.getItem('specdrop:speech-local')).toBe('1')
    expect(screen.queryByText(/can't reach a speech service/)).toBeNull()
    await click(button('■ stop'))
    await act(async () => { fireEvent.click(screen.getByTitle('Dictation settings')) })
    screen.getByText('speech runs on this device')
    await click(button('use online'))
    expect(localStorage.getItem('specdrop:speech-local')).toBeNull()
    // not installed yet: the download needs a click
    available.mockResolvedValue('downloadable')
    if (!screen.queryByLabelText('Language')) await act(async () => { fireEvent.click(screen.getByTitle('Dictation settings')) })
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'uk-UA' } })
    expect(localStorage.getItem('specdrop:lang')).toBe('uk-UA')
    await click(button('● dictate'))
    expect(rec.lang).toBe('uk-UA')
    await act(async () => { rec.onerror({ error: 'network' }); await rec.onend() })
    screen.getByText(/can't reach a speech service/)
    screen.getByText('● dictate')
    let done!: (ok: boolean) => void
    install.mockImplementationOnce(() => new Promise((r) => { done = r }))
    await click(button('download offline speech'))
    expect(install).toHaveBeenLastCalledWith({ langs: ['uk-UA'], processLocally: true })
    expect(button('downloading…')).toHaveProperty('disabled', true)
    await act(async () => done(false))
    install.mockImplementationOnce(() => { throw new TypeError('sync') })
    await click(button('download offline speech'))
    screen.getByText('download offline speech')
    await click(button('download offline speech'))
    expect(screen.getByText(/offline speech is ready/).className).toBe('hint')
    expect(localStorage.getItem('specdrop:speech-local')).toBe('1')
    // on the device, a language that isn't installed yet: offer its download instead of a dead end
    available.mockResolvedValueOnce('downloadable')
    await click(button('● dictate'))
    expect(rec.processLocally).toBe(true)
    await act(async () => { rec.onerror({ error: 'language-not-supported' }); await rec.onend() })
    screen.getByText('download offline speech')
    screen.getByText('● dictate')
    // available() throwing: the session still ends cleanly
    localStorage.removeItem('specdrop:speech-local')
    available.mockImplementationOnce(() => { throw new TypeError('sync') })
    await click(button('● dictate'))
    await act(async () => { rec.onerror({ error: 'network' }); await rec.onend() })
    screen.getByText('● dictate')
    localStorage.setItem('specdrop:speech-local', '1')
    // a stop while the on-device check runs: nothing restarts
    localStorage.removeItem('specdrop:speech-local')
    let answer!: (s: string) => void
    available.mockImplementationOnce(() => new Promise((r) => { answer = r }))
    await click(button('● dictate'))
    const count = recs.length
    await act(async () => { rec.onerror({ error: 'network' }); rec.onend() })
    await click(button('■ stop'))
    await act(async () => answer('available'))
    expect(recs).toHaveLength(count)
    unmount()
    localStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  test('dictation fills an empty last paragraph; no button without the API or when read-only', async () => {
    let rec: any
    vi.stubGlobal('SpeechRecognition', class { start() { rec = this } stop() {} abort() {} })
    const ro = await setup([{ id: 'a', type: 'paragraph', content: 'x' }], false)
    expect(screen.queryByText('● dictate')).toBeNull()
    ro.unmount()
    const { doc, unmount } = await setup([{ id: 'a', type: 'paragraph' }])
    await click(button('● dictate'))
    await act(async () => rec.onresult(said(0, ['spoken', true])))
    await click(button('■ stop'))
    expect(texts(doc())).toEqual(['spoken'])
    unmount()
    const d = await setup([{ id: 'a', type: 'paragraph', content: 'a' }, { id: 'd', type: 'diagram', props: { kind: 'flowchart', data: '' } }])
    await click(button('● dictate'))
    await act(async () => rec.onresult(said(0, ['after', true])))
    await click(button('■ stop'))
    expect(d.doc().map((b) => b.type)).toEqual(['paragraph', 'diagram', 'paragraph'])
    await click(button('● dictate'))
    const late = rec
    await click(button('■ stop'))
    expect(late.onresult).toBeNull() // a result arriving after stop can't insert anything
    d.unmount()
    vi.unstubAllGlobals()
    await setup()
    expect(screen.queryByText('● dictate')).toBeNull()
  })
})
