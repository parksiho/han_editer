import { clampRatio } from './marker-schema'

export interface DisplayRect {
  left: number
  top: number
  width: number
  height: number
}

export interface FittedImageLayout {
  containerWidth: number
  containerHeight: number
  naturalWidth: number
  naturalHeight: number
  maxWidth: number
  maxHeight: number
}

export function clientPointToImageRatio(
  clientX: number,
  clientY: number,
  imageRect: DisplayRect
): { x: number; y: number } | null {
  if (imageRect.width <= 0 || imageRect.height <= 0) return null
  return {
    x: clampRatio((clientX - imageRect.left) / imageRect.width),
    y: clampRatio((clientY - imageRect.top) / imageRect.height)
  }
}

export function imageRatioToClientPoint(
  ratio: { x: number; y: number },
  imageRect: DisplayRect
): { x: number; y: number } {
  return {
    x: imageRect.left + clampRatio(ratio.x) * imageRect.width,
    y: imageRect.top + clampRatio(ratio.y) * imageRect.height
  }
}

export function fittedImageDisplayRect(layout: FittedImageLayout): DisplayRect {
  const maxWidth = Math.max(0, Math.min(layout.maxWidth, layout.containerWidth))
  const maxHeight = Math.max(0, Math.min(layout.maxHeight, layout.containerHeight))
  if (layout.naturalWidth <= 0 || layout.naturalHeight <= 0 || maxWidth <= 0 || maxHeight <= 0) {
    return { left: 0, top: 0, width: 0, height: 0 }
  }
  const scale = Math.min(maxWidth / layout.naturalWidth, maxHeight / layout.naturalHeight, 1)
  return {
    left: 0,
    top: 0,
    width: layout.naturalWidth * scale,
    height: layout.naturalHeight * scale
  }
}

export function containerWiderThanImage(containerWidth: number, imageWidth: number): boolean {
  return containerWidth > imageWidth + 0.5
}
