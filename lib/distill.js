import { normalizeText } from './tokenize.js'

/** Kinds a distilled card may claim; anything else is dropped, not guessed. */
export const DISTILL_KINDS = new Set(['fact', 'preference', 'decision', 'artifact'])

const MAX_CARD_CHARS = 200
const MIN_CARD_CHARS = 4

/**
 * The prompt that turns one finished turn into card candidates. It is written to
 * fail closed: an empty array is a valid answer, inventing content is not.
 */
export function buildDistillPrompt(users) {
  const transcript = users.map((text, index) => `[第 ${index + 1} 段]\n${text}`).join('\n\n')
  return [
    '你在为一个长期记忆库做提炼。下面是这位用户在这一轮里亲口说的话。',
    '只提炼四类内容：定下的决定、明确的偏好、客观事实、产出物的位置。',
    '必须遵守：',
    '1. 一条只说一件事，不超过 80 字，能单独读懂，不许出现"它""那个""上面说的"。',
    '2. 只能写用户说过或明确同意的内容；不确定就不写，不许推测、不许补全。',
    '3. 提问、指令、寒暄、客套、过程性说明一律不要。',
    '4. 没有值得记的就返回空数组。',
    '只输出 JSON 数组，不要解释，不要代码块，形如：',
    '[{"kind":"decision","text":"登录方式定为手机号，理由是降低注册门槛"}]',
    'kind 只能是 fact / preference / decision / artifact 之一。',
    '',
    '用户的话：',
    transcript,
  ].join('\n')
}

/**
 * Parse the model's answer defensively: models wrap JSON in prose or code fences,
 * so take the outermost array, then validate every field before it becomes a card.
 * @returns {{kind: string, text: string}[]} at most `max` usable candidates.
 */
export function parseDistillCards(raw, { max = 3 } = {}) {
  const text = String(raw ?? '').trim()
  if (text === '') return []
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start === -1 || end <= start) return []
  let parsed
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const cards = []
  const seen = new Set()
  for (const item of parsed) {
    const kind = String(item?.kind ?? '').trim().toLowerCase()
    if (!DISTILL_KINDS.has(kind)) continue
    const body = String(item?.text ?? '').replace(/\s+/g, ' ').trim()
    if (body.length < MIN_CARD_CHARS || body.length > MAX_CARD_CHARS) continue
    const key = normalizeText(body)
    if (seen.has(key)) continue
    seen.add(key)
    cards.push({ kind, text: body })
    if (cards.length >= max) break
  }
  return cards
}

/**
 * Run one auxiliary model call and return its text. A terminal error finish is
 * raised, so the caller can log it instead of silently adding nothing.
 */
export async function distillText({ llm, provider, model, users, maxTokens = 400, signal }) {
  const messages = [Object.freeze({
    role: 'user',
    content: Object.freeze([{ type: 'text', text: buildDistillPrompt(users) }]),
  })]
  let output = ''
  let failure
  for await (const chunk of llm.stream({
    provider,
    model,
    messages,
    maxTokens,
    ...(signal === undefined ? {} : { signal }),
  })) {
    if (chunk?.type === 'text-delta') output += chunk.text ?? ''
    else if (chunk?.type === 'finish' && chunk.kind === 'error') failure = chunk.failure
  }
  if (failure !== undefined) {
    throw new Error('distill call failed: ' + String(failure?.code ?? failure?.message ?? 'unknown'))
  }
  return output
}
