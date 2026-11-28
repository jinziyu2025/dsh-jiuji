import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tokenize } from './tokenize.js'

/** One auto-written state card per workspace; a manual state card keeps priority. */
const FILE = 'state.json'

export function stateId(workspace) {
  return 'card-state-' + createHash('sha1').update(String(workspace ?? '')).digest('hex').slice(0, 12)
}

export function readCounters(dir) {
  const file = join(dir, FILE)
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed?.counters !== null && typeof parsed?.counters === 'object' ? parsed.counters : {}
  } catch {
    return {}
  }
}

function writeCounters(dir, counters) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, FILE), JSON.stringify({ counters }, null, 2))
}

/** Count one finished turn for a workspace and return the new total. */
export function bumpCounter(dir, workspace, delta = 1) {
  const counters = readCounters(dir)
  const next = Number(counters[workspace] ?? 0) + delta
  counters[workspace] = next
  writeCounters(dir, counters)
  return next
}

export function resetCounter(dir, workspace) {
  const counters = readCounters(dir)
  counters[workspace] = 0
  writeCounters(dir, counters)
}

export function shouldSummarize({ count, every }) {
  return Number(every) > 0 && Number(count) >= Number(every)
}

/**
 * Ask for a short, grounded project state. The prompt forbids invention because
 * a state card that lies is worse than none: it is read at the start of every
 * new session in this workspace.
 */
export function buildStatePrompt({ cards, brief, maxChars = 220 }) {
  const lines = cards.map((card) => `- [${card.kind}] ${card.text}`)
  return [
    '你在维护一个工作区记忆库的「现状卡」。下面是这个工作区最近的记忆卡片，可能过时、重复或不完整；后面是当前的摘要卡。',
    '请写一段不超过 ' + maxChars + ' 字的中文现状，只讲三件事：',
    '1. 做到哪了：已经完成、可验证的关键结果。',
    '2. 定了什么：仍然有效的决定、规矩、偏好。',
    '3. 下一步：明确还没做的事；没有就写"下一步：无"。',
    '硬规则：',
    '- 只写卡片里出现过的事。不许推测，不许补全，不许编进度。',
    '- 不写寒暄，不写"用户""我"，不写回合号、不写工具名。',
    '- 直接输出正文，不要标题、不要 JSON、不要代码块。',
    '',
    '【记忆卡片】',
    lines.join('\n'),
    '',
    '【当前摘要】',
    brief === '' ? '（无）' : brief,
  ].join('\n')
}

/** Keep only what a card can hold: plain text, no fences or quotes, bounded. */
export function parseStateText(raw, maxChars = 220) {
  let text = String(raw ?? '').trim()
  if (text === '') return ''
  text = text.replace(/^```[a-z]*\s*/i, '').replace(/```$/, '').trim()
  text = text.replace(/^["'“”「『]/, '').replace(/["'“”」』]$/, '').trim()
  text = text.replace(/^现状卡[:：]\s*/, '').trim()
  if (text.length > maxChars) text = text.slice(0, maxChars).trim()
  return text
}

export function makeStateCard({ text, workspace, at = new Date().toISOString() }) {
  return {
    id: stateId(workspace),
    kind: 'fact',
    text: '项目现状（自动维护，可能过时）：' + text,
    source: { sessionId: '', workspace: workspace ?? '', turn: 0, createdAt: at },
    terms: tokenize('项目现状'),
    vector: null,
    stats: { mentions: 1, hits: 0, lastHitAt: null },
    state: true,
    version: 1,
  }
}

/** Replace this workspace's previous auto state card; nothing else is touched. */
export function upsertState(store, card) {
  const kept = store.all().filter((item) => item.id !== card.id)
  store.replaceAll([...kept, card])
}
