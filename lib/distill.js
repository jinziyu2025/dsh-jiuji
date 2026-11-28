import { normalizeText } from './tokenize.js'

/** Kinds a distilled card may claim; anything else is dropped, not guessed. */
export const DISTILL_KINDS = new Set(['fact', 'preference', 'decision', 'artifact'])

const MAX_CARD_CHARS = 200
const MIN_CARD_CHARS = 4

/**
 * Mode for one turn. A long pasted body is material (a document, a chapter),
 * not something the user asserted about themselves, so it needs its own prompt.
 */
export function pickDistillMode(users, { mode = 'auto', minChars = 900 } = {}) {
  if (mode === 'material') return 'material'
  if (mode === 'statement') return 'statement'
  const longest = users.reduce((max, text) => Math.max(max, String(text ?? '').length), 0)
  return longest >= minChars ? 'material' : 'statement'
}

/** The output contract both prompts share; only the example differs. */
function outputContract(example) {
  return [
    '只输出 JSON 数组，不要解释，不要代码块，形如：',
    example,
    'kind 只能是 fact / preference / decision / artifact 之一。',
  ]
}

/**
 * The prompt that turns one finished turn of *user statements* into card
 * candidates. It fails closed: an empty array is valid, invention is not.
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
    '4. 不要把对话本身当内容写（不许出现"用户询问…""用户希望…"这种描述），直接写内容本身。',
    '5. 没有值得记的就返回空数组。',
    ...outputContract('[{"kind":"decision","text":"登录方式定为手机号，理由是降低注册门槛"}]'),
    '',
    '用户的话：',
    transcript,
  ].join('\n')
}

/**
 * The prompt for a pasted body of material (a chapter, a spec, a document).
 * It asks for what later work must stay consistent with, not for prose summary.
 */
export function buildMaterialPrompt(users) {
  const material = users.join('\n\n')
  return [
    '你在为一个创作/开发项目的"设定记忆库"做提炼。下面是用户贴来的一段**素材正文**（小说、剧本、设定稿或文档，可能只是节选）。',
    '请提取以后继续写、继续做时必须保持一致的设定，只提取这四类：',
    '1. 人物：姓名 + 身份/年龄/关键性格或能力（一个人一条）。',
    '2. 世界观与规则：这个世界里成立的规则、灾难/技术设定、时间线。',
    '3. 关键事件：改变了局势的具体事件（谁做了什么，结果如何）。',
    '4. 作者反复强调的判断或主题（属于用户偏好）。',
    '硬规则：',
    '- 一条只说一件事，不超过 60 字，能单独读懂，不许出现"他""那个""上面"。',
    '- 只用素材里出现的信息，不要推测，不要评价文笔，不要复述情节细节。',
    '- 只写"后面还会用到"的设定；一次性的场景描写、对话、动作都不要。',
    '- 最多 10 条；没有可提炼的就返回空数组。',
    ...outputContract('[{"kind":"fact","text":"林野，26岁，维修工，拒绝使用AI"}]'),
    '（人物与设定用 fact，关键决定用 decision，主题用 preference）',
    '',
    '素材正文：',
    material,
  ].join('\n')
}

export function buildPromptFor(users, mode) {
  return mode === 'material' ? buildMaterialPrompt(users) : buildDistillPrompt(users)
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
 * One streaming call, shared by every auxiliary prompt. A `max-tokens` finish is
 * reported instead of thrown, so callers can tell "cut short" from "nothing to say".
 */
export async function streamModelText({ llm, provider, model, prompt, maxTokens = 1200, reasoningEffort = 'off', signal }) {
  const messages = [Object.freeze({
    role: 'user',
    content: Object.freeze([{ type: 'text', text: prompt }]),
  })]
  let output = ''
  let finish = { kind: 'unknown' }
  for await (const chunk of llm.stream({
    provider,
    model,
    messages,
    maxTokens,
    ...(reasoningEffort === '' ? {} : { reasoningEffort }),
    ...(signal === undefined ? {} : { signal }),
  })) {
    if (chunk?.type === 'text-delta') output += chunk.text ?? ''
    else if (chunk?.type === 'finish') finish = chunk.reason ?? finish
  }
  if (finish.kind === 'error') {
    throw new Error('model call failed: ' + String(finish.failure?.code ?? finish.failure?.message ?? 'unknown'))
  }
  if (finish.kind === 'aborted') throw new Error('model call aborted')
  return { text: output, finishKind: finish.kind }
}

/** Condense one turn: statements by default, pasted material when it is long. */
export function distillText({ llm, provider, model, users, mode = 'statement', maxTokens = 1200, reasoningEffort = 'off', signal }) {
  return streamModelText({
    llm,
    provider,
    model,
    prompt: buildPromptFor(users, mode),
    maxTokens,
    reasoningEffort,
    signal,
  })
}
