import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Plain JSON card store. Cards are a derived cache, so a deletion has to be
 * remembered: otherwise the next backfill would recreate the card from the very
 * session log it came from. `deleted.json` holds those tombstones.
 */
export function createStore(dir, { maxCards = 3000 } = {}) {
  const file = join(dir, 'cards.json')
  const tombstoneFile = join(dir, 'deleted.json')
  let state
  let knownMtime = -1
  let saveTimer

  function mtimeOf() {
    try {
      return statSync(file).mtimeMs
    } catch {
      return 0
    }
  }

  function read() {
    if (!existsSync(file)) return { version: 1, cards: [] }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      return { version: 1, cards: Array.isArray(parsed?.cards) ? parsed.cards : [] }
    } catch {
      return { version: 1, cards: [] }
    }
  }

  /** Read tombstones fresh: a CLI or a hand edit may have changed them. */
  function tombstones() {
    if (!existsSync(tombstoneFile)) return { ids: new Set(), keys: new Set() }
    try {
      const parsed = JSON.parse(readFileSync(tombstoneFile, 'utf8'))
      return {
        ids: new Set(Array.isArray(parsed?.ids) ? parsed.ids : []),
        keys: new Set(Array.isArray(parsed?.keys) ? parsed.keys : []),
      }
    } catch {
      return { ids: new Set(), keys: new Set() }
    }
  }

  function saveTombstones({ ids, keys }) {
    try {
      mkdirSync(dir, { recursive: true })
      const tmp = tombstoneFile + '.tmp'
      writeFileSync(tmp, JSON.stringify({ version: 2, ids: [...ids], keys: [...keys] }))
      renameSync(tmp, tombstoneFile)
    } catch {
      // See saveNow.
    }
  }

  /**
   * A tombstone is matched two ways. The id depends on the current normalization
   * rules, so a rule change would otherwise let a deleted card come back; the
   * content key survives that.
   */
  function isDeleted(card) {
    const marked = tombstones()
    return marked.ids.has(card.id) || marked.keys.has(contentKey(card.text))
  }

  /** Reload when the file changed on disk, so external edits and deletions take effect. */
  function load() {
    const mtime = mtimeOf()
    if (state === undefined || mtime !== knownMtime) {
      state = read()
      knownMtime = mtime
    }
    return state
  }

  function saveNow() {
    const current = load()
    try {
      mkdirSync(dir, { recursive: true })
      const tmp = file + '.tmp'
      writeFileSync(tmp, JSON.stringify(current))
      renameSync(tmp, file)
      knownMtime = mtimeOf()
    } catch {
      // A failed save must never break a conversation step.
    }
  }

  function saveSoon() {
    if (saveTimer !== undefined) return
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      saveNow()
    }, 250)
    saveTimer.unref?.()
  }

  /** @returns {readonly object[]} every card in the store. */
  function all() {
    return load().cards
  }

  /**
   * Add one card; an identical text only bumps the mention counter.
   * @returns {'added' | 'merged' | 'deleted'}
   */
  function add(card) {
    if (isDeleted(card)) return 'deleted'
    const current = load()
    const existing = current.cards.find((item) => item.id === card.id)
    if (existing !== undefined) {
      existing.stats ||= { mentions: 1, hits: 0, lastHitAt: null }
      existing.stats.mentions = (existing.stats.mentions ?? 1) + 1
      existing.stats.lastMentionAt = card.source.createdAt
      saveSoon()
      return 'merged'
    }
    current.cards.push(card)
    if (current.cards.length > maxCards) {
      current.cards.sort((a, b) => (b.source?.createdAt ?? '').localeCompare(a.source?.createdAt ?? ''))
      current.cards.length = maxCards
    }
    saveSoon()
    return 'added'
  }

  function remove(id) {
    const current = load()
    const index = current.cards.findIndex((item) => item.id === id)
    if (index === -1) return false
    const [removed] = current.cards.splice(index, 1)
    const marked = tombstones()
    marked.ids.add(id)
    marked.keys.add(contentKey(removed.text))
    saveTombstones(marked)
    saveSoon()
    return true
  }

  /** Clear everything except pinned notes, and remember it, so no rebuild brings it back. */
  function clear({ force = false } = {}) {
    const current = load()
    const removed = current.cards.filter((card) => force || !card.pinned)
    const kept = force ? [] : current.cards.filter((card) => card.pinned)
    const marked = tombstones()
    for (const card of removed) {
      marked.ids.add(card.id)
      marked.keys.add(contentKey(card.text))
    }
    saveTombstones(marked)
    state = { version: 1, cards: kept }
    saveNow()
    return { removed: removed.length, kept: kept.length }
  }

  /** Record that a card was actually injected. */
  function markHit(ids, at) {
    const current = load()
    for (const id of ids) {
      const card = current.cards.find((item) => item.id === id)
      if (card === undefined) continue
      card.stats ||= { mentions: 1, hits: 0, lastHitAt: null }
      card.stats.hits = (card.stats.hits ?? 0) + 1
      card.stats.lastHitAt = at
    }
    saveSoon()
  }

  return { all, add, remove, clear, markHit, flush: saveNow, file, tombstoneFile }
}

/** Stable card identity from its normalized text. */
export function cardId(normalizedText) {
  return 'card-' + createHash('sha1').update(normalizedText).digest('hex').slice(0, 16)
}

/** Tombstone key that does not depend on normalization rules. */
export function contentKey(text) {
  return 'text-' + createHash('sha1').update(String(text ?? '').trim()).digest('hex').slice(0, 16)
}
