import { sameWorkspace } from './paths.js'
import { isGenericTerm, tokenize } from './tokenize.js'

/** Cards visible under the configured memory scope. */
export function scopeCards({ cards, scope, sessionId, workspace }) {
  return cards.filter((card) => {
    const source = card?.source
    if (source === undefined || source === null) return false
    // 已被新结论取代的旧卡片不再参与召回
    if (card.supersededBy !== undefined) return false
    if (scope === 'session') return source.sessionId === sessionId
    if (scope === 'workspace') return sameWorkspace(source.workspace, workspace)
    return true
  })
}

function substringBonus(query, text) {
  const q = query.toLowerCase()
  const t = text.toLowerCase()
  const limit = Math.min(q.length - 2, 6)
  for (let len = 3; len <= limit; len++) {
    for (let i = 0; i + len <= q.length; i++) {
      if (t.includes(q.slice(i, i + len))) return 1
    }
  }
  return 0
}

/**
 * Rank cards for one query with a literal (term + substring) signal.
 * Scores are corpus-size independent: the three strongest matched terms count,
 * each normalized so a term unique to one card scores near 1.
 * @returns {{card: object, score: number}[]} scored candidates, best first.
 */
export function rankCards({ cards, query }) {
  const terms = [...new Set(tokenize(query))]
  if (terms.length === 0 || cards.length === 0) return []
  const termSets = new Map()
  const df = new Map()
  for (const card of cards) {
    const set = new Set(tokenize(card.text))
    termSets.set(card.id, set)
    for (const term of set) df.set(term, (df.get(term) ?? 0) + 1)
  }
  const total = cards.length
  const maxIdf = Math.log(1 + total)
  const weight = (term) => {
    if (maxIdf === 0) return 0
    const count = Math.max(1, df.get(term) ?? 0)
    const base = Math.log(1 + total / count) / maxIdf
    return isGenericTerm(term) ? base * 0.3 : base
  }
  const scored = []
  for (const card of cards) {
    const set = termSets.get(card.id)
    const matched = []
    let distinctive = 0
    for (const term of terms) {
      if (!set.has(term)) continue
      const value = weight(term)
      matched.push(value)
      if (!isGenericTerm(term) && value >= 0.5) distinctive++
    }
    // A match made only of generic words ("这个项目") is not evidence of relevance.
    if (matched.length === 0 || distinctive === 0) continue
    matched.sort((a, b) => b - a)
    const score = matched.slice(0, 3).reduce((sum, value) => sum + value, 0)
      + 0.3 * substringBonus(query, String(card.text ?? ''))
    scored.push({ card, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored
}

/**
 * Pick what actually enters the context, honoring count and character budgets.
 * @returns {{picked: object[], droppedCount: number, charCount: number}}
 */
export function pickCards({ ranked, maxItems, charBudget, minScore }) {
  const picked = []
  let chars = 0
  for (const entry of ranked) {
    if (picked.length >= maxItems) break
    if (entry.score < minScore) continue
    const text = String(entry.card.text ?? '')
    if (chars + text.length > charBudget) continue
    picked.push(entry)
    chars += text.length
  }
  return { picked, droppedCount: Math.max(0, ranked.length - picked.length), charCount: chars }
}

/** Same selection as pickCards, normalized to plain card objects for callers that
 *  inject directly; keeps the "entries vs cards" shape from leaking into wiring. */
export function pickCardObjects({ ranked, maxItems, charBudget, minScore }) {
  return pickCards({ ranked, maxItems, charBudget, minScore }).picked.map((entry) => entry.card)
}
