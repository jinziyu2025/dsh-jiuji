import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * 被开关拦下的回合要留档：会话记录里那句话还在，回填如果不认这份清单，
 * 就会把"暂停期间不写入"重新写回来。
 */
export function createPausedStore(file) {
  /** @returns {Set<string>} `${sessionId}:${turn}` */
  function loadSet() {
    const set = new Set()
    if (!existsSync(file)) return set
    try {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (line.trim() === '') continue
        try {
          const entry = JSON.parse(line)
          if (typeof entry?.sessionId === 'string' && Number.isFinite(entry?.turn)) {
            set.add(`${entry.sessionId}:${entry.turn}`)
          }
        } catch {
          // 忽略半行
        }
      }
    } catch {
      // 读不到就当没有
    }
    return set
  }

  function mark(sessionId, turn) {
    if (typeof sessionId !== 'string' || !Number.isFinite(turn)) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      appendFileSync(file, JSON.stringify({ sessionId, turn, at: new Date().toISOString() }) + '\n', 'utf8')
    } catch {
      // 写不进去也不影响当前回合
    }
  }

  return { mark, loadSet, file }
}
