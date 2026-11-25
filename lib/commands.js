import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildBackup, mergeBackup, parseBackup } from './backup.js'

const HELP = [
  '久记 · 长期记忆',
  '  /jiuji status              看开关状态和卡片数',
  '  /jiuji list [条数]          列出最近的记忆（默认 10 条）',
  '  /jiuji pin <片段>           钉住（清空和取代都不会动它）',
  '  /jiuji unpin <片段>         取消钉住',
  '  /jiuji rm <片段>            删除一条（钉住的要先 unpin）',
  '  /jiuji clear [--force]      清空（默认保留钉住的）',
  '  /jiuji export [路径]        导出备份',
  '  /jiuji import <路径>        导入备份（合并）',
].join('\n')

const KIND = { decision: '决定', preference: '偏好', fact: '事实', artifact: '产出' }

const ok = (text) => ({ kind: 'success', text })
const fail = (text) => ({ kind: 'error', text })

function formatCard(card, index) {
  const star = card.pinned ? '★ ' : ''
  const superseded = card.supersededBy ? '⊘ ' : ''
  return `${String(index + 1).padStart(2)}. ${star}${superseded}[${KIND[card.kind] ?? card.kind}] ${card.text}`
}

/**
 * `/jiuji` 的处理器：只读或改本地记忆库，不产生模型消息。
 * @returns {{kind: 'success' | 'error', text: string}}
 */
export function handleCommand({ rawInput, workspace, store, toggle, config, dir }) {
  const parts = String(rawInput ?? '').trim().split(/\s+/).filter(Boolean)
  const sub = (parts.shift() ?? 'help').toLowerCase()
  const rest = parts.join(' ').trim()

  if (sub === 'help' || sub === '') return ok(HELP)

  if (sub === 'status') {
    const state = toggle.effective(workspace)
    const all = store.all()
    const pinned = all.filter((card) => card.pinned).length
    const hidden = all.filter((card) => card.supersededBy).length
    return ok([
      `记忆库：${all.length} 张（钉住 ${pinned}，已被取代 ${hidden}）`,
      `当前工作区：${workspace === '' ? '(未知)' : workspace}`,
      `开关：记录${state.capture ? '开' : '关'} / 召回${state.recall ? '开' : '关'}（预设 ${config.preset}）`,
      `数据目录：${dir}`,
    ].join('\n'))
  }

  if (sub === 'list') {
    const limit = Number(rest) > 0 ? Number(rest) : 10
    const all = store.all()
    if (all.length === 0) return ok('记忆库是空的。')
    const shown = all.slice(-limit).reverse()
    return ok([
      `共 ${all.length} 张，最近 ${shown.length} 张：`,
      ...shown.map((card, index) => formatCard(card, index)),
    ].join('\n'))
  }

  if (sub === 'pin' || sub === 'unpin') {
    if (rest === '') return fail(`用法：/jiuji ${sub} <卡片片段>`)
    const victims = store.all().filter((card) => card.text.includes(rest))
    if (victims.length === 0) return fail(`没有找到包含「${rest}」的卡片`)
    for (const card of victims) {
      if (sub === 'pin') card.pinned = true
      else delete card.pinned
    }
    store.flush()
    // store 没有暴露 update，直接改内存对象后落盘
    return ok(`${sub === 'pin' ? '已钉住' : '已取消钉住'} ${victims.length} 张：\n` + victims.map((card) => '· ' + card.text).join('\n'))
  }

  if (sub === 'rm') {
    if (rest === '') return fail('用法：/jiuji rm <卡片片段>')
    const victims = store.all().filter((card) => card.text.includes(rest))
    if (victims.length === 0) return fail(`没有找到包含「${rest}」的卡片`)
    const pinned = victims.filter((card) => card.pinned)
    if (pinned.length > 0) return fail('这些卡片已钉住，先 /jiuji unpin 再删：\n' + pinned.map((card) => '★ ' + card.text).join('\n'))
    for (const card of victims) store.remove(card.id)
    store.flush()
    return ok(`已删除 ${victims.length} 张：\n` + victims.map((card) => '· ' + card.text).join('\n'))
  }

  if (sub === 'clear') {
    const force = rest.includes('--force')
    const result = store.clear({ force })
    store.flush()
    return ok(`已清空 ${result.removed} 张，保留钉住的 ${result.kept} 张。`)
  }

  if (sub === 'export') {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
    const target = rest === '' ? join(process.cwd(), `jiuji-backup-${stamp}.json`) : rest
    const backup = buildBackup({ cards: store.all(), tombstones: readTombstones(dir) })
    writeFileSync(target, JSON.stringify(backup, null, 1), 'utf8')
    return ok(`已导出 ${store.all().length} 张卡片到：${target}`)
  }

  if (sub === 'import') {
    if (rest === '') return fail('用法：/jiuji import <备份文件>')
    if (!existsSync(rest)) return fail('找不到备份文件：' + rest)
    const parsed = parseBackup(readFileSync(rest, 'utf8'))
    if (!parsed.ok) return fail('导入失败：' + parsed.reason)
    const merged = mergeBackup(
      { cards: store.all(), tombstones: readTombstones(dir) },
      parsed.data,
    )
    store.replaceAll(merged.cards)
    writeTombstones(dir, merged.tombstones)
    store.flush()
    return ok(`导入完成：新增 ${merged.added} 张，跳过 ${merged.skipped} 张，当前共 ${merged.cards.length} 张。`)
  }

  return fail(`未知子命令「${sub}」。\n\n` + HELP)
}

function readTombstones(dir) {
  const file = join(dir, 'cards', 'deleted.json')
  if (!existsSync(file)) return { ids: [], keys: [], texts: [] }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return {
      ids: Array.isArray(parsed?.ids) ? parsed.ids : [],
      keys: Array.isArray(parsed?.keys) ? parsed.keys : [],
      texts: Array.isArray(parsed?.texts) ? parsed.texts : [],
    }
  } catch {
    return { ids: [], keys: [], texts: [] }
  }
}

function writeTombstones(dir, tombstones) {
  writeFileSync(
    join(dir, 'cards', 'deleted.json'),
    JSON.stringify({ version: 3, ids: tombstones.ids, keys: tombstones.keys, texts: tombstones.texts }),
    'utf8',
  )
}
