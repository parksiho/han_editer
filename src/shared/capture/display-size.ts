function pixelsToMm(px: number, dpi = 96): number {
  return (px * 25.4) / dpi
}

export function captureDisplaySizeMm(
  widthPx: number,
  heightPx: number,
  minWidthMm = 20,
  minHeightMm = 12
): { widthMm: number; heightMm: number } {
  const widthMm = pixelsToMm(widthPx)
  const heightMm = pixelsToMm(heightPx)
  if (!(widthMm > 0) || !(heightMm > 0)) return { widthMm: minWidthMm, heightMm: minHeightMm }
  const scale = Math.max(1, minWidthMm / widthMm, minHeightMm / heightMm)
  return { widthMm: widthMm * scale, heightMm: heightMm * scale }
}
