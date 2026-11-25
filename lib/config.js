import { homedir } from 'node:os'
import { join } from 'node:path'

/** Three presets: how eager the plugin is to inject memory. */
export const PRESETS = Object.freeze({
  conservative: Object.freeze({ maxItems: 1, charBudget: 300, minScore: 1.0, semanticMinScore: 0.62, semanticMargin: 0.1 }),
  balanced: Object.freeze({ maxItems: 3, charBudget: 600, minScore: 0.8, semanticMinScore: 0.55, semanticMargin: 0.05 }),
  aggressive: Object.freeze({ maxItems: 3, charBudget: 800, minScore: 0.6, semanticMinScore: 0.52, semanticMargin: 0.04 }),
})

/** Defaults; the patch layer may override every field. */
export const DEFAULTS = Object.freeze({
  preset: 'balanced',
  enabled: true,
  scope: 'workspace',
  recallEnabled: true,
  captureEnabled: true,
  maxItems: 3,
  charBudget: 600,
  timeoutMs: 300,
  minScore: 0.8,
  /** Turns during which an already-injected note is not repeated (0 disables). */
  dedupeTurns: 3,
  /** 启动自检：这么多分钟内一次钩子都没触发，就在日志里告警（0 关闭）。 */
  selfCheckMinutes: 10,
  semanticEnabled: false,
  semanticRuntime: '',
  semanticModel: 'Xenova/bge-base-zh-v1.5',
  semanticCacheDir: '',
  semanticRemoteHost: 'https://hf-mirror.com',
  semanticMinScore: 0.55,
  semanticMargin: 0.05,
})

const SCOPES = new Set(['session', 'workspace', 'all'])

function toInt(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n))
}

function toNumber(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/**
 * Accept whatever the patch layer supplied and produce a complete, in-range config.
 * A preset only fills fields the caller left unset, so an explicit value always wins.
 */
export function normalizeConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const presetName = Object.hasOwn(PRESETS, source.preset) ? source.preset : DEFAULTS.preset
  const preset = PRESETS[presetName]
  const pick = (key) => (Object.hasOwn(source, key) ? source[key] : preset[key] ?? DEFAULTS[key])
  const config = { ...DEFAULTS, ...source, preset: presetName }

  config.enabled = config.enabled !== false
  config.recallEnabled = config.recallEnabled !== false
  config.captureEnabled = config.captureEnabled !== false
  config.semanticEnabled = config.semanticEnabled === true
  config.scope = SCOPES.has(config.scope) ? config.scope : DEFAULTS.scope
  config.maxItems = clamp(toInt(pick('maxItems'), DEFAULTS.maxItems), 1, 5)
  config.charBudget = clamp(toInt(pick('charBudget'), DEFAULTS.charBudget), 120, 2000)
  config.timeoutMs = clamp(toInt(config.timeoutMs, DEFAULTS.timeoutMs), 50, 2000)
  config.dedupeTurns = clamp(toInt(config.dedupeTurns, DEFAULTS.dedupeTurns), 0, 20)
  config.selfCheckMinutes = clamp(toInt(config.selfCheckMinutes, DEFAULTS.selfCheckMinutes), 0, 120)
  config.minScore = toNumber(pick('minScore'), DEFAULTS.minScore)
  config.semanticMinScore = toNumber(pick('semanticMinScore'), DEFAULTS.semanticMinScore)
  config.semanticMargin = toNumber(pick('semanticMargin'), DEFAULTS.semanticMargin)
  config.semanticRuntime = typeof config.semanticRuntime === 'string' ? config.semanticRuntime : ''
  config.semanticModel = typeof config.semanticModel === 'string' && config.semanticModel !== '' ? config.semanticModel : DEFAULTS.semanticModel
  config.semanticRemoteHost = typeof config.semanticRemoteHost === 'string' ? config.semanticRemoteHost : DEFAULTS.semanticRemoteHost
  config.semanticCacheDir = typeof config.semanticCacheDir === 'string' && config.semanticCacheDir !== ''
    ? config.semanticCacheDir
    : join(dataDir(), 'models')
  return config
}

/** DSH home, then our own data directory. */
export function dataDir() {
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(home, 'jiuji')
}
