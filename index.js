import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { dataDir, normalizeConfig } from './lib/config.js'
import { createStore } from './lib/store.js'
import { createRecallLog } from './lib/log.js'
import { extractFromTurn, normalizeQuery } from './lib/extract.js'
import { pickCards, rankCards, scopeCards } from './lib/recall.js'
import { backfillWorkspace } from './lib/backfill.js'
import { cosine, loadSemantic } from './lib/semantic.js'

const MEMORY_SOURCE = 'jiuji-memory'
const KIND_LABEL = { fact: '事实', preference: '偏好', decision: '决定', artifact: '产出' }
const MAX_BUFFERED_TURNS = 64

/** The last real user text in the batch; our own injected notes are not input. */
function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.role !== 'user') continue
    if (message.source?.kind === MEMORY_SOURCE) continue
    const text = (message.content ?? [])
      .filter((part) => part?.type === 'text')
      .map((part) => part.text)
      .join('\n')
      .trim()
    if (text !== '') return text
  }
  return ''
}

function sourceLabel(source) {
  const shortId = String(source?.sessionId ?? '').replace(/^session-/, '').slice(0, 8)
  const turn = source?.turn ?? 0
  return turn > 0 ? `会话 ${shortId} 第 ${turn} 轮` : `会话 ${shortId}`
}

function memoryText(picked) {
  const lines = ['【参考记忆 · 可能已过时；与当前对话冲突时，以当前对话为准】']
  picked.forEach((card, index) => {
    const kind = KIND_LABEL[card.kind] ?? '记忆'
    lines.push(`${index + 1}. [${kind}] ${card.text}（来源：${sourceLabel(card.source)}）`)
  })
  return lines.join('\n')
}

function withDeadline(promise, timeoutMs) {
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

const semNorm = (value) => Math.max(0, Math.min(1, (value - 0.35) / 0.4))
const kwNorm = (value) => Math.min(1, value / 1.5)

/**
 * Hybrid choice: a card enters only when it has a confident keyword hit, or when
 * the semantic match of the whole query is unambiguous and the card clears the floor.
 */
function hybridPick({ pool, ranked, semantic, config }) {
  const byId = new Map(pool.map((card) => [card.id, card]))
  const kwById = new Map(ranked.map((entry) => [entry.card.id, entry.score]))
  const keywordConfident = ranked.some((entry) => entry.score >= config.minScore)
  const semanticConfident = semantic !== null && semantic.top >= config.semanticMinScore && semantic.margin >= config.semanticMargin
  if (!keywordConfident && !semanticConfident) return []

  const candidates = []
  for (const card of pool) {
    const k = kwById.get(card.id) ?? 0
    const s = semantic?.scores.get(card.id) ?? 0
    const passes = k >= config.minScore || (semanticConfident && s >= config.semanticMinScore)
    if (!passes) continue
    candidates.push({ card, score: 0.6 * semNorm(s) + 0.4 * kwNorm(k) })
  }
  candidates.sort((a, b) => b.score - a.score)

  const picked = []
  let chars = 0
  for (const entry of candidates) {
    if (picked.length >= config.maxItems) break
    const length = String(entry.card.text ?? '').length
    if (chars + length > config.charBudget) continue
    picked.push(entry.card)
    chars += length
  }
  return picked
}

/**
 * Jiuji: recall small notes from earlier conversations and place them beside the
 * current question. Host-only plugin; the semantic path is optional and local.
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const dir = dataDir()
  const sessionsRoot = join(dir, '..', 'sessions')
  const store = createStore(join(dir, 'cards'))
  const log = createRecallLog(dir)
  const buffers = new Map()
  const backfilled = new Set()
  const semantic = { ready: false, embedder: null, vectors: new Map() }
  let indexing = false

  log.write({
    event: 'activate',
    build: 4,
    active: config.enabled,
    preset: config.preset,
    scope: config.scope,
    maxItems: config.maxItems,
    charBudget: config.charBudget,
    minScore: config.minScore,
    timeoutMs: config.timeoutMs,
    semanticEnabled: config.semanticEnabled,
    semanticModel: config.semanticModel,
    cards: store.all().length,
    dir,
  })

  const ensureVectors = async () => {
    if (semantic.embedder === null || indexing) return
    const missing = store.all().filter((card) => !semantic.vectors.has(card.id))
    if (missing.length === 0) return
    indexing = true
    const started = Date.now()
    try {
      const vectors = await semantic.embedder.embed(missing.map((card) => card.text))
      missing.forEach((card, index) => semantic.vectors.set(card.id, vectors[index]))
      log.write({ event: 'semantic-index', cards: missing.length, total: semantic.vectors.size, elapsedMs: Date.now() - started })
    } catch (error) {
      log.write({ event: 'semantic-index-failed', error: String(error?.message ?? error).slice(0, 200) })
    } finally {
      indexing = false
    }
  }

  const startSemantic = () => {
    if (!config.semanticEnabled || config.semanticRuntime === '') return
    const timer = setTimeout(async () => {
      const embedder = await loadSemantic({
        runtimePath: config.semanticRuntime,
        model: config.semanticModel,
        cacheDir: config.semanticCacheDir,
        remoteHost: config.semanticRemoteHost,
        log,
      })
      if (embedder === null) return
      semantic.embedder = embedder
      semantic.ready = true
      log.write({ event: 'semantic-ready', model: config.semanticModel, elapsedCards: 0 })
      await ensureVectors()
    }, 400)
    timer.unref?.()
  }

  startSemantic()

  const scheduleBackfill = (workspace, currentSessionId) => {
    if (workspace === '' || backfilled.has(workspace)) return
    backfilled.add(workspace)
    const timer = setTimeout(() => {
      try {
        const report = backfillWorkspace({ sessionsRoot, workspace, excludeSessionId: currentSessionId, store })
        log.write({ event: 'backfill', workspace, ...report })
        void ensureVectors()
      } catch (error) {
        log.write({ event: 'backfill-failed', workspace, error: String(error?.message ?? error) })
      }
    }, 500)
    timer.unref?.()
  }

  ctx.effect(() => () => {
    store.flush()
  }, 'jiuji: flush card store')

  // Capture: every finished turn becomes zero or more cards.
  ctx.on('session/event', (session, event) => {
    if (!config.enabled || !config.captureEnabled) return
    if (event?.type === 'turn/start') {
      if (buffers.size >= MAX_BUFFERED_TURNS) buffers.clear()
      buffers.set(session.id, { turn: event.data?.turn ?? 0, users: [] })
      return
    }
    if (event?.type === 'user/message') {
      // Only real typed input is a memory. Runtime context, skill catalogs, time
      // notices, injected notes, and subagent notices share the user role.
      if (event.data?.source?.kind !== 'user') return
      const text = (event.data?.content ?? [])
        .filter((part) => part?.type === 'text')
        .map((part) => part.text)
        .join('\n')
      if (text.trim() === '') return
      const buffer = buffers.get(session.id) ?? { turn: 0, users: [] }
      buffer.users.push(text)
      buffers.set(session.id, buffer)
      return
    }
    if (event?.type !== 'turn/end') return
    const buffer = buffers.get(session.id)
    buffers.delete(session.id)
    if (buffer === undefined || buffer.users.length === 0) return
    const cards = extractFromTurn({
      users: buffer.users,
      sessionId: session.id,
      workspace: session.header?.cwd ?? '',
      turn: event.data?.turn ?? buffer.turn,
      createdAt: new Date(event.time ?? Date.now()).toISOString(),
    })
    let added = 0
    for (const card of cards) if (store.add(card) === 'added') added++
    if (cards.length > 0) {
      log.write({ event: 'capture', sessionId: session.id, turn: event.data?.turn, cards: cards.length, added })
      void ensureVectors()
    }
  })

  // Recall: insert up to N notes after the claimed user message of the first step.
  ctx.on('agent/pre-step', async ({ agent, messages, step, signal }, next) => {
    const decision = await next()
    if (!config.enabled || !config.recallEnabled) return decision
    if (decision.kind === 'reject' || signal?.aborted === true) return decision
    if (step !== 1) return decision

    const session = agent.session
    const workspace = session.header?.cwd ?? ''
    scheduleBackfill(workspace, session.id)

    const rawQuery = lastUserText(messages)
    // Instructions and echoed memory blocks are not the question; strip them.
    const query = normalizeQuery(rawQuery)
    if (query === '') return decision

    const startedAt = Date.now()
    const run = (async () => {
      const pool = scopeCards({ cards: store.all(), scope: config.scope, sessionId: session.id, workspace })
      const ranked = rankCards({ cards: pool, query })
      let sem = null
      if (semantic.ready && pool.some((card) => semantic.vectors.has(card.id))) {
        const [queryVector] = await semantic.embedder.embed([query])
        const scores = new Map()
        for (const card of pool) {
          const vector = semantic.vectors.get(card.id)
          if (vector !== undefined) scores.set(card.id, cosine(queryVector, vector))
        }
        if (scores.size > 0) {
          const sorted = [...scores.values()].sort((a, b) => b - a)
          sem = { scores, top: sorted[0], margin: sorted[0] - (sorted[1] ?? 0) }
        }
      }
      if (sem === null) return { picked: pickCards({ ranked, maxItems: config.maxItems, charBudget: config.charBudget, minScore: config.minScore }).picked, chars: 0, sem }
      return { picked: hybridPick({ pool, ranked, semantic: sem, config }), chars: 0, sem }
    })()

    let result
    try {
      result = await withDeadline(run, config.timeoutMs)
    } catch (error) {
      log.write({ event: 'recall-error', sessionId: session.id, error: String(error?.message ?? error) })
      return decision
    }

    const elapsedMs = Date.now() - startedAt
    if (result?.timedOut === true) {
      log.write({ event: 'recall', sessionId: session.id, workspace, scope: config.scope, query, injected: false, reason: 'timeout', elapsedMs, timeoutMs: config.timeoutMs })
      return decision
    }
    if (result.picked.length === 0) {
      log.write({ event: 'recall', sessionId: session.id, workspace, scope: config.scope, query, injected: false, reason: 'no-match', elapsedMs, semantic: result.sem !== null })
      return decision
    }

    const ids = result.picked.map((card) => card.id)
    const text = memoryText(result.picked)
    const message = Object.freeze({
      id: randomUUID(),
      role: 'user',
      content: Object.freeze([{ type: 'text', text }]),
      source: Object.freeze({ kind: MEMORY_SOURCE, scope: config.scope, cards: Object.freeze(ids) }),
    })

    const claimedIndex = decision.messages.findLastIndex((item) => messages.includes(item))
    const insertAt = claimedIndex >= 0 ? claimedIndex + 1 : decision.messages.length
    const entered = decision.messages.slice()
    entered.splice(insertAt, 0, message)

    store.markHit(ids, new Date().toISOString())
    log.write({
      event: 'recall',
      sessionId: session.id,
      workspace,
      scope: config.scope,
      query,
      injected: true,
      semantic: result.sem !== null,
      cards: result.picked.map((card) => ({ id: card.id, kind: card.kind, text: card.text })),
      chars: text.length,
      elapsedMs,
    })

    return { ...decision, messages: entered }
  }, { prepend: true })
}
