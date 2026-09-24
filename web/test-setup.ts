// jsdom gaps that React Flow, <dialog> and the sketch canvas rely on.
import { afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'

afterEach(() => { cleanup(); vi.restoreAllMocks(); document.querySelector('.toast')?.remove() }) // the copy toast lives outside React

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any
globalThis.DOMMatrixReadOnly ??= class {
  m22 = 1
  constructor(t?: string) { const s = t?.match(/scale\(([\d.]+)\)/); if (s) this.m22 = +s[1] }
} as any
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as any
Element.prototype.scrollIntoView ??= function () {}
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true }
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')) }
;(SVGElement.prototype as any).getScreenCTM ??= () => ({ a: 1, d: 1, e: 0, f: 0, inverse: () => ({ a: 1, d: 1, e: 0, f: 0 }) })
globalThis.DOMPoint ??= class {
  x: number; y: number
  constructor(x = 0, y = 0) { this.x = x; this.y = y }
  matrixTransform(m: { a: number; d: number; e: number; f: number }) { return { x: m.a * this.x + m.e, y: m.d * this.y + m.f } }
} as any
// BlockNote's floating menus (ProseMirror coords, floating-ui) measure ranges and serialize rects.
const emptyRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() { return this } })
Range.prototype.getBoundingClientRect ??= emptyRect as any
Range.prototype.getClientRects ??= (() => []) as any
const rect = Element.prototype.getBoundingClientRect
Element.prototype.getBoundingClientRect = function () { const r = rect.call(this); return Object.assign(r, { toJSON: () => r }) }
