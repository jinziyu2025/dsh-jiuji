import { cardId } from './store.js'
import { redactSecrets } from './sensitive.js'
import { normalizeText, tokenize } from './tokenize.js'

const DECISION = /决定|就定|定为|定了|统一|以后都|默认|改成|就用|采用|换成|不做了|我想|打算|计划|准备|目标|这样想|我认为|我觉得|还是要|还要/
const PREFERENCE = /喜欢|不喜欢|偏好|不要|别用|避免|必须|不能|风格|色调|版式|留白|字体|语气|看起来|不做|先不做|算了|不用了/
const FACTUAL = /地址|端口|路径|接口|版本|账号|名字|叫|价格|尺寸|分辨率|文件|目录|依赖|时间|日期/
const COMMAND = /^(帮|请|给我|麻烦|把|写|生成|做|改|查|找|删|加上|去掉)/
/** 提问：即使没有问号，带这些词的句子也不该变成记忆。 */
const QUESTION = /[？?]|什么|怎么|为什么|如何|多少|几点|几岁|几次|哪个|哪些|哪里|哪天|是不是|有没有|能不能|可不可以|对不对|对吧|会不会|吗[。！!～~]?$|呢[。！!～~]?$/
/** 纯应答。 */
const ACK_FULL = /^(可以|好的|好|收到|行|没问题|那就这样|按这个来|知道了|明白|嗯|对|是的)[，,。！!～~吧]*$/
/** 以这些词开头的，多半是接着上一句说的碎片，不是陈述。 */
const LEADING_FILLER = /^(不是|但是|然后|另外|所以|还有|那|比如|或者|意思是|也就是说|唯一|剩下|可以[，,]|好的[，,]|行[，,]|对[，,]|是[^。]{0,16}还是)/
/** 话没说完。 */
const TRAILING_OPEN = /[：:，,、；;]$/
/** Instructions addressed to the assistant are not memories to recall later. */
const META = /只回复|只输出|不要调用|不要做任何|不要做其他|严格照做|原样贴出|原样|输出格式|验证任务|检查任务|第一步|第二步|贴出来|编号条目|标题行|一句话回答|没有就写|举例|不要真的|只是举例/
/** Bare acknowledgements carry nothing worth keeping. */
const ACK = /^(嗯|哦|好的|好|收到|明白|明白了|可以|行|谢谢|没问题|ok|OK)[。！!]?$/
/**
 * Concrete details are worth keeping even without a decision/preference word:
 * numbers, quoted names, positions, kinship, and identity verbs.
 */
const CONCRETE = /[0-9一二三四五六七八九十百千万两]|["“「]|藏在|放在|挂在|摆在|换成|改成|型号|预算|营业时间|几岁|生日|住在|姓|名叫|叫做/
const OUR_MARKER = '【参考记忆'
/** A segment shorter than this carries too little to stand on its own. */
const MIN_CHARS = 8
/** A card longer than this is truncated; the spec caps cards at 200 characters. */
const MAX_CHARS = 200
const MAX_CARDS_PER_TURN = 3

/** 话尾括号里的控制词：决定这条是长期记忆还是不记。 */
const MARKER_RE = /[（(]\s*(不标记|别记|不用记|不要记|忘记|标记|钉住|永久|重要)\s*[）)]/g
const SKIP_MARKERS = new Set(['不标记', '别记', '不用记', '不要记', '忘记'])

/**
 * 解析（标记）/（不标记）：返回去掉括号后的正文与意图。
 * @returns {{text: string, mode: 'pin' | 'skip' | null}}
 */
export function parseMarker(raw) {
  let mode = null
  const source = String(raw ?? '')
  for (const match of source.matchAll(MARKER_RE)) {
    mode = SKIP_MARKERS.has(match[1]) ? 'skip' : 'pin'
  }
  return { text: source.replace(MARKER_RE, ''), mode }
}

/** Split one user message into sentence-level segments, dropping fenced code. */
export function splitSegments(raw, minChars = MIN_CHARS) {
  const text = String(raw ?? '').replace(/```[\s\S]*?```/g, ' ')
  return text
    .split(/[\n。！？；]+/)
    .map((part) => part.replace(/^[\s\-*•·—–\d.、)）]+/, '').trim())
    .filter((part) => part.length >= minChars)
}

/** Classify one segment; `undefined` means it is not worth remembering. */
export function classify(segment) {
  if (segment.includes(OUR_MARKER)) return undefined
  if (META.test(segment)) return undefined
  if (ACK.test(segment)) return undefined
  if (QUESTION.test(segment)) return undefined
  if (ACK_FULL.test(segment)) return undefined
  if (LEADING_FILLER.test(segment)) return undefined
  if (TRAILING_OPEN.test(segment)) return undefined
  // 短句以"还是/就/也/才"开头，通常是在接话，不是陈述
  if (segment.length < 14 && /^(还是|就|也|才)/.test(segment)) return undefined
  // 以"你"开头的多半是在对助手说话，除非它表达了明确的偏好或决定
  if (/^你/.test(segment) && !DECISION.test(segment) && !PREFERENCE.test(segment)) return undefined
  if (DECISION.test(segment)) return 'decision'
  if (COMMAND.test(segment) && !PREFERENCE.test(segment)) return undefined
  if (PREFERENCE.test(segment)) return 'preference'
  if (FACTUAL.test(segment)) return 'fact'
  // Fall back to a plain fact when the sentence names something concrete.
  if (CONCRETE.test(segment)) return 'fact'
  return undefined
}

const MEMORY_LINE = /^(\d+\.\s*)?\[(事实|偏好|决定|产出)\]/
/** Text the harness appends to subagent prompts; it is not what the user asked. */
const BOILERPLATE = /Your final answer is delivered automatically|the parent does not receive your full transcript/

/**
 * Strip instructions and our own injected block before retrieval, so a prompt
 * that merely *mentions* "memory" or "tools" does not retrieve by those words.
 */
export function normalizeQuery(raw) {
  const kept = []
  const cleaned = String(raw ?? '')
    .replace(/【[^】]*】/g, ' ')
    .replace(/[（(]\s*来源：[^）)]*[）)]/g, ' ')
  for (const segment of splitSegments(cleaned, 2)) {
    if (segment.includes(OUR_MARKER)) continue
    if (segment.includes('当前对话为准')) continue
    if (MEMORY_LINE.test(segment)) continue
    if (BOILERPLATE.test(segment)) continue
    if (META.test(segment)) continue
    kept.push(segment)
  }
  return kept.join('\n')
}

function clampText(segment) {
  const text = redactSecrets(segment.trim())
  return text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) : text
}

/** A pasted document is not a spoken statement; it would flood the card store. */
const PASTE_CHARS = 900
const DOC_LINE = /^\s*(#{1,6}\s|\||>\s|[-*]\s\S{20,})/

function looksLikePaste(text) {
  if (text.length > PASTE_CHARS) return true
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
  return lines.filter((line) => DOC_LINE.test(line)).length >= 3
}

/**
 * Build one card from an already-chosen sentence. Shared by the rule extractor
 * and the model distiller so both produce the same shape.
 */
export function makeCard({ kind, text, source, pinned = false }) {
  const card = {
    id: cardId(normalizeText(text)),
    kind,
    text,
    source,
    terms: tokenize(text),
    vector: null,
    stats: { mentions: 1, hits: 0, lastHitAt: null },
    version: 1,
  }
  if (pinned) card.pinned = true
  return card
}

/**
 * Turn one live or replayed turn into cards.
 * @param {object} input - user texts, source identity, and when it happened.
 * @returns {object[]} new cards, already deduplicated inside this turn.
 */
export function extractFromTurn({ users, sessionId, workspace, turn, createdAt }) {
  const cards = []
  const seen = new Set()
  for (const raw of users) {
    const { text: body, mode } = parseMarker(raw)
    if (mode === 'skip') continue
    if (looksLikePaste(body)) continue
    let produced = 0
    for (const segment of splitSegments(body)) {
      const kind = classify(segment)
      if (kind === undefined) continue
      const text = clampText(segment)
      const normalized = normalizeText(text)
      if (normalized.length < MIN_CHARS || seen.has(normalized)) continue
      seen.add(normalized)
      const card = makeCard({
        kind,
        text,
        source: { sessionId, workspace: workspace ?? '', turn, createdAt: createdAt ?? new Date().toISOString() },
        pinned: mode === 'pin',
      })
      cards.push(card)
      produced++
      if (cards.length >= MAX_CARDS_PER_TURN) return cards
    }
    // （标记）是明确指令：即使这句话平时会被过滤，也要存下来
    if (mode === 'pin' && produced === 0) {
      const text = clampText(body.trim())
      const normalized = normalizeText(text)
      if (text.length >= MIN_CHARS && !seen.has(normalized)) {
        cards.push(makeCard({
          kind: 'fact',
          text,
          source: { sessionId, workspace: workspace ?? '', turn, createdAt: createdAt ?? new Date().toISOString() },
          pinned: true,
        }))
      }
      if (cards.length >= MAX_CARDS_PER_TURN) return cards
    }
  }
  return cards
}
