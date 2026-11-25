/**
 * Per-session memory of what was already injected, so the same note does not
 * ride along on every single turn. Window is measured in turns, not minutes.
 */
export function createRecentInjections(window = 3) {
  const bySession = new Map()

  function sessionMap(sessionId) {
    let map = bySession.get(sessionId)
    if (map === undefined) {
      map = new Map()
      bySession.set(sessionId, map)
    }
    return map
  }

  /** Drop cards that went in within the last `window` turns. */
  function filter(sessionId, cards, turn) {
    if (window <= 0) return cards
    const map = bySession.get(sessionId)
    if (map === undefined) return cards
    return cards.filter((card) => {
      const last = map.get(card.id)
      return last === undefined || turn - last >= window
    })
  }

  function record(sessionId, cards, turn) {
    if (window <= 0 || cards.length === 0) return
    const map = sessionMap(sessionId)
    for (const card of cards) map.set(card.id, turn)
    if (map.size > 500) {
      const cutoff = turn - window
      for (const [id, at] of map) if (at < cutoff) map.delete(id)
    }
  }

  function forget(sessionId) {
    bySession.delete(sessionId)
  }

  return { filter, record, forget, size: () => bySession.size }
}
