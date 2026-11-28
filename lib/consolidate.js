import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sameWorkspace } from './paths.js'
import { tokenize } from './tokenize.js'

const MAX_SNAPSHOTS = 3
/** Consolidation is a review pass, not a crawler: recent cards are enough. */
const MAX_SCAN = 600

function terms(text) {
  return new Set(tokenize(String(text ?? '')))
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const term of a) if (b.has(term)) shared++
  return shared / (a.size + b.size - shared)
}

/**
 * Group near-duplicate cards. Pinned and already-superseded cards never enter a
 * group, so a review can never silently retire something the user protected.
 * @returns {{createdAt: string, ops: object[]}} a plan; nothing is written yet.
 */
export function buildPlan(cards, { now = new Date().toISOString(), similarity = 0.72 } = {}) {
  const active = cards.filter((card) => card.supersededBy === undefined && card.pinned !== true)
  const scan = active.slice(-MAX_SCAN)
  const bags = new Map(scan.map((card) => [card.id, terms(card.text)]))
  const used = new Set()
  const ops = []

  for (let i = 0; i < scan.length; i++) {
    const base = scan[i]
    if (used.has(base.id)) continue
    const group = [base]
    for (let j = i + 1; j < scan.length; j++) {
      const other = scan[j]
      if (used.has(other.id)) continue
      if (other.kind !== base.kind) continue
      if (!sameWorkspace(other.source?.workspace, base.source?.workspace)) continue
      if (jaccard(bags.get(base.id), bags.get(other.id)) < similarity) continue
      group.push(other)
    }
    if (group.length < 2) continue
    // Keep the newest wording: it reflects the user's latest phrasing.
    group.sort((a, b) => String(b.source?.createdAt ?? '').localeCompare(String(a.source?.createdAt ?? '')))
    const [keep, ...drops] = group
    for (const card of group) used.add(card.id)
    ops.push({
      keepId: keep.id,
      keepText: keep.text,
      dropIds: drops.map((card) => card.id),
      dropTexts: drops.map((card) => card.text),
      reason: 'near-duplicate',
    })
  }
  return { createdAt: now, ops }
}

function snapshotDir(dir) {
  return join(dir, 'snapshots')
}

/** Persist the pre-change card list so an apply can be undone exactly. */
function takeSnapshot(dir, cards, now = new Date()) {
  const folder = snapshotDir(dir)
  mkdirSync(folder, { recursive: true })
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  const file = join(folder, `cards-${stamp}.json`)
  writeFileSync(file, JSON.stringify({ version: 1, cards }, null, 2))
  const all = readdirSync(folder).filter((name) => name.startsWith('cards-')).sort()
  for (const name of all.slice(0, Math.max(0, all.length - MAX_SNAPSHOTS))) {
    try {
      unlinkSync(join(folder, name))
    } catch {
      // A snapshot we cannot prune is harmless.
    }
  }
  return file
}

/** Newest snapshot first. */
export function listSnapshots(dir) {
  const folder = snapshotDir(dir)
  if (!existsSync(folder)) return []
  return readdirSync(folder)
    .filter((name) => name.startsWith('cards-') && name.endsWith('.json'))
    .sort()
    .reverse()
    .map((name) => join(folder, name))
}

/**
 * Apply a plan: supersede rather than delete, so `undo` and manual inspection both
 * still have the original wording. Returns the snapshot path for the undo hint.
 */
export function applyPlan({ store, plan, dir, now = new Date().toISOString() }) {
  const cards = structuredClone(store.all())
  const byId = new Map(cards.map((card) => [card.id, card]))
  let changed = 0
  for (const op of plan.ops ?? []) {
    if (byId.has(op.keepId) !== true) continue
    for (const id of op.dropIds ?? []) {
      const card = byId.get(id)
      if (card === undefined || card.pinned === true || card.supersededBy !== undefined) continue
      card.supersededBy = op.keepId
      card.supersededAt = now
      card.supersededReason = 'consolidate'
      changed++
    }
  }
  if (changed === 0) return { changed: 0, snapshot: null }
  const snapshot = takeSnapshot(dir, store.all())
  store.replaceAll(cards)
  return { changed, snapshot }
}

/** Restore the newest snapshot and consume it, so undo twice is not a no-op edit. */
export function undoLast({ store, dir }) {
  const [newest] = listSnapshots(dir)
  if (newest === undefined) return { restored: 0, file: null }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(newest, 'utf8'))
  } catch {
    return { restored: 0, file: newest }
  }
  const cards = Array.isArray(parsed?.cards) ? parsed.cards : []
  store.replaceAll(cards)
  try {
    unlinkSync(newest)
  } catch {
    // Leaving the snapshot behind only makes a second undo possible.
  }
  return { restored: cards.length, file: newest }
}

export function savePlan(dir, plan) {
  const file = join(dir, 'plan.json')
  writeFileSync(file, JSON.stringify(plan, null, 2))
  return file
}

export function loadPlan(dir) {
  const file = join(dir, 'plan.json')
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(parsed?.ops) ? parsed : null
  } catch {
    return null
  }
}
