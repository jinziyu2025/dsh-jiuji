import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sameWorkspace } from './paths.js'
import { sameTopic } from './similarity.js'
import { normalizeText } from './tokenize.js'

/** 包含匹配的最短长度，避免把"配色"这种短句当成整段内容的替身。 */
const MIN_CONTAIN_CHARS = 8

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
    if (!existsSync(tombstoneFile)) return { ids: new Set(), keys: new Set(), texts: new Set() }
    try {
      const parsed = JSON.parse(readFileSync(tombstoneFile, 'utf8'))
      return {
        ids: new Set(Array.isArray(parsed?.ids) ? parsed.ids : []),
        keys: new Set(Array.isArray(parsed?.keys) ? parsed.keys : []),
        texts: new Set(Array.isArray(parsed?.texts) ? parsed.texts : []),
      }
    } catch {
      return { ids: new Set(), keys: new Set(), texts: new Set() }
    }
  }

  function saveTombstones({ ids, keys, texts }) {
    try {
      mkdirSync(dir, { recursive: true })
      const tmp = tombstoneFile + '.tmp'
      writeFileSync(tmp, JSON.stringify({ version: 3, ids: [...ids], keys: [...keys], texts: [...texts] }))
      renameSync(tmp, tombstoneFile)
    } catch {
      // See saveNow.
    }
  }

  /**
   * A tombstone is matched three ways. Ids and content keys catch the same
   * sentence; the text list also catches the same content after re-segmentation.
   */
  function isDeleted(card) {
    const marked = tombstones()
    if (marked.ids.has(card.id) || marked.keys.has(contentKey(card.text))) return true
    const normalized = normalizeText(card.text)
    if (normalized.length < MIN_CONTAIN_CHARS) return false
    for (const text of marked.texts) {
      const other = normalizeText(text)
      if (other.length < MIN_CONTAIN_CHARS) continue
      if (other.includes(normalized) || normalized.includes(other)) return true
    }
    return false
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
    // Write the in-memory state. Reloading here would discard a caller's fresh
    // mutation (replaceAll/clear) whenever the file's mtime looked unchanged.
    const current = state ?? load()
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
   * 同一主题下，新结论把旧结论标成"已被取代"；钉住的不动。
   * 只按"同前缀主题"判断，避免把不同主题的句子误伤。
   */
  function markSuperseded(card, current) {
    for (const other of current.cards) {
      if (other.id === card.id) continue
      if (other.supersededBy !== undefined) continue
      if (other.pinned === true) continue
      if (!sameWorkspace(other.source?.workspace, card.source?.workspace)) continue
      if (!sameTopic(other.text, card.text)) continue
      if (String(other.source?.createdAt ?? '') > String(card.source?.createdAt ?? '')) continue
      other.supersededBy = card.id
      other.supersededAt = card.source?.createdAt ?? null
    }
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
      // 被取代的旧卡片在被重新提及时，如果新文本没有变化，仍保持被取代
      saveSoon()
      return 'merged'
    }
    current.cards.push(card)
    markSuperseded(card, current)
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
    marked.texts.add(removed.text)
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
      marked.texts.add(card.text)
    }
    saveTombstones(marked)
    state = { version: 1, cards: kept }
    saveNow()
    return { removed: removed.length, kept: kept.length }
  }

  /** Replace the whole card list (used by import). */
  function replaceAll(cards) {
    state = { version: 1, cards: Array.isArray(cards) ? cards : [] }
    saveNow()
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

  return { all, add, remove, clear, replaceAll, markHit, flush: saveNow, file, tombstoneFile }
}

/** Stable card identity from its normalized text. */
export function cardId(normalizedText) {
  return 'card-' + createHash('sha1').update(normalizedText).digest('hex').slice(0, 16)
}

/** Tombstone key that does not depend on normalization rules. */
export function contentKey(text) {
  return 'text-' + createHash('sha1').update(String(text ?? '').trim()).digest('hex').slice(0, 16)
}
