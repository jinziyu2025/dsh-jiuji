import { normalizeText } from './tokenize.js'

/** 以"以后/我们/这个"这类词开头的句子，主题不相同，不能互相取代。 */
const GENERIC_PREFIXES = new Set([
  '以后', '我们', '你们', '这个', '那个', '现在', '如果', '但是', '所以', '然后',
  '还有', '另外', '一个', '什么', '怎么', '可以', '就是', '不是', '没有', '需要',
])

/** 取规范化后的前两个字作为"主题"。 */
export function topicPrefix(text) {
  const normalized = normalizeText(text)
  if (normalized.length < 4) return ''
  const prefix = normalized.slice(0, 2)
  return GENERIC_PREFIXES.has(prefix) ? '' : prefix
}

/** 两句话是否在讲同一个主题（同前缀、非同义虚词开头）。 */
export function sameTopic(a, b) {
  const left = topicPrefix(a)
  return left !== '' && left === topicPrefix(b)
}

/** 词面重合度，0~1；用于判断是不是"同一句的改写"。 */
export function similarity(a, b) {
  const setA = new Set(normalizeText(a).match(/.{1,2}/g) ?? [])
  const setB = new Set(normalizeText(b).match(/.{1,2}/g) ?? [])
  if (setA.size === 0 || setB.size === 0) return 0
  let shared = 0
  for (const token of setA) if (setB.has(token)) shared++
  return (2 * shared) / (setA.size + setB.size)
}
