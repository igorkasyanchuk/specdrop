import { describe, expect, test, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { SketchEditor, SketchView, emptySketch } from './sketch.tsx'
import type { Sketch, Stroke } from './sketch.tsx'

Element.prototype.setPointerCapture ??= function () {}

const all: Stroke[] = [
  { t: 'pen', c: 'ink', w: 2, p: [0, 0, 10, 10, 20, 5] },
  { t: 'pen', c: 'ink', w: 2, p: [5, 5] },
  { t: 'line', c: 'accent', w: 4, p: [0, 0, 50, 50] },
  { t: 'arrow', c: 'link', w: 4, p: [0, 0, 50, 0] },
  { t: 'rect', c: 'ok', w: 8, p: [50, 50, 10, 10] },
  { t: 'ellipse', c: 'bad', w: 2, p: [0, 0, 40, 20] },
  { t: 'text', c: 'ink', w: 4, p: [10, 100], text: 'hi' },
  { t: 'text', c: 'ink', w: 4, p: [10, 100] },
]

describe('SketchView', () => {
  test('renders every shape cropped to content', () => {
    const { container } = render(<SketchView value={{ w: 100, h: 100, shapes: all }} />)
    const svg = container.querySelector('svg')!
    expect(svg.querySelectorAll('path')).toHaveLength(3)
    expect(svg.querySelector('line')).toBeTruthy()
    expect(svg.querySelector('rect')!.getAttribute('width')).toBe('40')
    expect(svg.querySelector('ellipse')!.getAttribute('rx')).toBe('20')
    expect(svg.querySelector('text')!.textContent).toBe('hi')
    expect(svg.getAttribute('viewBox')).not.toBe('0 0 100 100')
  })

  test('empty or malformed value falls back to its canvas size', () => {
    const { container, rerender } = render(<SketchView value={emptySketch()} />)
    expect(container.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 1200 700')
    rerender(<SketchView value={{ w: 10, h: 20 } as Sketch} />)
    expect(container.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 10 20')
  })
})

function setup(value: Sketch = emptySketch(), upload?: (f: File) => Promise<string>) {
  const onSave = vi.fn(async () => {})
  const onCancel = vi.fn()
  const r = render(<SketchEditor value={value} onSave={onSave} onCancel={onCancel} upload={upload} />)
  const svg = r.container.querySelector('.sk-stage svg') as SVGSVGElement
  const drag = (...pts: [number, number][]) => {
    fireEvent.pointerDown(svg, { clientX: pts[0][0], clientY: pts[0][1], button: 0, pointerId: 1 })
    for (const [x, y] of pts.slice(1)) fireEvent.pointerMove(svg, { clientX: x, clientY: y })
    fireEvent.pointerUp(svg)
  }
  const shapes = () => r.container.querySelectorAll('.sk-stage .sk-shape')
  return { ...r, svg, drag, shapes, onSave, onCancel }
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))

describe('SketchEditor', () => {
  test('draws with each tool, color and width', () => {
    const { drag, shapes, svg } = setup()
    drag([10, 10], [11, 11], [30, 30], [60, 40]) // pen: tiny move ignored
    expect(shapes()).toHaveLength(1)
    expect(svg.querySelector('path')!.getAttribute('d')).toContain('Q')
    fireEvent.click(screen.getByTitle('bad'))
    fireEvent.click(screen.getByTitle('Stroke 8px'))
    for (const t of ['Line', 'Arrow', 'Box', 'Ellipse']) {
      click(t)
      drag([100, 100], [200, 150])
    }
    expect(shapes()).toHaveLength(5)
    expect(svg.querySelector('rect.sk-paper + g + g line')!.getAttribute('style')).toContain('var(--bad)')
    click('Line')
    drag([100, 100], [101, 101]) // too short: dropped
    expect(shapes()).toHaveLength(5)
    fireEvent.pointerDown(svg, { clientX: 1, clientY: 1, button: 2 }) // right button ignored
    fireEvent.pointerMove(svg, { clientX: 5, clientY: 5 })
    fireEvent.pointerUp(svg)
    expect(shapes()).toHaveLength(5)
  })

  test('text tool: Enter places, Escape and blank cancel', () => {
    const { svg, container, shapes } = setup()
    click('Text')
    const type = (text: string, key: string) => {
      fireEvent.pointerDown(svg, { clientX: 40, clientY: 50, button: 0 })
      const input = container.querySelector('input.sk-text') as HTMLInputElement
      fireEvent.change(input, { target: { value: text } })
      fireEvent.keyDown(input, { key })
      if (key !== 'Enter') fireEvent.keyDown(input, { key: 'a' })
    }
    type('  hello ', 'Enter')
    expect(container.querySelector('input.sk-text')).toBeNull()
    expect(container.querySelector('.sk-stage text')!.textContent).toBe('hello')
    type('nope', 'Escape')
    expect(container.querySelector('input.sk-text')).toBeNull()
    type('   ', 'Enter')
    expect(shapes()).toHaveLength(1)
  })

  test('eraser removes on click and on drag-over; undo and clear', () => {
    const { shapes, container } = setup({ w: 100, h: 100, shapes: all.slice(0, 3) })
    click('Eraser')
    const svg = container.querySelector('.sk-stage svg')!
    fireEvent.pointerDown(svg, { clientX: 1, clientY: 1, button: 0 }) // eraser on paper: nothing
    fireEvent.pointerDown(shapes()[0])
    expect(shapes()).toHaveLength(2)
    fireEvent.pointerEnter(shapes()[0], { buttons: 0 })
    expect(shapes()).toHaveLength(2)
    fireEvent.pointerEnter(shapes()[0], { buttons: 1 })
    expect(shapes()).toHaveLength(1)
    click('Undo')
    expect(shapes()).toHaveLength(2)
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true })
    expect(shapes()).toHaveLength(3)
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true }) // nothing left to undo
    expect(screen.getByRole('button', { name: 'Undo' })).toHaveProperty('disabled', true)
    click('Clear')
    expect(shapes()).toHaveLength(0)
    fireEvent.keyDown(document.body, { key: 'y', metaKey: true })
    expect(shapes()).toHaveLength(0)
  })

  test('⌘Z inside the text input is left alone', () => {
    const { svg, container, shapes, drag } = setup()
    drag([1, 1], [40, 40])
    click('Text')
    fireEvent.pointerDown(svg, { clientX: 40, clientY: 50, button: 0 })
    fireEvent.keyDown(container.querySelector('input.sk-text')!, { key: 'z', metaKey: true })
    expect(shapes()).toHaveLength(1)
  })

  test('cancel; tolerates a value without shapes', () => {
    const { onCancel, shapes } = setup({ w: 10, h: 10 } as Sketch)
    expect(shapes()).toHaveLength(0)
    click('Cancel')
    expect(onCancel).toHaveBeenCalled()
  })

  test('save without shapes passes no PNG', async () => {
    const { onSave } = setup()
    await act(async () => click('Save'))
    expect(onSave).toHaveBeenCalledWith({ w: 1200, h: 700, shapes: [] }, null)
  })

  test('save rasterizes the cropped sketch', async () => {
    const png = new Blob(['png'], { type: 'image/png' })
    const drawImage = vi.fn()
    let svgText = ''
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { void (b as Blob).text().then((t) => (svgText = t)); return 'blob:x' })
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    HTMLImageElement.prototype.decode ??= async () => {}
    vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, fillRect: vi.fn() } as any)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(png))
    const { onSave } = setup({ w: 100, h: 100, shapes: all.slice(2, 4) })
    await act(async () => click('Save'))
    expect(onSave).toHaveBeenCalledWith({ w: 100, h: 100, shapes: all.slice(2, 4) }, png)
    expect(drawImage).toHaveBeenCalled()
    expect(revoke).toHaveBeenCalledWith('blob:x')
    expect(svgText).not.toContain('sk-paper')
    expect(svgText).toContain('viewBox="-24 -24 98 98"')
  })

  test('failed export still saves, without a PNG', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    HTMLImageElement.prototype.decode ??= async () => {}
    vi.spyOn(HTMLImageElement.prototype, 'decode').mockRejectedValue(new Error('bad svg'))
    const { onSave } = setup({ w: 100, h: 100, shapes: all.slice(0, 1) })
    await act(async () => click('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.anything(), null)
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false)
  })
})

describe('photo to draw over', () => {
  const photo = (name = 'shot.png', type = 'image/png') => new File(['x'], name, { type })
  const image = (w: number, h: number) => {
    HTMLImageElement.prototype.decode ??= async () => {}
    vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined)
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(w)
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(h)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  }
  const pick = (f: File) => act(async () => { fireEvent.change(screen.getByLabelText('Photo to draw over'), { target: { files: [f] } }) })

  test('no upload, no photo button', () => {
    setup()
    expect(screen.queryByRole('button', { name: 'Photo' })).toBeNull()
  })

  test('upload a photo: the canvas takes its shape, the drawing goes on top, save keeps it and the PNG has the photo first', async () => {
    image(400, 200)
    const upload = vi.fn(async () => '/files/t1/u1/shot.png')
    const { svg, drag, onSave } = setup(emptySketch(), upload)
    drag([100, 100], [300, 300], [500, 400])
    await pick(photo())
    expect(upload).toHaveBeenCalledWith(expect.any(File))
    expect(svg.getAttribute('viewBox')).toBe('0 0 1200 600')
    const img = svg.querySelector('image.sk-photo')!
    expect([img.getAttribute('href'), img.getAttribute('width'), img.getAttribute('height')]).toEqual(['/files/t1/u1/shot.png', '1200', '600'])
    expect(svg.querySelector('.sk-shape')!.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy() // under the shapes
    screen.getByRole('button', { name: 'Change photo' })
    const drawImage = vi.fn(), fillRect = vi.fn()
    let svgText = ''
    vi.mocked(URL.createObjectURL).mockImplementation((b) => { void (b as Blob).text().then((t) => (svgText = t)); return 'blob:y' })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, fillRect } as any)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['png'])))
    await act(async () => click('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ w: 1200, h: 600, bg: '/files/t1/u1/shot.png' }), expect.any(Blob))
    // the whole photo at 2x, then the shapes
    expect(fillRect).toHaveBeenCalledWith(0, 0, 2400, 1200)
    expect(drawImage.mock.calls[0].slice(1)).toEqual([0, 0, 2400, 1200])
    expect(drawImage).toHaveBeenCalledTimes(2)
    expect(svgText).not.toContain('sk-photo')
  })

  test('remove photo keeps the drawing; a non-image is ignored; a failed upload says so', async () => {
    image(100, 100)
    let fail = false
    const upload = vi.fn(async () => { if (fail) throw new Error('Task storage quota exceeded'); return '/files/t1/u1/a.png' })
    const { svg, onSave } = setup({ w: 1200, h: 1200, shapes: all.slice(2, 3), bg: '/files/t1/u0/old.png' }, upload)
    expect(svg.querySelector('image')!.getAttribute('href')).toBe('/files/t1/u0/old.png')
    await pick(photo('notes.txt', 'text/plain'))
    expect(upload).not.toHaveBeenCalled()
    fail = true
    await pick(photo())
    screen.getByText('photo failed: Task storage quota exceeded')
    click('Remove photo')
    expect(svg.querySelector('image')).toBeNull()
    await act(async () => click('Save'))
    expect((onSave.mock.calls[0] as unknown[])[0]).toEqual({ w: 1200, h: 1200, shapes: all.slice(2, 3) })
  })

  test('a photo that won’t load still exports the drawing', async () => {
    const drawImage = vi.fn()
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    HTMLImageElement.prototype.decode ??= async () => {}
    vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(function (this: HTMLImageElement) {
      return this.src.includes('/files/') ? Promise.reject(new Error('gone')) : Promise.resolve()
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, fillRect: vi.fn() } as any)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['png'])))
    const { onSave } = setup({ w: 1200, h: 600, shapes: all.slice(2, 3), bg: '/files/t1/u0/gone.png' }, async () => '')
    await act(async () => click('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ bg: '/files/t1/u0/gone.png' }), expect.any(Blob))
    expect(drawImage).toHaveBeenCalledTimes(1) // the shapes only
  })

  test('drop a photo on the canvas', async () => {
    image(300, 600)
    const upload = vi.fn(async () => '/files/t1/u2/p.jpg')
    const { container, svg } = setup(emptySketch(), upload)
    await act(async () => { fireEvent.drop(container.querySelector('.sk-stage')!, { dataTransfer: { files: [photo('p.jpg', 'image/jpeg')], types: ['Files'] } }) })
    expect(svg.getAttribute('viewBox')).toBe('0 0 1200 2400')
    // a full-page screenshot: narrower, so the PNG stays exportable
    vi.mocked(Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'naturalHeight')!.get!).mockReturnValue(3000)
    await act(async () => { fireEvent.drop(container.querySelector('.sk-stage')!, { dataTransfer: { files: [photo('long.png')], types: ['Files'] } }) })
    expect(svg.getAttribute('viewBox')).toBe('0 0 240 2400')
  })

  test('the preview shows the whole photo under the drawing; anything but an upload is no photo', () => {
    const line: Stroke = { t: 'line', c: 'ink', w: 2, p: [100, 100, 200, 200] }
    const { container, rerender } = render(<SketchView value={{ w: 1200, h: 600, shapes: [line], bg: '/files/t1/u1/a.png' }} />)
    expect(container.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 1200 600')
    // drawn past the edge: the frame grows to show it
    rerender(<SketchView value={{ w: 1200, h: 600, shapes: [{ ...line, p: [0, 0, 1300, 10] }], bg: '/files/t1/u1/a.png' }} />)
    expect(container.querySelector('svg')!.getAttribute('viewBox')).toBe('-24 -24 1348 624')
    expect(container.querySelector('image')!.getAttribute('href')).toBe('/files/t1/u1/a.png')
    for (const bg of ['javascript:alert(1)', 'https://other.host/x.png']) {
      rerender(<SketchView value={{ w: 1200, h: 600, shapes: all.slice(2, 3), bg }} />)
      expect(container.querySelector('image')).toBeNull()
    }
  })
})
