import { createHash } from 'node:crypto'

export const BACKUP_VERSION = 1

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

function canonical({ version, exportedAt, cards, tombstones }) {
  return JSON.stringify({ version, exportedAt, cards, tombstones })
}

/**
 * 打包一份可迁移的备份：卡片 + 墓碑 + 版本 + 校验和。
 * @returns {{version: number, exportedAt: string, cards: object[], tombstones: object, checksum: string}}
 */
export function buildBackup({ cards, tombstones, now = new Date() }) {
  const body = {
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    cards: Array.isArray(cards) ? cards : [],
    tombstones: {
      ids: Array.isArray(tombstones?.ids) ? tombstones.ids : [],
      keys: Array.isArray(tombstones?.keys) ? tombstones.keys : [],
      texts: Array.isArray(tombstones?.texts) ? tombstones.texts : [],
    },
  }
  return { ...body, checksum: sha256(canonical(body)) }
}

/**
 * 解析并校验备份文件。
 * @returns {{ok: true, data: object} | {ok: false, reason: string}}
 */
export function parseBackup(text) {
  let parsed
  try {
    // 有的编辑器会写 UTF-8 BOM，先去掉
    parsed = JSON.parse(String(text ?? '').replace(/^\uFEFF/, ''))
  } catch {
    return { ok: false, reason: '不是有效的 JSON 文件' }
  }
  if (parsed?.version !== BACKUP_VERSION) {
    return { ok: false, reason: `备份版本不支持：${parsed?.version}（本插件支持 ${BACKUP_VERSION}）` }
  }
  if (!Array.isArray(parsed.cards)) return { ok: false, reason: '缺少 cards 列表' }
  const expected = sha256(canonical(parsed))
  if (parsed.checksum !== expected) return { ok: false, reason: '校验和不匹配，文件可能被改过或损坏' }
  return { ok: true, data: parsed }
}

/**
 * 合并备份：按 id 去重，墓碑取并集；可选整体替换。
 * @returns {{cards: object[], tombstones: object, added: number, skipped: number}}
 */
export function mergeBackup(current, incoming, { replace = false } = {}) {
  const tombstones = {
    ids: new Set([...(current.tombstones?.ids ?? []), ...(incoming.tombstones?.ids ?? [])]),
    keys: new Set([...(current.tombstones?.keys ?? []), ...(incoming.tombstones?.keys ?? [])]),
    texts: new Set([...(current.tombstones?.texts ?? []), ...(incoming.tombstones?.texts ?? [])]),
  }
  const base = replace ? [] : (current.cards ?? [])
  const known = new Set(base.map((card) => card.id))
  let added = 0
  let skipped = 0
  const cards = [...base]
  for (const card of incoming.cards ?? []) {
    if (!card?.id || known.has(card.id)) {
      skipped++
      continue
    }
    // 备份里被删过的东西不要因为导入又回来
    if (tombstones.ids.has(card.id)) {
      skipped++
      continue
    }
    known.add(card.id)
    cards.push(card)
    added++
  }
  return {
    cards,
    tombstones: { ids: [...tombstones.ids], keys: [...tombstones.keys], texts: [...tombstones.texts] },
    added,
    skipped,
  }
}
