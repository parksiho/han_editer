type MeasureCtx = {
  font: string
  measureText: (text: string) => { width: number }
}

function parseFontSize(font: string): number {
  const match = /(\d+(?:\.\d+)?)px/.exec(font)
  return match ? Number(match[1]) : 10
}

function estimateWidth(font: string, text: string): number {
  const size = parseFontSize(font)
  let width = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    const wide =
      (code >= 0x1100 && code <= 0x11ff) ||
      (code >= 0x3130 && code <= 0x318f) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0x4e00 && code <= 0x9fff)
    width += wide ? size : size * 0.55
  }
  return width
}

class FakeTextMetrics {
  width: number
  constructor(width: number) {
    this.width = width
  }
}

class FakeContext2D {
  font = '10px sans-serif'
  fillStyle = '#000'
  strokeStyle = '#000'
  lineWidth = 1
  globalAlpha = 1
  textAlign = 'left'
  textBaseline = 'alphabetic'
  canvas: { width: number; height: number }

  constructor(canvas: { width: number; height: number }) {
    this.canvas = canvas
  }

  measureText(text: string): FakeTextMetrics {
    return new FakeTextMetrics(estimateWidth(this.font, text))
  }

  save(): void {}
  restore(): void {}
  scale(): void {}
  translate(): void {}
  transform(): void {}
  setTransform(): void {}
  resetTransform(): void {}
  clearRect(): void {}
  fillRect(): void {}
  strokeRect(): void {}
  beginPath(): void {}
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  bezierCurveTo(): void {}
  quadraticCurveTo(): void {}
  arc(): void {}
  rect(): void {}
  fill(): void {}
  stroke(): void {}
  clip(): void {}
  fillText(): void {}
  strokeText(): void {}
  drawImage(): void {}
  createLinearGradient(): { addColorStop: () => void } {
    return { addColorStop() {} }
  }
  getImageData(_x: number, _y: number, w: number, h: number): { data: Uint8ClampedArray; width: number; height: number } {
    return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }
  }
  putImageData(): void {}
}

class FakeOffscreenCanvas {
  width: number
  height: number
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
  }
  getContext(type: string): FakeContext2D | null {
    if (type !== '2d') return null
    return new FakeContext2D(this)
  }
}

class FakeImage {
  width = 1
  height = 1
  naturalWidth = 1
  naturalHeight = 1
  src = ''
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
}

export function installRhwpRuntimePolyfill(): void {
  const g = globalThis as typeof globalThis & {
    measureTextWidth?: (font: string, text: string) => number
    document?: {
      createElement: (tag: string) => { getContext: (type: string) => MeasureCtx | null }
    }
  }
  const runtime = g as unknown as Record<string, unknown>

  if (typeof runtime.OffscreenCanvas === 'undefined') {
    runtime.OffscreenCanvas = FakeOffscreenCanvas
  }
  if (typeof runtime.Image === 'undefined') {
    runtime.Image = FakeImage
  }
  if (typeof runtime.Path2D === 'undefined') {
    runtime.Path2D = class {
      constructor(_d?: string) {}
    }
  }

  if (typeof g.measureTextWidth !== 'function') {
    let ctx: MeasureCtx | null = null
    let lastFont = ''
    g.measureTextWidth = (font: string, text: string) => {
      if (g.document) {
        if (!ctx) {
          const canvas = g.document.createElement('canvas')
          ctx = canvas.getContext('2d')
        }
        if (ctx) {
          if (font !== lastFont) {
            ctx.font = font
            lastFont = font
          }
          return ctx.measureText(text).width
        }
      }
      return estimateWidth(font, text)
    }
  }
}
