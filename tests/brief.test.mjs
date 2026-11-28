import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createStore } from '../lib/store.js'
import { buildBrief, briefId, findBrief, upsertBrief } from '../lib/brief.js'

const card = (text, { at = '2026-01-01T00:00:00.000Z', workspace = 'D:\\p', kind = 'decision', pinned } = {}) => ({
  id: 'card-' + Math.abs(text.split('').reduce((sum, ch) => sum * 31 + ch.charCodeAt(0), 7)).toString(16).slice(0, 16),
  kind,
  text,
  source: { sessionId: 's', workspace, turn: 1, createdAt: at },
  terms: [],
  vector: null,
  stats: { mentions: 1, hits: 0, lastHitAt: null },
  version: 1,
  ...(pinned ? { pinned: true } : {}),
})

test('摘要先放钉住的，再放最近的，只取本工作区', () => {
  const cards = [
    card('以后界面都用深色', { pinned: true, kind: 'preference', at: '2026-01-01T00:00:00.000Z' }),
    card('配色定为雾霾蓝到紫罗兰的渐变', { at: '2026-03-01T00:00:00.000Z' }),
    card('登录方式定为手机号', { at: '2026-02-01T00:00:00.000Z' }),
    card('别的项目的事情', { workspace: 'D:\\other' }),
  ]
  const brief = buildBrief(cards, { workspace: 'D:\\p' })
  assert.equal(brief.kind, 'summary')
  assert.equal(brief.pinned, true)
  assert.ok(brief.text.includes('[偏好] 以后界面都用深色'))
  assert.ok(brief.text.includes('[决定] 配色定为雾霾蓝到紫罗兰的渐变'))
  assert.ok(!brief.text.includes('别的项目'))
})

test('摘要先放结论（决定/偏好），再放事实，钉住的最前', () => {
  const cards = [
    card('这是三天前的一条事实记录', { kind: 'fact', at: '2026-03-01T00:00:00.000Z' }),
    card('以后界面都用深色', { kind: 'preference', pinned: true, at: '2026-01-01T00:00:00.000Z' }),
    card('导出先做 PNG', { kind: 'decision', at: '2026-02-01T00:00:00.000Z' }),
  ]
  const brief = buildBrief(cards, { workspace: 'D:\\p' })
  const lines = brief.text.split('\n').slice(1)
  assert.ok(lines[0].includes('以后界面都用深色'))
  assert.ok(lines[1].includes('导出先做 PNG'))
  assert.ok(lines[2].includes('这是三天前的一条事实记录'))
})

test('描述对话本身的卡片不进摘要', () => {
  const cards = [
    card('用户询问记忆功能是否只限当前工作区', { kind: 'fact' }),
    card('我询问了发布流程', { kind: 'fact' }),
    card('导出先做 PNG', { kind: 'decision' }),
  ]
  const brief = buildBrief(cards, { workspace: 'D:\\p' })
  assert.equal(brief.text.split('\n').length, 2)
  assert.ok(brief.text.includes('导出先做 PNG'))
})

test('自动现状卡排在钉住之后、普通结论之前', () => {
  const state = { ...card('项目现状（自动维护）：做到 0.3.8', { kind: 'fact' }), state: true }
  const cards = [
    card('导出先做 PNG', { kind: 'decision', at: '2026-03-01T00:00:00.000Z' }),
    state,
    card('以后界面都用深色', { kind: 'preference', pinned: true }),
  ]
  const lines = buildBrief(cards, { workspace: 'D:\\p' }).text.split('\n').slice(1)
  assert.ok(lines[0].includes('以后界面都用深色'))
  assert.ok(lines[1].includes('做到 0.3.8'))
})

test('超过字数预算的长卡会被跳过，而不是截断', () => {
  const cards = [
    card('短句一号', { at: '2026-03-01T00:00:00.000Z' }),
    card('很'.repeat(200), { at: '2026-02-01T00:00:00.000Z' }),
  ]
  const brief = buildBrief(cards, { workspace: 'D:\\p', charBudget: 60 })
  assert.ok(brief.text.includes('短句一号'))
  assert.ok(!brief.text.includes('很很很'))
})

test('没有卡片时返回 null', () => {
  assert.equal(buildBrief([], { workspace: 'D:\\p' }), null)
  assert.equal(buildBrief([card('别的项目', { workspace: 'D:\\other' })], { workspace: 'D:\\p' }), null)
})

test('同一工作区重复生成只留一张摘要卡', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-brief-'))
  const store = createStore(join(dir, 'cards'))
  store.add(card('配色定为雾霾蓝到紫罗兰的渐变'))
  store.flush()

  const first = buildBrief(store.all(), { workspace: 'D:\\p' })
  upsertBrief(store, first)
  store.add(card('登录方式定为手机号', { at: '2026-04-01T00:00:00.000Z' }))
  store.flush()

  const second = buildBrief(store.all(), { workspace: 'D:\\p' })
  upsertBrief(store, second)
  store.flush()

  const briefs = store.all().filter((item) => item.kind === 'summary')
  assert.equal(briefs.length, 1)
  assert.equal(briefs[0].id, briefId('D:\\p'))
  assert.ok(briefs[0].text.includes('登录方式定为手机号'))
})

test('findBrief 只认本工作区，且不返回已被取代的', () => {  const dir = mkdtempSync(join(tmpdir(), 'jiuji-brief2-'))
  const store = createStore(join(dir, 'cards'))
  store.add(card('配色定为雾霾蓝到紫罗兰的渐变'))
  store.flush()
  const brief = buildBrief(store.all(), { workspace: 'D:\\p' })
  upsertBrief(store, brief)
  store.flush()

  assert.equal(findBrief(store.all(), 'D:\\p')?.id, brief.id)
  assert.equal(findBrief(store.all(), 'D:\\other'), null)

  const marked = store.all().map((item) => ({ ...item, supersededBy: item.id === brief.id ? 'card-x' : undefined }))
  store.replaceAll(marked)
  assert.equal(findBrief(store.all(), 'D:\\p'), null)
})

test('没有摘要卡时 findBrief 返回 null（回归：曾返回 undefined 导致召回崩）', () => {
  assert.equal(findBrief([], 'D:\\p'), null)
  assert.equal(findBrief([card('普通卡片')], 'D:\\p'), null)
})
