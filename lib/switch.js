import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const DEFAULTS = { capture: true, recall: true }

/** 短句触发词；长句里顺带提到"关掉"不算。 */
const PAUSE_CAPTURE = /^(先)?(别记了|不用记了|不要记了|暂停记录|停止记录|记忆先暂停|先暂停记忆)$/
const RESUME_CAPTURE = /^(继续记|接着记|恢复记录|开始记|记忆恢复|继续记忆)$/
const PAUSE_ALL = /^(关掉记忆|把记忆关了|记忆关了|记忆全关|先关掉记忆)$/
const RESUME_ALL = /^(打开记忆|开启记忆|记忆打开|恢复记忆|记忆恢复)$/

/** 去掉标点与空白，方便短句匹配。 */
function normalize(text) {
  return String(text ?? '')
    .replace(/[\s\u3000]/g, '')
    .replace(/[。！!？?，,、；;：:""''「」『』（）()]/g, '')
}

/**
 * 从一句话里读出开关意图。
 * @returns {{capture?: boolean, recall?: boolean, label: string} | null}
 */
export function parseSwitchCommand(text) {
  const value = normalize(text)
  if (value.length > 14) return null
  if (PAUSE_ALL.test(value)) return { capture: false, recall: false, label: '全部关闭' }
  if (RESUME_ALL.test(value)) return { capture: true, recall: true, label: '全部恢复' }
  if (PAUSE_CAPTURE.test(value)) return { capture: false, label: '暂停记录' }
  if (RESUME_CAPTURE.test(value)) return { capture: true, label: '恢复记录' }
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

/** 持久化的运行时开关；配置文件里的 captureEnabled/recallEnabled 作为默认值。 */
export function createSwitch(file, defaults = DEFAULTS) {
  let state = { ...defaults }
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      state = {
        capture: typeof parsed.capture === 'boolean' ? parsed.capture : defaults.capture,
        recall: typeof parsed.recall === 'boolean' ? parsed.recall : defaults.recall,
      }
    } catch {
      state = { ...defaults }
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

  return {
    get capture() {
      return state.capture
    },
    get recall() {
      return state.recall
    },
    state() {
      return { ...state }
    },
    apply(patch) {
      if (typeof patch.capture === 'boolean') state.capture = patch.capture
      if (typeof patch.recall === 'boolean') state.recall = patch.recall
      save()
      return { ...state }
    },
  }
}
