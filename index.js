import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { dataDir, normalizeConfig } from './lib/config.js'
import { createStore } from './lib/store.js'
import { createRecallLog } from './lib/log.js'
import { createRecentInjections } from './lib/dedupe.js'
import { extractFromTurn, makeCard, normalizeQuery } from './lib/extract.js'
import { distillText, parseDistillCards, pickDistillMode, streamModelText } from './lib/distill.js'
import {
  buildStatePrompt,
  bumpCounter,
  makeStateCard,
  parseStateText,
  readCounters,
  resetCounter,
  shouldSummarize,
  upsertState,
} from './lib/state.js'
import { findBrief } from './lib/brief.js'
import { sameWorkspace } from './lib/paths.js'
import { buildOnboardingNotice, markOnboarded, onboardingDone } from './lib/onboard.js'
import {
  downloadModel,
  formatModelStatus,
  modelInstalled,
  planModelAction,
  resolveModel,
  writeOverride,
} from './lib/model-manager.js'
import { isSensitive } from './lib/sensitive.js'
import { runDoctor } from './lib/model-doctor.js'
import { createSwitch, findSwitchCommand } from './lib/switch.js'
import { createPausedStore } from './lib/paused.js'
import { handleCommand } from './lib/commands.js'
import { pickCardObjects, rankCards, scopeCards } from './lib/recall.js'
import { backfillWorkspace } from './lib/backfill.js'
import { cosine, loadSemantic } from './lib/semantic.js'
import { relativeTime } from './lib/format.js'

const MEMORY_SOURCE = 'jiuji-memory'
const SWITCH_SOURCE = 'jiuji-switch'
const NOTICE_SOURCE = 'jiuji-notice'
/** 需要 slash 命令服务；缺失时插件整体不激活。 */
export const inject = ['commands']
const KIND_LABEL = { fact: '事实', preference: '偏好', decision: '决定', artifact: '产出' }
const MAX_BUFFERED_TURNS = 64

/**
 * Text of one message's content, tolerating every shape a provider or an older
 * session might have stored: a string, a missing array, or parts without text.
 */
export function messageText(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (part !== null && typeof part === 'object' && typeof part.text === 'string' ? part.text : ''))
    .filter((text) => text !== '')
    .join('\n')
    .trim()
}

/** The last real user text in the batch; our own injected notes are not input. */
function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.role !== 'user') continue
    if (message.source?.kind === MEMORY_SOURCE || message.source?.kind === SWITCH_SOURCE || message.source?.kind === NOTICE_SOURCE) continue
    const text = messageText(message.content)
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
    const age = relativeTime(card.source?.createdAt)
    const source = sourceLabel(card.source) + (age === '' ? '' : `，${age}`)
    lines.push(`${index + 1}. [${kind}] ${card?.text ?? ''}（来源：${source}）`)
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
 * @returns {{cards: object[], candidates: {card: object, score: number}[]}}
 */
function hybridPick({ pool, ranked, semantic, config }) {
  const kwById = new Map(ranked.map((entry) => [entry.card.id, entry.score]))
  const keywordConfident = ranked.some((entry) => entry.score >= config.minScore)
  const semanticConfident = semantic !== null && semantic.top >= config.semanticMinScore && semantic.margin >= config.semanticMargin
  if (!keywordConfident && !semanticConfident) return { cards: [], candidates: [] }

  const candidates = []
  for (const card of pool) {
    const k = kwById.get(card.id) ?? 0
    const s = semantic?.scores.get(card.id) ?? 0
    const passes = k >= config.minScore || (semanticConfident && s >= config.semanticMinScore)
    if (!passes) continue
    candidates.push({ card, score: 0.6 * semNorm(s) + 0.4 * kwNorm(k) })
  }
  candidates.sort((a, b) => b.score - a.score)

  const cards = []
  let chars = 0
  for (const entry of candidates) {
    if (cards.length >= config.maxItems) break
    const length = String(entry.card.text ?? '').length
    if (chars + length > config.charBudget) continue
    cards.push(entry.card)
    chars += length
  }
  return { cards, candidates }
}

/** Keyword-only selection, normalized to plain cards for the shared code path. */
function keywordPick({ ranked, config }) {
  return {
    cards: pickCardObjects({ ranked, maxItems: config.maxItems, charBudget: config.charBudget, minScore: config.minScore }),
    candidates: ranked.slice(0, 3),
  }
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
  const recent = createRecentInjections(config.dedupeTurns)
  const toggle = createSwitch(join(dir, 'switch.json'), { capture: config.captureEnabled, recall: config.recallEnabled })
  const paused = createPausedStore(join(dir, 'paused.jsonl'))
  const semantic = { ready: false, embedder: null, vectors: new Map() }
  /** provider/model actually used by the session, so distillation avoids its own routing config. */
  const targets = new Map()
  const briefShown = new Set()
  let indexing = false
  let preSteps = 0
  let sessionEvents = 0
  /** Set while `/jiuji model` downloads, so status can report progress. */
  let downloading = null

  // A model chosen through `/jiuji model` outranks the patch config, so users
  // never have to edit YAML to switch sizes.
  config.semanticModel = resolveModel(dir, config.semanticModel)

  log.write({
    event: 'activate',
    build: 15,
    active: config.enabled,
    preset: config.preset,
    scope: config.scope,
    maxItems: config.maxItems,
    charBudget: config.charBudget,
    minScore: config.minScore,
    timeoutMs: config.timeoutMs,
    dedupeTurns: config.dedupeTurns,
    selfCheckMinutes: config.selfCheckMinutes,
    switch: { capture: toggle.capture, recall: toggle.recall, workspaces: Object.keys(toggle.state().workspaces).length },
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
      log.write({ event: 'semantic-ready', model: config.semanticModel })
      await ensureVectors()
    }, 400)
    timer.unref?.()
  }

  /** Swap the embedder in place: no restart, no stale vectors left behind. */
  const switchModel = async (model) => {
    if (config.semanticRuntime === '') return false
    semantic.ready = false
    semantic.embedder = null
    semantic.vectors.clear()
    const embedder = await loadSemantic({
      runtimePath: config.semanticRuntime,
      model,
      cacheDir: config.semanticCacheDir,
      remoteHost: config.semanticRemoteHost,
      log,
    })
    if (embedder === null) return false
    config.semanticModel = model
    semantic.embedder = embedder
    semantic.ready = true
    writeOverride(dir, model)
    log.write({ event: 'model-switched', model })
    await ensureVectors()
    return true
  }

  /**
   * `/jiuji model <id>`: decide synchronously so the command can answer at once,
   * then download in the background and report progress through the log.
   */
  const startModelDownload = (choiceId) => {
    const plan = planModelAction({
      runtimePath: config.semanticRuntime,
      cacheDir: config.semanticCacheDir,
      choiceId,
    })
    if (!plan.ok) return { kind: 'error', text: plan.reason }
    if (plan.action === 'none') {
      return { kind: 'success', text: '保持只用字面检索。要彻底关掉语义，把 semanticEnabled 设为 false。' }
    }
    if (plan.action === 'already') {
      void switchModel(plan.choice.model).then((ok) => {
        log.write({ event: ok ? 'model-switched' : 'model-switch-failed', model: plan.choice.model })
      })
      return { kind: 'success', text: `模型已在本地，正在切换：${plan.choice.model}` }
    }
    if (downloading !== null) {
      return { kind: 'error', text: `已经在下载 ${downloading.model} 了（${downloading.percent}%），等它完成。` }
    }

    const choice = plan.choice
    downloading = { model: choice.model, percent: 0 }
    log.write({ event: 'model-download-start', model: choice.model, sizeMB: choice.sizeMB })
    void (async () => {
      try {
        await downloadModel({
          cacheDir: config.semanticCacheDir,
          model: choice.model,
          remoteHost: config.semanticRemoteHost,
          onProgress: (done, total) => {
            if (total > 0) downloading.percent = Math.min(99, Math.floor((done / total) * 100))
          },
        })
        downloading = null
        const ok = await switchModel(choice.model)
        log.write({ event: ok ? 'model-download-done' : 'model-switch-failed', model: choice.model })
      } catch (error) {
        downloading = null
        log.write({ event: 'model-download-failed', model: choice.model, error: String(error?.message ?? error).slice(0, 200) })
      }
    })()
    return {
      kind: 'success',
      text: `开始下载 ${choice.model}（约 ${choice.sizeMB} MB）。完成后会自动切换并重建索引；随时打 /jiuji model 看进度。`,
    }
  }

  startSemantic()

  // 启动自检：钩子改名或失效时插件会静默无反应，这里主动留一条告警。
  if (config.selfCheckMinutes > 0) {
    const timer = setTimeout(() => {
      if (preSteps === 0) {
        log.write({
          event: 'self-check',
          ok: false,
          reason: 'no-pre-step',
          minutes: config.selfCheckMinutes,
          hint: '这段时间内没有任何对话触发钩子。可能插件未生效，或 DSH 升级后事件名变了。',
        })
      } else if (sessionEvents === 0) {
        log.write({
          event: 'self-check',
          ok: false,
          reason: 'no-session-event',
          minutes: config.selfCheckMinutes,
          hint: '召回钩子在工作，但会话事件没被捕获——记忆可能不会写入。',
        })
      }
    }, config.selfCheckMinutes * 60 * 1000)
    timer.unref?.()
  }

  const scheduleBackfill = (workspace, currentSessionId) => {
    if (workspace === '' || backfilled.has(workspace)) return
    backfilled.add(workspace)
    const timer = setTimeout(() => {
      try {
        const report = backfillWorkspace({ sessionsRoot, workspace, excludeSessionId: currentSessionId, store, paused: paused.loadSet() })
        log.write({ event: 'backfill', workspace, ...report })
        void ensureVectors()
      } catch (error) {
        log.write({ event: 'backfill-failed', workspace, error: String(error?.message ?? error) })
      }
    }, 500)
    timer.unref?.()
  }

  const resolveTarget = (sessionId) => {
    if (config.distillProvider !== '' && config.distillModel !== '') {
      return { provider: config.distillProvider, model: config.distillModel }
    }
    return targets.get(sessionId) ?? null
  }

  /** Insert one note right after the claimed user batch — the one injection path. */
  const insertNote = ({ decision, messages, text, source }) => {
    const message = Object.freeze({
      id: randomUUID(),
      role: 'user',
      content: Object.freeze([{ type: 'text', text }]),
      source: Object.freeze(source),
    })
    const claimedIndex = decision.messages.findLastIndex((item) => messages.includes(item))
    const insertAt = claimedIndex >= 0 ? claimedIndex + 1 : decision.messages.length
    const entered = decision.messages.slice()
    entered.splice(insertAt, 0, message)
    return { ...decision, messages: entered }
  }

  /** Store distilled candidates under the same rules as the rule extractor. */
  const storeDistilled = (parsed, source) => {
    let added = 0
    for (const item of parsed) {
      if (isSensitive(item.text)) continue
      const card = makeCard({ kind: item.kind, text: item.text, source })
      if (store.add(card) === 'added') added++
    }
    return added
  }

  /**
   * 0.3.0: ask the session's own model to condense one finished turn into cards.
   * Asynchronous on purpose — the turn has already been captured, so a slow or
   * failed call costs nothing but a log line.
   */
  const runDistill = async ({ sessionId, users, turn, createdAt, workspace }) => {
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
    if (llm === undefined || typeof llm?.stream !== 'function') {
      log.write({ event: 'distill-skipped', reason: 'no-llm-service' })
      return
    }
    const target = resolveTarget(sessionId)
    if (target === null || target.model === undefined || target.model === '') {
      log.write({ event: 'distill-skipped', reason: 'no-model', hint: '配置 distillProvider/distillModel，或先发一条消息让插件记住当前模型' })
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), config.distillTimeoutMs)
    timer.unref?.()
    const startedAt = Date.now()
    try {
      const mode = pickDistillMode(users, { mode: config.distillMode, minChars: config.distillMaterialMinChars })
      const result = await distillText({
        llm,
        provider: target.provider,
        model: target.model,
        users,
        mode,
        maxTokens: config.distillMaxTokens,
        reasoningEffort: config.distillReasoning,
        signal: controller.signal,
      })
      const parsed = parseDistillCards(result.text, { max: config.distillMaxPerTurn })
      const added = storeDistilled(parsed, { sessionId, workspace, turn, createdAt })
      log.write({
        event: 'distill', sessionId, turn, provider: target.provider, model: target.model, mode,
        finish: result.finishKind, chars: result.text.length,
        cards: parsed.length, added, elapsedMs: Date.now() - startedAt,
      })
      if (added > 0) void ensureVectors()
    } catch (error) {
      log.write({
        event: 'distill-failed', sessionId, turn,
        error: String(error?.message ?? error).slice(0, 200),
        elapsedMs: Date.now() - startedAt,
      })
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 0.3.8: every N finished turns, let the model rewrite one short workspace
   * state card from the cards that already exist. It never speaks in the
   * conversation; `/jiuji status` shows when it was last written.
   */
  const runStateSummary = async ({ sessionId, workspace }) => {
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
    const target = resolveTarget(sessionId)
    if (llm === undefined || target === null || target.model === undefined || target.model === '') {
      log.write({ event: 'state-skipped', reason: 'no-model' })
      return
    }
    const cards = store.all().filter((card) =>
      card.supersededBy === undefined
      && card.kind !== 'summary'
      && card.state !== true
      && sameWorkspace(card.source?.workspace, workspace)).slice(-30)
    if (cards.length === 0) {
      resetCounter(dir, workspace)
      return
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), config.distillTimeoutMs)
    timer.unref?.()
    const startedAt = Date.now()
    try {
      const result = await streamModelText({
        llm,
        provider: target.provider,
        model: target.model,
        prompt: buildStatePrompt({ cards, brief: findBrief(store.all(), workspace)?.text ?? '', maxChars: config.stateMaxChars }),
        maxTokens: 600,
        reasoningEffort: config.distillReasoning,
        signal: controller.signal,
      })
      const text = parseStateText(result.text, config.stateMaxChars)
      if (text === '') {
        log.write({ event: 'state-empty', finish: result.finishKind, elapsedMs: Date.now() - startedAt })
        return
      }
      upsertState(store, makeStateCard({ text, workspace }))
      store.flush()
      resetCounter(dir, workspace)
      log.write({ event: 'state-written', cards: cards.length, chars: text.length, elapsedMs: Date.now() - startedAt })
    } catch (error) {
      log.write({ event: 'state-failed', error: String(error?.message ?? error).slice(0, 200) })
    } finally {
      clearTimeout(timer)
    }
  }

  ctx.effect(() => () => {
    store.flush()
  }, 'jiuji: flush card store')

  // /jiuji 命令：直接在对话里管理记忆，不产生模型消息。
  ctx.effect(() => {
    try {
      const disposer = ctx.commands.register({
        definitionId: 'dsh-jiuji/jiuji',
        name: 'jiuji',
        description: '管理久记长期记忆：状态、列表、钉住、删除、清空、备份',
        input: { hint: 'status | list | pin <片段> | rm <片段> | clear | export | import <文件>' },
        handler: ({ agent, rawInput }) => handleCommand({
          rawInput,
          workspace: agent?.session?.header?.cwd ?? '',
          store,
          toggle,
          config,
          dir,
          models: {
            status: () => formatModelStatus({
              runtimePath: config.semanticRuntime,
              cacheDir: config.semanticCacheDir,
              currentModel: config.semanticModel,
              downloading,
              semanticEnabled: config.semanticEnabled,
            }),
            start: startModelDownload,
            doctor: () => runDoctor({
              runtimePath: config.semanticRuntime,
              model: config.semanticModel,
              cacheDir: config.semanticCacheDir,
              remoteHost: config.semanticRemoteHost,
              log,
            }),
          },
          stateInfo: (ws) => ({
            enabled: config.stateEnabled,
            every: config.stateEveryTurns,
            count: readCounters(dir)[ws] ?? 0,
            card: store.all().find((card) => card.state === true && sameWorkspace(card.source?.workspace, ws)) ?? null,
          }),
        }),
      })
      log.write({ event: 'command-ready', name: 'jiuji' })
      return disposer
    } catch (error) {
      log.write({ event: 'command-register-failed', error: String(error?.message ?? error) })
      return () => {}
    }
  }, 'jiuji: /jiuji command')

  // Capture: every finished turn becomes zero or more cards.
  ctx.on('session/event', (session, event) => {
    if (!config.enabled) return
    sessionEvents++
    try {
    if (event?.type === 'turn/start') {
      if (buffers.size >= MAX_BUFFERED_TURNS) buffers.clear()
      buffers.set(session.id, { turn: event.data?.turn ?? 0, users: [] })
      return
    }
    if (event?.type === 'user/message') {
      // Only real typed input is a memory. Runtime context, skill catalogs, time
      // notices, injected notes, and subagent notices share the user role.
      if (event.data?.source?.kind !== 'user') return
      const text = messageText(event.data?.content)
      if (text === '') return
      const buffer = buffers.get(session.id) ?? { turn: 0, users: [] }
      buffer.users.push(text)
      buffers.set(session.id, buffer)
      return
    }
    if (event?.type !== 'turn/end') return
    const buffer = buffers.get(session.id)
    buffers.delete(session.id)
    if (buffer === undefined || buffer.users.length === 0) return
    // 开关指令本身不是记忆
    const users = buffer.users.filter((text) => findSwitchCommand(text) === null)
    if (users.length === 0) return
    if (!toggle.effective(session.header?.cwd ?? '').capture) {
      const turn = event.data?.turn ?? buffer.turn
      paused.mark(session.id, turn)
      log.write({ event: 'capture-skipped', sessionId: session.id, turn, reason: 'switch-off' })
      return
    }
    const cards = extractFromTurn({
      users,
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
    // 0.3.0: the model pass runs after the rule pass, and only when asked.
    if (config.distillEnabled) {
      void runDistill({
        sessionId: session.id,
        users,
        turn: event.data?.turn ?? buffer.turn,
        createdAt: new Date(event.time ?? Date.now()).toISOString(),
        workspace: session.header?.cwd ?? '',
      })
    }
    // 0.3.8: count finished turns per workspace; every N-th rewrites the state card.
    if (config.stateEnabled) {
      const workspace = session.header?.cwd ?? ''
      if (shouldSummarize({ count: bumpCounter(dir, workspace), every: config.stateEveryTurns })) {
        void runStateSummary({ sessionId: session.id, workspace })
      }
    }
    } catch (error) {
      // Capture failures are logged, never thrown into the session.
      log.write({
        event: 'hook-error',
        hook: 'session/event',
        error: String(error?.message ?? error).slice(0, 300),
        stack: String(error?.stack ?? '').split('\n').slice(0, 4).join(' | ').slice(0, 600),
      })
    }
  })

  // Recall: insert up to N notes after the claimed user message of the first step.
  ctx.on('agent/pre-step', async ({ agent, messages, step, turn, signal }, next) => {
    const decision = await next()
    preSteps++
    if (!config.enabled) return decision
    try {
    if (decision.kind === 'reject' || signal?.aborted === true) return decision
    if (step !== 1) return decision

    const session = agent.session
    const workspace = session.header?.cwd ?? ''
    scheduleBackfill(workspace, session.id)

    // Remember the routed model so distillation reuses it instead of guessing.
    if (typeof agent.options?.provider === 'string' && agent.options.provider !== '') {
      targets.set(session.id, { provider: agent.options.provider, model: agent.options.model })
    }

    const rawQuery = lastUserText(messages)

    // 「先别记了」「继续记」「关掉记忆」这类短句直接切开关，同时让模型知道结果。
    const command = findSwitchCommand(rawQuery)
    if (command !== null) {
      const state = toggle.apply(command, { workspace, scope: command.scope })
      log.write({ event: 'switch', sessionId: session.id, turn, workspace, label: command.label, scope: command.scope, state })
      const where = command.scope === 'all' ? '全部工作区' : '当前工作区'
      const notice = `【系统】记忆开关已更新：${command.label}（${where}；记录${state.capture ? '开' : '关'} / 召回${state.recall ? '开' : '关'}）。这条指令本身不会写进记忆。`
      return insertNote({ decision, messages, text: notice, source: { kind: SWITCH_SOURCE } })
    }

    // First run only, and only while the local model is still missing: telling a
    // user who already runs the semantic path to install it again is noise.
    if (config.onboardNotice && !onboardingDone(dir)) {
      markOnboarded(dir)
      if (config.semanticEnabled || modelInstalled(config.semanticCacheDir, config.semanticModel)) {
        log.write({
          event: 'onboard-skipped',
          sessionId: session.id,
          reason: config.semanticEnabled ? 'semantic-on' : 'model-installed',
        })
        return decision
      }
      log.write({ event: 'onboard-notice', sessionId: session.id })
      return insertNote({ decision, messages, text: buildOnboardingNotice(), source: { kind: NOTICE_SOURCE } })
    }

    if (!config.recallEnabled || !toggle.effective(workspace).recall) return decision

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
      const picked = sem === null
        ? keywordPick({ ranked, config })
        : hybridPick({ pool, ranked, semantic: sem, config })
      return { ...picked, sem }
    })()

    let result
    try {
      result = await withDeadline(run, config.timeoutMs)
    } catch (error) {
      log.write({ event: 'recall-error', sessionId: session.id, error: String(error?.message ?? error) })
      return decision
    }

    const elapsedMs = Date.now() - startedAt
    const candidates = (result?.candidates ?? []).slice(0, 3).map((entry) => ({ id: entry.card.id, score: Number(Number(entry.score).toFixed(2)) }))

    if (result?.timedOut === true) {
      log.write({ event: 'recall', sessionId: session.id, workspace, scope: config.scope, query, injected: false, reason: 'timeout', elapsedMs, timeoutMs: config.timeoutMs })
      return decision
    }

    // Never inject a credential, even if an old card slipped through capture.
    let picked = result.cards
    const sensitive = picked.filter((card) => isSensitive(card?.text ?? ''))
    if (sensitive.length > 0) {
      picked = picked.filter((card) => !isSensitive(card?.text ?? ''))
      log.write({ event: 'redacted', sessionId: session.id, cards: sensitive.map((card) => card.id) })
    }

    // 0.3.2: the workspace brief leads the first step of a session, once.
    const brief = config.briefEnabled && !briefShown.has(session.id)
      ? findBrief(store.all(), workspace)
      : null

    // Do not repeat the same note turn after turn.
    const beforeDedupe = picked.length
    picked = recent.filter(session.id, picked, turn)
    if (brief != null && !isSensitive(brief.text)) {
      picked = [brief, ...picked.filter((card) => card.id !== brief.id)].slice(0, config.maxItems)
    }
    if (config.briefEnabled) briefShown.add(session.id)
    if (picked.length === 0 && beforeDedupe > 0) {
      log.write({ event: 'recall', sessionId: session.id, workspace, scope: config.scope, query, injected: false, reason: 'dedupe', elapsedMs, candidates })
      return decision
    }
    if (picked.length === 0) {
      log.write({
        event: 'recall', sessionId: session.id, workspace, scope: config.scope, query,
        injected: false, reason: 'no-match', elapsedMs, semantic: result.sem !== null, candidates,
      })
      return decision
    }

    const ids = picked.map((card) => card.id)
    const text = memoryText(picked)
    const entered = insertNote({
      decision,
      messages,
      text,
      source: { kind: MEMORY_SOURCE, scope: config.scope, cards: Object.freeze(ids) },
    })

    store.markHit(ids, new Date().toISOString())
    recent.record(session.id, picked, turn)
    log.write({
      event: 'recall',
      sessionId: session.id,
      workspace,
      scope: config.scope,
      query,
      injected: true,
      semantic: result.sem !== null,
      cards: picked.map((card) => ({ id: card.id, kind: card.kind, text: card.text })),
      candidates,
      chars: text.length,
      elapsedMs,
    })

    return entered
    } catch (error) {
      // A bug in this hook must never break the user's turn: log it and continue
      // with the untouched message batch.
      log.write({
        event: 'hook-error',
        hook: 'agent/pre-step',
        error: String(error?.message ?? error).slice(0, 300),
        stack: String(error?.stack ?? '').split('\n').slice(0, 4).join(' | ').slice(0, 600),
      })
      return decision
    }
  }, { prepend: true })
}
