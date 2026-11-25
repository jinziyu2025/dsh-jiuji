import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { normalizeWorkspace } from './paths.js'

const DEFAULTS = { capture: true, recall: true }

/** 短句触发词；长句里顺带提到"关掉"不算。 */
const PAUSE_CAPTURE = /^(先)?(别记了|不用记了|不要记了|暂停记录|停止记录|记忆先暂停|先暂停记忆)$/
const RESUME_CAPTURE = /^(继续记|接着记|恢复记录|开始记|记忆恢复|继续记忆)$/
const PAUSE_ALL = /^(关掉记忆|把记忆关了|记忆关了|记忆全关|先关掉记忆)$/
const RESUME_ALL = /^(打开记忆|开启记忆|记忆打开|恢复记忆)$/
/** 说"所有工作区/全局"时，改的是全局开关。 */
const SCOPE_ALL = /所有工作区|全部工作区|每个工作区|全局/
const SCOPE_WORDS = /所有工作区|全部工作区|每个工作区|全局|都/g

/** 去掉标点与空白，方便短句匹配。 */
function normalize(text) {
  return String(text ?? '')
    .replace(/[\s\u3000]/g, '')
    .replace(/[。！!？?，,、；;：:""''「」『』（）()]/g, '')
}

/**
 * 从一句话里读出开关意图。
 * @returns {{capture?: boolean, recall?: boolean, label: string, scope: 'workspace' | 'all'} | null}
 */
export function parseSwitchCommand(text) {
  const value = normalize(text)
  if (value.length > 20) return null
  const scope = SCOPE_ALL.test(value) ? 'all' : 'workspace'
  const core = value.replace(SCOPE_WORDS, '')
  if (PAUSE_ALL.test(core)) return { capture: false, recall: false, label: '记录和召回都关', scope }
  if (RESUME_ALL.test(core)) return { capture: true, recall: true, label: '记录和召回都恢复', scope }
  if (PAUSE_CAPTURE.test(core)) return { capture: false, label: '暂停记录', scope }
  if (RESUME_CAPTURE.test(core)) return { capture: true, label: '恢复记录', scope }
  return null
}

/** 逐行/逐句找开关词：宿主可能在同一回合里追加说明文字。 */
export function findSwitchCommand(text) {
  const whole = parseSwitchCommand(text)
  if (whole !== null) return whole
  const chunks = String(text ?? '').split(/[\r\n。！!？?]+/)
  for (const chunk of chunks) {
    const found = parseSwitchCommand(chunk)
    if (found !== null) return found
  }
  return null
}

/**
 * 持久化的运行时开关。全局一份，工作区各一份覆盖：说"先别记了"只关当前工作区。
 */
export function createSwitch(file, defaults = DEFAULTS) {
  let state = { ...defaults, workspaces: {} }
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      state = {
        capture: typeof parsed.capture === 'boolean' ? parsed.capture : defaults.capture,
        recall: typeof parsed.recall === 'boolean' ? parsed.recall : defaults.recall,
        workspaces: parsed.workspaces !== null && typeof parsed.workspaces === 'object' ? parsed.workspaces : {},
      }
    } catch {
      state = { ...defaults, workspaces: {} }
    }
  }

  function save() {
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = file + '.tmp'
      writeFileSync(tmp, JSON.stringify(state))
      renameSync(tmp, file)
    } catch {
      // 内存里生效即可
    }
  }

  function keyOf(workspace) {
    return normalizeWorkspace(workspace)
  }

  /** 某个工作区当前真正生效的开关（工作区覆盖优先，其次全局）。 */
  function effective(workspace) {
    const key = keyOf(workspace)
    const local = key === '' ? undefined : state.workspaces[key]
    return {
      capture: typeof local?.capture === 'boolean' ? local.capture : state.capture,
      recall: typeof local?.recall === 'boolean' ? local.recall : state.recall,
    }
  }

  /**
   * 应用一次开关变更。
   * 全局指令（scope: 'all'）会清掉所有工作区覆盖——它是"现在就全按这个来"，
   * 否则全局关闭会被某个工作区之前的"继续记"顶掉。
   * @param {{capture?: boolean, recall?: boolean}} patch
   * @param {{workspace?: string, scope?: 'workspace' | 'all'}} target
   */
  function apply(patch, target = {}) {
    const key = keyOf(target.workspace)
    if (target.scope === 'all' || key === '') {
      if (typeof patch.capture === 'boolean') state.capture = patch.capture
      if (typeof patch.recall === 'boolean') state.recall = patch.recall
      if (target.scope === 'all') state.workspaces = {}
    } else {
      const local = { ...state.workspaces[key] }
      if (typeof patch.capture === 'boolean') local.capture = patch.capture
      if (typeof patch.recall === 'boolean') local.recall = patch.recall
      state.workspaces[key] = local
    }
    save()
    return effective(target.workspace)
  }

  return {
    get capture() {
      return state.capture
    },
    get recall() {
      return state.recall
    },
    state() {
      return { capture: state.capture, recall: state.recall, workspaces: { ...state.workspaces } }
    },
    effective,
    apply,
  }
}

