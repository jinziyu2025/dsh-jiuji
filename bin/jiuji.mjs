#!/usr/bin/env node
/**
 * 久记记忆库的本地管理工具（不随插件运行，直接改文件）。
 *
 *   node bin/jiuji.mjs list
 *   node bin/jiuji.mjs rm <卡片 id 或文字片段>
 *   node bin/jiuji.mjs clear
 *
 * 删除会写进 deleted.json（墓碑），否则下次回填会从会话记录里把它重新生成。
 * 墓碑同时按 id 和内容指纹记，抽取规则变了也不会复活。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { contentKey } from '../lib/store.js'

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
const deleted = readJson(tombstoneFile, { version: 2, ids: [], keys: [] })
const tombstoneIds = new Set(Array.isArray(deleted.ids) ? deleted.ids : [])
const tombstoneKeys = new Set(Array.isArray(deleted.keys) ? deleted.keys : [])

const saveTombstones = () => {
  writeJson(tombstoneFile, { version: 2, ids: [...tombstoneIds], keys: [...tombstoneKeys] })
}

const [command, ...rest] = process.argv.slice(2)

if (command === 'list') {
  if (cards.length === 0) console.log('记忆库是空的。')
  cards.forEach((card, index) => {
    console.log(`${String(index + 1).padStart(2)} ${card.id}  [${card.kind}] ${card.text}`)
    console.log(`   来源 ${card.source?.sessionId ?? '?'} 第 ${card.source?.turn ?? '?'} 轮，命中 ${card.stats?.hits ?? 0} 次`)
  })
} else if (command === 'rm') {
  const needle = rest.join(' ').trim()
  if (needle === '') {
    console.error('用法：node bin/jiuji.mjs rm <卡片 id 或文字片段>')
    process.exit(1)
  }
  const victims = cards.filter((card) => card.id === needle || card.text.includes(needle))
  if (victims.length === 0) {
    console.error('没有找到匹配的卡片。')
    process.exit(1)
  }
  for (const card of victims) {
    tombstoneIds.add(card.id)
    tombstoneKeys.add(contentKey(card.text))
    console.log('已删除：' + card.text)
  }
  writeJson(cardsFile, { version: 1, cards: cards.filter((card) => !victims.includes(card)) })
  saveTombstones()
  console.log(`共删除 ${victims.length} 张。墓碑记录在 ${tombstoneFile}`)
} else if (command === 'clear') {
  for (const card of cards) {
    tombstoneIds.add(card.id)
    tombstoneKeys.add(contentKey(card.text))
  }
  writeJson(cardsFile, { version: 1, cards: [] })
  saveTombstones()
  console.log(`已清空 ${cards.length} 张卡片。`)
} else {
  console.log('久记记忆库管理')
  console.log('  node bin/jiuji.mjs list')
  console.log('  node bin/jiuji.mjs rm <卡片 id 或文字片段>')
  console.log('  node bin/jiuji.mjs clear')
  console.log(`数据目录：${dir}`)
}
