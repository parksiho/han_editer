export async function svgToPngBase64(svg: string, width: number, height: number): Promise<string> {
  if (/<\s*script\b/i.test(svg) || /\son[a-z]+\s*=/i.test(svg)) {
    throw new Error('스크립트가 있는 SVG는 PNG로 바꾸지 않습니다.')
  }
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  try {
    const image = await loadImage(url)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('캔버스를 만들지 못했습니다.')
    ctx.fillStyle = '#f3f3f3'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(image, 0, 0, width, height)
    const dataUrl = canvas.toDataURL('image/png')
    const comma = dataUrl.indexOf(',')
    return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  } finally {
    URL.revokeObjectURL(url)
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('SVG를 PNG로 그리지 못했습니다.'))
    image.src = url
  })
}
