import { createHash } from 'node:crypto'
import { sameWorkspace } from './paths.js'
import { tokenize } from './tokenize.js'

/** One summary card per workspace; regenerating it replaces the previous one. */
export const BRIEF_KIND = 'summary'

const LABEL = { fact: '事实', preference: '偏好', decision: '决定', artifact: '产出' }

/** Cards that describe the conversation instead of carrying a fact are noise here. */
const META = /^用户(询问|问|说|希望|提到|要求)|^我(问|询问)/

/** Concluded things outrank raw facts when space is short. */
const PRIORITY = { decision: 1, preference: 2, fact: 3, artifact: 4 }

export function briefId(workspace) {
  return 'card-brief-' + createHash('sha1').update(String(workspace ?? '')).digest('hex').slice(0, 12)
}

/**
 * Compose a deterministic project brief from the workspace's own cards: pinned
 * notes first, then the newest ones, capped by characters. No model call, so it
 * can be injected at the start of a session without delaying the first token.
 */
export function buildBrief(cards, { workspace, charBudget = 320, limit = 8, now = new Date().toISOString() } = {}) {
  const pool = cards.filter((card) =>
    card.kind !== BRIEF_KIND
    && card.supersededBy === undefined
    && !META.test(String(card.text ?? ''))
    && sameWorkspace(card.source?.workspace, workspace))
  if (pool.length === 0) return null

  const weight = (card) => {
    if (card.pinned === true) return 0
    if (card.state === true) return 0.5
    return PRIORITY[card.kind] ?? 5
  }
  const chosen = [...pool]
    .sort((a, b) => {
      const byWeight = weight(a) - weight(b)
      if (byWeight !== 0) return byWeight
      return String(b.source?.createdAt ?? '').localeCompare(String(a.source?.createdAt ?? ''))
    })
    .slice(0, limit)

  const lines = []
  let used = 0
  for (const card of chosen) {
    const line = `· [${LABEL[card.kind] ?? card.kind}] ${card.text}`
    if (used + line.length + 1 > charBudget) continue
    lines.push(line)
    used += line.length + 1
  }
  if (lines.length === 0) return null

  const text = `项目摘要（自动生成，可能过时）：\n${lines.join('\n')}`
  return {
    id: briefId(workspace),
    kind: BRIEF_KIND,
    text,
    source: { sessionId: '', workspace: workspace ?? '', turn: 0, createdAt: now },
    terms: tokenize(text),
    vector: null,
    stats: { mentions: 1, hits: 0, lastHitAt: null },
    pinned: true,
    brief: true,
    version: 1,
  }
}

/** Write a brief into the store, replacing this workspace's previous brief. */
export function upsertBrief(store, card) {
  const kept = store.all().filter((item) => item.id !== card.id)
  store.replaceAll([...kept, card])
}

export function findBrief(cards, workspace) {
  return cards.find((card) =>
    card.kind === BRIEF_KIND
    && card.supersededBy === undefined
    && card.pinned === true
    && sameWorkspace(card.source?.workspace, workspace)) ?? null
}
