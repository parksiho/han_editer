import { wrapReferenceData } from './prompt'
import { estimateOllamaTokens, OLLAMA_RETRY_REFERENCE_RATIO, type OllamaChatMessage } from './ollama'

export const OLLAMA_REFERENCE_TRUNCATION_NOTICE =
  '참고 자료가 입력 한도를 넘어 현재 질문과 관련 있는 일부만 사용했습니다.'

const REFERENCE_BLOCK = /<reference_data>\n?([\s\S]*?)\n?<\/reference_data>/

export interface FitOllamaChatResult {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
  truncatedReferences: boolean
  truncatedHistory: boolean
}

export function extractQuestionAndReference(content: string): { question: string; reference: string } {
  const match = REFERENCE_BLOCK.exec(content)
  if (!match) return { question: content, reference: '' }
  const question = `${content.slice(0, match.index)}${content.slice(match.index + match[0].length)}`.trim()
  const reference = match[1]?.replaceAll('&lt;reference_data&gt;', '<reference_data>').replaceAll('&lt;/reference_data&gt;', '</reference_data>') ?? ''
  return { question, reference }
}

export function splitReferenceSections(referenceText: string): string[] {
  const text = referenceText.trim()
  if (!text) return []
  const byFile = text.split(/\n(?=# )/g).map((part) => part.trim()).filter(Boolean)
  const sections: string[] = []
  for (const file of byFile) {
    const paragraphs = file.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean)
    if (paragraphs.length <= 1 && file.length > 1200) {
      for (let i = 0; i < file.length; i += 800) sections.push(file.slice(i, i + 800))
    } else {
      sections.push(...paragraphs)
    }
  }
  return sections
}

export function scoreReferenceSection(section: string, question: string): number {
  const tokens = tokenize(question)
  if (tokens.length === 0) return 0
  const haystack = section.toLowerCase()
  return tokens.reduce((score, token) => score + (haystack.includes(token) ? 1 : 0), 0)
}

export function selectRelevantReferenceText(referenceText: string, question: string, budgetTokens: number): { text: string; truncated: boolean } {
  const source = referenceText.trim()
  if (!source) return { text: '', truncated: false }
  if (budgetTokens <= 0) return { text: '', truncated: true }
  if (estimateOllamaTokens(source) <= budgetTokens) return { text: source, truncated: false }

  const sections = splitReferenceSections(source)
  const ranked = sections
    .map((section, index) => ({ section, index, score: scoreReferenceSection(section, question) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)

  const picked: Array<{ section: string; index: number }> = []
  let used = 0
  for (const item of ranked) {
    const cost = estimateOllamaTokens(item.section) + 1
    if (cost > budgetTokens - used) {
      if (picked.length === 0) {
        const clipped = clipToTokenBudget(item.section, budgetTokens)
        return { text: clipped, truncated: true }
      }
      continue
    }
    picked.push({ section: item.section, index: item.index })
    used += cost
  }
  picked.sort((a, b) => a.index - b.index)
  return { text: picked.map((item) => item.section).join('\n\n'), truncated: true }
}

export function fitOllamaChatMessages(
  messages: OllamaChatMessage[],
  inputBudgetTokens: number
): FitOllamaChatResult {
  const normalized = messages
    .map((message) => ({
      role: message.role,
      content: typeof message.content === 'string' ? message.content : String(message.content ?? '')
    }))
    .filter((message): message is { role: 'system' | 'user' | 'assistant'; content: string } =>
      message.role === 'system' || message.role === 'user' || message.role === 'assistant'
    )

  const system = normalized.filter((message) => message.role === 'system')
  const dialogue = normalized.filter((message) => message.role !== 'system')
  let lastUserIndex = -1
  for (let i = dialogue.length - 1; i >= 0; i--) {
    if (dialogue[i]?.role === 'user') {
      lastUserIndex = i
      break
    }
  }
  const current = lastUserIndex >= 0 ? dialogue[lastUserIndex] : undefined
  const history = lastUserIndex >= 0 ? dialogue.filter((_, index) => index !== lastUserIndex) : dialogue
  const extracted = extractQuestionAndReference(current?.content ?? '')
  const question = extracted.question
  const reference = extracted.reference

  const systemTokens = system.reduce((sum, message) => sum + estimateOllamaTokens(message.content) + 8, 16)
  const questionTokens = estimateOllamaTokens(question) + 8
  const reserved = systemTokens + questionTokens
  let remaining = Math.max(0, inputBudgetTokens - reserved)

  const selected = selectRelevantReferenceText(reference, question, remaining)
  const wrapped = selected.text ? wrapReferenceData(selected.text) : ''
  remaining = Math.max(0, remaining - (wrapped ? estimateOllamaTokens(wrapped) + 2 : 0))

  const keptHistory: typeof history = []
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i]!
    const cost = estimateOllamaTokens(message.content) + 8
    if (cost > remaining) break
    keptHistory.unshift(message)
    remaining -= cost
  }

  const userContent = wrapped ? `${question}\n\n${wrapped}` : question
  const fitted = [
    ...system,
    ...keptHistory,
    ...(current ? [{ role: 'user' as const, content: userContent }] : [])
  ]
  return {
    messages: fitted,
    truncatedReferences: Boolean(reference) && selected.truncated,
    truncatedHistory: keptHistory.length < history.length
  }
}

function lastUserContent(messages: Array<{ role: string; content: string }>): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') return messages[i]?.content ?? ''
  }
  return ''
}

export function includedOllamaReferenceText(messages: Array<{ role: string; content: string }>): string {
  return extractQuestionAndReference(lastUserContent(messages)).reference
}

export function reduceOllamaReferencesForRetry(
  messages: OllamaChatMessage[],
  fitted: FitOllamaChatResult,
  inputBudgetTokens: number
): FitOllamaChatResult | null {
  const currentReference = includedOllamaReferenceText(fitted.messages)
  if (!currentReference.trim()) return null

  let budget = Math.max(0, Math.floor(inputBudgetTokens * OLLAMA_RETRY_REFERENCE_RATIO))
  let reduced = fitOllamaChatMessages(messages, budget)
  let reducedReference = includedOllamaReferenceText(reduced.messages)
  while (reducedReference.length >= currentReference.length && budget > 256) {
    budget = Math.floor(budget * OLLAMA_RETRY_REFERENCE_RATIO)
    reduced = fitOllamaChatMessages(messages, budget)
    reducedReference = includedOllamaReferenceText(reduced.messages)
  }

  if (reducedReference.length < currentReference.length) {
    return {
      ...reduced,
      truncatedReferences: true
    }
  }

  const clipped = currentReference.slice(0, Math.floor(currentReference.length * OLLAMA_RETRY_REFERENCE_RATIO)).trim()
  if (!clipped || clipped.length >= currentReference.length) return null

  const question = extractQuestionAndReference(lastUserContent(fitted.messages)).question
  const wrapped = wrapReferenceData(clipped)
  const nextMessages = fitted.messages.map((message, index, all) => {
    const isLastUser = message.role === 'user' && all.slice(index + 1).every((item) => item.role !== 'user')
    return isLastUser ? { ...message, content: `${question}\n\n${wrapped}` } : message
  })
  return {
    messages: nextMessages,
    truncatedReferences: true,
    truncatedHistory: fitted.truncatedHistory
  }
}

function tokenize(text: string): string[] {
  const words = text
    .toLowerCase()
    .split(/[^0-9a-zA-Z가-힣]+/g)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2)
  const hangul = text.replace(/[^가-힣]/g, '')
  const grams: string[] = []
  for (let i = 0; i < hangul.length - 1; i++) grams.push(hangul.slice(i, i + 2))
  return [...new Set([...words, ...grams])]
}

function clipToTokenBudget(text: string, budgetTokens: number): string {
  if (estimateOllamaTokens(text) <= budgetTokens) return text
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (estimateOllamaTokens(text.slice(0, mid)) <= budgetTokens) low = mid
    else high = mid - 1
  }
  return text.slice(0, low).trim()
}
