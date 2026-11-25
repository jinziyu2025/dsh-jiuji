import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { extractFromTurn } from './extract.js'
import { sameWorkspace } from './paths.js'

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const MAX_FILE_BYTES = 40 * 1024 * 1024
const SESSION_FILE = 'session.v4.jsonl.zstd'
const OUR_SOURCE_KIND = 'jiuji-memory'

function frameOffsets(buffer) {
  const offsets = []
  let cursor = 0
  while ((cursor = buffer.indexOf(MAGIC, cursor)) !== -1) {
    offsets.push(cursor)
    cursor += MAGIC.length
  }
  return offsets
}

function decodeFrame(buffer, start, end) {
  try {
    return zstdDecompressSync(buffer.subarray(start, end)).toString('utf8')
  } catch {
    return ''
  }
}

/** The first frame carries the session header; decoding only it keeps a scan cheap. */
export function readSessionHeader(file) {
  const buffer = readFileSync(file)
  const offsets = frameOffsets(buffer)
  if (offsets.length === 0) return null
  const end = offsets.length > 1 ? offsets[1] : buffer.length
  for (const line of decodeFrame(buffer, offsets[0], end).split('\n')) {
    if (line === '') continue
    try {
      const event = JSON.parse(line)
      if (event.type === 'session') return event
    } catch {
      // Ignore a partial line.
    }
  }
  return null
}

/** Session logs are append-only sequences of independent zstd frames. */
export function decodeSessionLog(file) {
  const buffer = readFileSync(file)
  const offsets = frameOffsets(buffer)
  if (offsets.length === 0) return ''
  const parts = []
  for (let i = 0; i < offsets.length; i++) {
    const start = offsets[i]
    const end = i + 1 < offsets.length ? offsets[i + 1] : buffer.length
    // A partially written trailing frame is expected while a session is live.
    parts.push(decodeFrame(buffer, start, end))
  }
  return parts.join('')
}

function sessionCards({ text, workspace, sessionId, store, paused }) {
  const lines = text.split('\n')
  let cwd = ''
  let turn = 0
  let users = []
  let createdAt = ''
  let added = 0
  let merged = 0
  let matched = false

  const flush = () => {
    if (users.length === 0) return
    // 被开关拦下的回合不重新收编
    if (paused !== undefined && paused.has(`${sessionId}:${turn}`)) {
      users = []
      return
    }
    const cards = extractFromTurn({ users, sessionId, workspace, turn, createdAt })
    for (const card of cards) {
      if (store.add(card) === 'added') added++
      else merged++
    }
    users = []
  }

  for (const line of lines) {
    if (line === '') continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event.type === 'session') {
      cwd = event.cwd ?? ''
      createdAt = typeof event.createdAt === 'number' ? new Date(event.createdAt).toISOString() : ''
      if (workspace !== '' && !sameWorkspace(cwd, workspace)) return null
      matched = true
      continue
    }
    if (event.type === 'turn/start') {
      flush()
      turn = event.data?.turn ?? turn
      continue
    }
    if (event.type === 'user/message') {
      // Only real typed input is a memory; every other user-role message is
      // runtime context, a notice, or our own injected block.
      if (event.data?.source?.kind !== 'user') continue
      const text = (event.data?.content ?? [])
        .filter((part) => part?.type === 'text')
        .map((part) => part.text)
        .join('\n')
      if (text.trim() !== '') users.push(text)
      continue
    }
    if (event.type === 'turn/end') {
      flush()
    }
  }
  flush()
  return matched ? { added, merged, cwd } : null
}

/**
 * Index every stored session of one workspace.
 * Cards are a derived cache: repeated runs merge instead of duplicating.
 */
export function backfillWorkspace({ sessionsRoot, workspace, excludeSessionId, store, paused }) {
  const report = { scanned: 0, matched: 0, added: 0, merged: 0, skipped: 0, error: null }
  if (!existsSync(sessionsRoot)) {
    report.error = 'sessions directory not found: ' + sessionsRoot
    return report
  }
  let workspaceDirs
  try {
    workspaceDirs = readdirSync(sessionsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  } catch (error) {
    report.error = String(error?.message ?? error)
    return report
  }
  for (const directory of workspaceDirs) {
    const sessionDirs = join(sessionsRoot, directory.name)
    let entries
    try {
      entries = readdirSync(sessionDirs, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name === excludeSessionId) continue
      const file = join(sessionDirs, entry.name, SESSION_FILE)
      if (!existsSync(file)) continue
      report.scanned++
      try {
        if (statSync(file).size > MAX_FILE_BYTES) {
          report.skipped++
          continue
        }
        const header = readSessionHeader(file)
        if (header === null) {
          report.skipped++
          continue
        }
        if (workspace !== '' && !sameWorkspace(header.cwd, workspace)) {
          report.skipped++
          continue
        }
        const result = sessionCards({ text: decodeSessionLog(file), workspace, sessionId: entry.name, store, paused })
        if (result === null) continue
        report.matched++
        report.added += result.added
        report.merged += result.merged
      } catch {
        report.skipped++
      }
    }
  }
  store.flush()
  return report
}
