import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildBackup, mergeBackup, parseBackup } from './backup.js'
import { applyPlan, buildPlan, loadPlan, savePlan, undoLast } from './consolidate.js'
import { buildBrief, findBrief, upsertBrief } from './brief.js'
import { relativeTime } from './format.js'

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
  '  /jiuji brief                按当前卡片重建「项目摘要」卡',
  '  /jiuji model                看语义模型状态；model small / model large 下载并切换',
  '  /jiuji model doctor         自检：本地模型跑出来的向量和标定基线一致吗',
  '  /jiuji review               复盘：找出近重复，只出计划不改数据',
  '  /jiuji apply                执行复盘计划（会先自动备份）',
  '  /jiuji undo                 撤销上一次 apply',
].join('\n')

const KIND = { decision: '决定', preference: '偏好', fact: '事实', artifact: '产出', summary: '摘要' }
const ok = (text) => ({ kind: 'success', text })
const fail = (text) => ({ kind: 'error', text })

function formatCard(card, index) {
  const star = card.pinned ? '★ ' : ''
  const superseded = card.supersededBy ? '⊘ ' : ''
  return `${String(index + 1).padStart(2)}. ${star}${superseded}[${KIND[card.kind] ?? card.kind}] ${card.text}`
}

/**
 * `/jiuji` 的处理器：只读或改本地记忆库，不产生模型消息。
 * `model doctor` 要跑一遍模型，所以那一条返回 Promise；其余都是同步返回。
 * @returns {{kind: 'success' | 'error', text: string} | Promise<{kind: 'success' | 'error', text: string}>}
 */
export function handleCommand({ rawInput, workspace, store, toggle, config, dir, models, stateInfo }) {
  const parts = String(rawInput ?? '').trim().split(/\s+/).filter(Boolean)
  const sub = (parts.shift() ?? 'help').toLowerCase()
  const rest = parts.join(' ').trim()

  if (sub === 'help' || sub === '') return ok(HELP)

  if (sub === 'status') {
    const state = toggle.effective(workspace)
    const all = store.all()
    const pinned = all.filter((card) => card.pinned).length
    const hidden = all.filter((card) => card.supersededBy).length
    const lines = [
      `记忆库：${all.length} 张（钉住 ${pinned}，已被取代 ${hidden}）`,
      `当前工作区：${workspace === '' ? '(未知)' : workspace}`,
      `开关：记录${state.capture ? '开' : '关'} / 召回${state.recall ? '开' : '关'}（预设 ${config.preset}）`,
    ]
    if (stateInfo !== undefined) {
      const info = stateInfo(workspace)
      if (!info.enabled) {
        lines.push('现状卡：自动维护未开（stateEnabled: false）')
      } else {
        const when = info.card === null ? '还没生成' : `${relativeTime(info.card.source?.createdAt)}更新，${info.card.text.length} 字`
        lines.push(`现状卡：${when}（每 ${info.every} 轮重写，已累计 ${info.count} 轮）`)
      }
    }
    lines.push(`数据目录：${dir}`)
    return ok(lines.join('\n'))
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

  if (sub === 'model') {
    if (models === undefined) return fail('模型管理没接上，插件可能没加载完。')
    if (rest === '') return ok(models.status())
    if (rest.toLowerCase() === 'doctor') {
      if (models.doctor === undefined) return fail('模型自检没接上，插件可能没加载完。')
      // 自检是异步的（要跑一遍模型），结果必须包成命令契约要的 { kind, text }
      return Promise.resolve(models.doctor()).then((report) => (report.ok ? ok(report.text) : fail(report.text)))
    }
    return models.start(rest.toLowerCase())
  }

  if (sub === 'brief') {
    const card = buildBrief(store.all(), { workspace, charBudget: config.briefCharBudget })
    if (card === null) return fail('这个工作区还没有能汇总的卡片。先聊几句。')
    upsertBrief(store, card)
    store.flush()
    return ok(`已重建「项目摘要」（${card.text.length} 字，新会话开头会带上它）：\n\n${card.text}`)
  }

  if (sub === 'review') {
    const plan = buildPlan(store.all(), { similarity: config.consolidateSimilarity })
    if (plan.ops.length === 0) return ok('复盘完毕：没发现可以合并的近重复卡片。')
    const file = savePlan(dir, plan)
    const preview = plan.ops.slice(0, 5).map((op, index) => [
      `${index + 1}. 保留：${op.keepText}`,
      ...op.dropTexts.map((text) => `   合并掉：${text}`),
    ].join('\n')).join('\n')
    const hidden = plan.ops.length > 5 ? `\n（还有 ${plan.ops.length - 5} 组没显示）` : ''
    return ok([
      `复盘计划：${plan.ops.length} 组可以合并，涉及 ${plan.ops.reduce((n, op) => n + op.dropIds.length, 0)} 张卡。`,
      preview + hidden,
      '',
      '这只是计划，数据没动。确认无误就发 /jiuji apply（会先自动备份，之后能 /jiuji undo）。',
      `计划文件：${file}`,
    ].join('\n'))
  }

  if (sub === 'apply') {
    const plan = loadPlan(dir) ?? buildPlan(store.all(), { similarity: config.consolidateSimilarity })
    if (plan.ops.length === 0) return ok('没有需要合并的卡片。')
    const result = applyPlan({ store, plan, dir })
    store.flush()
    if (result.changed === 0) return ok('计划里的卡片已经不在了，什么都没改。')
    return ok([
      `已合并 ${result.changed} 张（标成"已被取代"，没有删除）。`,
      `改前快照：${result.snapshot}`,
      '不满意就发 /jiuji undo 还原。',
    ].join('\n'))
  }

  if (sub === 'undo') {
    const result = undoLast({ store, dir })
    if (result.file === null) return fail('没有可撤销的快照。')
    store.flush()
    return ok(`已还原到上一次 apply 之前（${result.restored} 张卡片）。`)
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
