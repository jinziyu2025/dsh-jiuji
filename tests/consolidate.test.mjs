import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createStore } from '../lib/store.js'
import { applyPlan, buildPlan, listSnapshots, undoLast } from '../lib/consolidate.js'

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

function freshStore() {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-cons-'))
  return { dir, store: createStore(join(dir, 'cards')) }
}

test('近重复进计划：保留较新的说法，其余列为合并', () => {
  const cards = [
    card('配色定为雾霾蓝到紫罗兰的渐变', { at: '2026-01-01T00:00:00.000Z' }),
    card('配色定为雾霾蓝到紫罗兰渐变', { at: '2026-02-01T00:00:00.000Z' }),
    card('登录方式定为手机号', { at: '2026-02-02T00:00:00.000Z' }),
  ]
  const plan = buildPlan(cards)
  assert.equal(plan.ops.length, 1)
  assert.equal(plan.ops[0].keepText, '配色定为雾霾蓝到紫罗兰渐变')
  assert.equal(plan.ops[0].dropIds.length, 1)
})

test('钉住的卡、不同 kind、不同工作区都不参与合并', () => {
  const cards = [
    card('配色定为雾霾蓝到紫罗兰的渐变', { pinned: true }),
    card('配色定为雾霾蓝到紫罗兰渐变'),
    card('按钮不要圆角', { kind: 'preference' }),
    card('按钮不要圆角了', { kind: 'fact' }),
    card('配色定为雾霾蓝到紫罗兰的渐变', { workspace: 'D:\\q' }),
  ]
  const plan = buildPlan(cards)
  // 只剩第 2、5 张同 kind 但工作区不同 → 无可合并
  assert.equal(plan.ops.length, 0)
})

test('apply 只标"已被取代"，并留快照；undo 能原样还原', () => {
  const { dir, store } = freshStore()
  // replaceAll 绕过 add 的"同主题自动取代"，好让复盘面对真实的两张并存卡
  store.replaceAll([
    card('配色定为雾霾蓝到紫罗兰的渐变', { at: '2026-01-01T00:00:00.000Z' }),
    card('配色定为雾霾蓝到紫罗兰渐变', { at: '2026-02-01T00:00:00.000Z' }),
  ])
  store.flush()
  const before = store.all().length

  const plan = buildPlan(store.all())
  assert.equal(plan.ops.length, 1)
  const result = applyPlan({ store, plan, dir })
  assert.equal(result.changed, 1)
  assert.equal(store.all().length, before)
  assert.equal(store.all().filter((item) => item.supersededBy !== undefined).length, 1)
  assert.equal(listSnapshots(dir).length, 1)

  const undone = undoLast({ store, dir })
  assert.equal(undone.restored, before)
  assert.equal(store.all().filter((item) => item.supersededBy !== undefined).length, 0)
  assert.equal(listSnapshots(dir).length, 0)
})

test('没有可合并项时 apply 不改数据、不留快照', () => {
  const { dir, store } = freshStore()
  store.add(card('登录方式定为手机号'))
  store.flush()
  const plan = buildPlan(store.all())
  assert.equal(plan.ops.length, 0)
  const result = applyPlan({ store, plan, dir })
  assert.equal(result.changed, 0)
  assert.equal(result.snapshot, null)
  assert.equal(listSnapshots(dir).length, 0)
})

test('undo 在没有快照时安全返回', () => {
  const { dir, store } = freshStore()
  const result = undoLast({ store, dir })
  assert.equal(result.file, null)
  assert.equal(result.restored, 0)
})

test('新目录首次 replaceAll 也会落盘（回归：曾因 flush 重读而丢写）', () => {
  const { dir, store } = freshStore()
  store.replaceAll([card('登录方式定为手机号')])
  assert.equal(store.all().length, 1)
  assert.equal(createStore(join(dir, 'cards')).all().length, 1)
})
