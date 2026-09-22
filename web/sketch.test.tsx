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

function setup(value: Sketch = emptySketch()) {
  const onSave = vi.fn(async () => {})
  const onCancel = vi.fn()
  const r = render(<SketchEditor value={value} onSave={onSave} onCancel={onCancel} />)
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
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as any)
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
