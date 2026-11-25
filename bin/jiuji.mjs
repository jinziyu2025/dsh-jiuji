#!/usr/bin/env node
/**
 * 久记记忆库的本地管理工具（不随插件运行，直接改文件）。
 *
 *   node bin/jiuji.mjs list                 列出全部卡片（★ = 已钉住）
 *   node bin/jiuji.mjs pin <id 或片段>      钉住：不被 clear、不被取代
 *   node bin/jiuji.mjs unpin <id 或片段>    取消钉住
 *   node bin/jiuji.mjs rm <id 或片段>       删除（钉住的会被跳过，加 --force 强删）
 *   node bin/jiuji.mjs clear [--force]     清空（默认保留钉住的）
 *
 * 日常其实不用跑这些：在对话里给那句话加（标记）/（不标记）就够了。
 * 删除会写墓碑，否则下次回填会从会话记录里把它重新生成。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { contentKey } from '../lib/store.js'
import { buildBackup, mergeBackup, parseBackup } from '../lib/backup.js'

const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== ''
  ? process.env.DSH_HOME
  : join(homedir(), '.dsh')
const dir = join(home, 'jiuji', 'cards')
const cardsFile = join(dir, 'cards.json')
const tombstoneFile = join(dir, 'deleted.json')

const readJson = (file, fallback) => {
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

const writeJson = (file, value) => {
  mkdirSync(dir, { recursive: true })
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(value))
  renameSync(tmp, file)
}

const state = readJson(cardsFile, { version: 1, cards: [] })
const cards = Array.isArray(state.cards) ? state.cards : []
const deleted = readJson(tombstoneFile, { version: 3, ids: [], keys: [], texts: [] })
const tombstoneIds = new Set(Array.isArray(deleted.ids) ? deleted.ids : [])
const tombstoneKeys = new Set(Array.isArray(deleted.keys) ? deleted.keys : [])
const tombstoneTexts = new Set(Array.isArray(deleted.texts) ? deleted.texts : [])

const saveCards = () => writeJson(cardsFile, { version: 1, cards })
const saveTombstones = () => writeJson(tombstoneFile, { version: 3, ids: [...tombstoneIds], keys: [...tombstoneKeys], texts: [...tombstoneTexts] })

const args = process.argv.slice(2)
const force = args.includes('--force')
const [command, ...rest] = args.filter((value) => value !== '--force')
const needle = rest.join(' ').trim()

const match = (value) => cards.filter((card) => card.id === value || card.text.includes(value))

const commandName = command

if (commandName === 'list') {
  if (cards.length === 0) console.log('记忆库是空的。')
  cards.forEach((card, index) => {
    const star = card.pinned ? '★' : ' '
    const superseded = card.supersededBy ? '⊘ ' : ''
    console.log(`${String(index + 1).padStart(2)} ${star} ${superseded}[${card.kind}] ${card.text}`)
    console.log(`    id ${card.id}，来源 ${card.source?.sessionId ?? '?'} 第 ${card.source?.turn ?? '?'} 轮，命中 ${card.stats?.hits ?? 0} 次`)
  })
} else if (commandName === 'pin' || commandName === 'unpin') {
  if (needle === '') {
    console.error(`用法：node bin/jiuji.mjs ${commandName} <id 或文字片段>`)
    process.exit(1)
  }
  const victims = match(needle)
  if (victims.length === 0) {
    console.error('没有找到匹配的卡片。')
    process.exit(1)
  }
  for (const card of victims) {
    if (commandName === 'pin') card.pinned = true
    else delete card.pinned
  }
  saveCards()
  console.log(`${commandName === 'pin' ? '已钉住' : '已取消钉住'} ${victims.length} 张：`)
  for (const card of victims) console.log('  · ' + card.text)
} else if (commandName === 'rm') {
  if (needle === '') {
    console.error('用法：node bin/jiuji.mjs rm <id 或文字片段> [--force]')
    process.exit(1)
  }
  const victims = match(needle)
  if (victims.length === 0) {
    console.error('没有找到匹配的卡片。')
    process.exit(1)
  }
  const blocked = victims.filter((card) => card.pinned)
  if (blocked.length > 0 && !force) {
    console.error('这些卡片已钉住，删不掉（加 --force 强制删）：')
    for (const card of blocked) console.error('  ★ ' + card.text)
    process.exit(1)
  }
  for (const card of victims) {
    tombstoneIds.add(card.id)
    tombstoneKeys.add(contentKey(card.text))
    tombstoneTexts.add(card.text)
    const index = cards.indexOf(card)
    if (index >= 0) cards.splice(index, 1)
    console.log('已删除：' + card.text)
  }
  saveCards()
  saveTombstones()
} else if (commandName === 'clear') {
  const removed = force ? cards.slice() : cards.filter((card) => !card.pinned)
  for (const card of removed) {
    tombstoneIds.add(card.id)
    tombstoneKeys.add(contentKey(card.text))
    tombstoneTexts.add(card.text)
  }
  const kept = force ? [] : cards.filter((card) => card.pinned)
  cards.length = 0
  cards.push(...kept)
  saveCards()
  saveTombstones()
  console.log(`已清空 ${removed.length} 张，保留钉住的 ${kept.length} 张。`)
} else if (commandName === 'export') {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
  const target = needle === '' ? join(process.cwd(), `jiuji-backup-${stamp}.json`) : needle
  const backup = buildBackup({
    cards,
    tombstones: { ids: [...tombstoneIds], keys: [...tombstoneKeys], texts: [...tombstoneTexts] },
  })
  writeFileSync(target, JSON.stringify(backup, null, 1), 'utf8')
  console.log(`已导出 ${cards.length} 张卡片到：${target}`)
  console.log('这个文件可以拷到别的电脑，用 import 恢复。')
} else if (commandName === 'import') {
  if (needle === '') {
    console.error('用法：node bin/jiuji.mjs import <备份文件> [--replace]')
    process.exit(1)
  }
  if (!existsSync(needle)) {
    console.error('找不到备份文件：' + needle)
    process.exit(1)
  }
  const parsed = parseBackup(readFileSync(needle, 'utf8'))
  if (!parsed.ok) {
    console.error('导入失败：' + parsed.reason)
    process.exit(1)
  }
  const merged = mergeBackup(
    { cards, tombstones: { ids: [...tombstoneIds], keys: [...tombstoneKeys], texts: [...tombstoneTexts] } },
    parsed.data,
    { replace: force },
  )
  cards.length = 0
  cards.push(...merged.cards)
  tombstoneIds.clear()
  tombstoneKeys.clear()
  tombstoneTexts.clear()
  for (const id of merged.tombstones.ids) tombstoneIds.add(id)
  for (const key of merged.tombstones.keys) tombstoneKeys.add(key)
  for (const text of merged.tombstones.texts) tombstoneTexts.add(text)
  saveCards()
  saveTombstones()
  console.log(`导入完成：新增 ${merged.added} 张，跳过 ${merged.skipped} 张（重复或已删除），当前共 ${cards.length} 张。`)
  if (force) console.log('（使用了 --replace：原有卡片已被备份内容替换）')
} else {
  console.log('久记记忆库管理')
  console.log('  node bin/jiuji.mjs list')
  console.log('  node bin/jiuji.mjs pin <id 或片段>')
  console.log('  node bin/jiuji.mjs unpin <id 或片段>')
  console.log('  node bin/jiuji.mjs rm <id 或片段> [--force]')
  console.log('  node bin/jiuji.mjs clear [--force]')
  console.log('  node bin/jiuji.mjs export [文件路径]')
  console.log('  node bin/jiuji.mjs import <备份文件> [--replace]')
  console.log(`数据目录：${dir}`)
  console.log('提示：在对话里给那句话加（标记）/（不标记）即可，不用跑命令。')
}

