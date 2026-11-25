import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

/** Append-only JSONL log; the plugin's only user-visible trace in v0.1. */
export function createRecallLog(dir) {
  const file = join(dir, 'recall.jsonl')
  const recent = []
  let ready = false

  async function ensure() {
    if (ready) return
    try {
      await mkdir(dir, { recursive: true })
    } catch {
      // Keep logging in memory only.
    }
    ready = true
  }

  function write(entry) {
    const record = { time: new Date().toISOString(), ...entry }
    recent.push(record)
    if (recent.length > 200) recent.shift()
    void (async () => {
      await ensure()
      await appendFile(file, JSON.stringify(record) + '\n', 'utf8').catch(() => {})
    })()
  }

  return { write, recent, file }
}
