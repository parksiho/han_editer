const BLOCKED_TAGS = ['script', 'foreignObject', 'iframe', 'object', 'embed', 'link', 'meta']

function stripBlockedElements(svg: string): string {
  let out = svg
  for (const tag of BLOCKED_TAGS) {
    const paired = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi')
    const selfClosing = new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi')
    out = out.replace(paired, '')
    out = out.replace(selfClosing, '')
  }
  return out
}

function stripEventHandlers(svg: string): string {
  return svg.replace(/\s+on[a-zA-Z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g, '')
}

function stripDangerousUris(svg: string): string {
  return svg
    .replace(/\s(?:xlink:)?href\s*=\s*(['"])\s*javascript:[\s\S]*?\1/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*javascript:[^\s>]+/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*(['"])\s*data:text\/html[\s\S]*?\1/gi, '')
}

export function sanitizeSvg(svg: string): string {
  if (!svg) return ''
  let out = svg.replace(/<script\b[\s\S]*?<\/script>/gi, '')
  out = stripBlockedElements(out)
  out = stripEventHandlers(out)
  out = stripDangerousUris(out)
  out = out.replace(/javascript:/gi, '')
  return out
}
