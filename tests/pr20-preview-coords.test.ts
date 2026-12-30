import { describe, expect, it } from 'vitest'
import {
  clientPointToImageRatio,
  containerWiderThanImage,
  fittedImageDisplayRect,
  imageRatioToClientPoint
} from '../src/shared/capture/preview-coords'

describe('capture preview coordinate mapping', () => {
  it('maps clicks against the image rect even when the container is wider', () => {
    const layout = fittedImageDisplayRect({
      containerWidth: 860,
      containerHeight: 520,
      naturalWidth: 640,
      naturalHeight: 400,
      maxWidth: 860,
      maxHeight: 360
    })
    expect(containerWiderThanImage(860, layout.width)).toBe(true)
    expect(layout.width).toBeLessThan(860)
    expect(layout.height).toBe(360)
    expect(layout.width / layout.height).toBeCloseTo(640 / 400)

    const imageRect = { left: 120, top: 80, width: layout.width, height: layout.height }
    const click = { x: imageRect.left + imageRect.width * 0.5, y: imageRect.top + imageRect.height * 0.25 }
    const ratio = clientPointToImageRatio(click.x, click.y, imageRect)
    expect(ratio).toEqual({ x: 0.5, y: 0.25 })

    const drawn = imageRatioToClientPoint(ratio!, imageRect)
    expect(drawn.x).toBeCloseTo(click.x)
    expect(drawn.y).toBeCloseTo(click.y)

    const wrongContainerRatio = (click.x - 120) / 860
    expect(wrongContainerRatio).toBeLessThan(0.5)
  })

  it('keeps click and overlay points aligned after the image shrinks vertically', () => {
    const layout = fittedImageDisplayRect({
      containerWidth: 900,
      containerHeight: 300,
      naturalWidth: 640,
      naturalHeight: 400,
      maxWidth: 900,
      maxHeight: 200
    })
    expect(layout.height).toBe(200)
    expect(layout.width).toBeCloseTo(320)

    const imageRect = { left: 40, top: 60, width: layout.width, height: layout.height }
    const target = imageRatioToClientPoint({ x: 0.75, y: 0.8 }, imageRect)
    const ratio = clientPointToImageRatio(target.x, target.y, imageRect)
    expect(ratio?.x).toBeCloseTo(0.75)
    expect(ratio?.y).toBeCloseTo(0.8)

    const roundTrip = imageRatioToClientPoint(ratio!, imageRect)
    expect(roundTrip.x).toBeCloseTo(target.x)
    expect(roundTrip.y).toBeCloseTo(target.y)
  })
})
