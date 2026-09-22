import { describe, expect, test, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { InputEditor } from './editor.tsx'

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

  test('read-only hides Edit; empty input gets a blank document', async () => {
    const a = await setup(blocks, false)
    expect(a.container.querySelector('.sd-block-head button')).toBeNull()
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

  test('slash menu inserts diagram and sketch blocks with their editor open', async () => {
    const { container, doc } = await setup([{ id: 'p', type: 'paragraph', content: 'x' }])
    const slash = async () => {
      const view = (container.querySelector('.ProseMirror') as any).editor.view
      await act(async () => {
        view.focus()
        const { from, to } = view.state.selection
        view.someProp('handleTextInput', (f: any) => f(view, from, to, '/', () => view.state.tr.insertText('/', from, to)))
      })
      await act(async () => {})
    }
    await slash()
    expect(screen.getByText('Heading 1')).toBeTruthy() // default items stay
    await click(screen.getByText('State machine diagram'))
    expect(document.querySelector('.sd-modal .eyebrow')!.textContent).toBe('State machine')
    await click(button('Cancel'))
    expect(doc().some((b) => b.type === 'diagram' && b.props.kind === 'state')).toBe(true)

    await slash()
    await click(screen.getByText('Sketch'))
    expect(document.querySelector('.sd-modal .eyebrow')!.textContent).toBe('Sketch')
    await click(button('Cancel'))
    expect(doc().some((b) => b.type === 'sketch')).toBe(true)
  })
})
