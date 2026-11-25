import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createStore } from '../lib/store.js'
import { scopeCards } from '../lib/recall.js'
import { sameTopic, similarity } from '../lib/similarity.js'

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

test('同主题判定：同前缀才算，虚词开头不算', () => {
  assert.equal(sameTopic('配色定为雾霾蓝到紫罗兰', '配色改成墨绿色'), true)
  assert.equal(sameTopic('登录用手机号', '登录改成邮箱'), true)
  assert.equal(sameTopic('以后都用深色', '以后别用圆角'), false)
  assert.equal(sameTopic('配色定为蓝紫', '预算三万块'), false)
})

test('相似度：改写的句子分数高，不同主题分数低', () => {
  assert.ok(similarity('配色定为雾霾蓝到紫罗兰的渐变', '配色改为雾霾蓝到紫罗兰渐变') > 0.5)
  assert.ok(similarity('配色定为蓝紫', '预算三万块') < 0.2)
})

test('同主题新结论取代旧结论，召回只给新的', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-sup-'))
  const store = createStore(join(dir, 'cards'))
  const old = card('配色定为雾霾蓝到紫罗兰的渐变', { at: '2026-01-01T00:00:00.000Z' })
  const fresh = card('配色改成墨绿色，不用紫罗兰了', { at: '2026-02-01T00:00:00.000Z' })
  store.add(old)
  store.add(fresh)

  const stored = store.all()
  const oldStored = stored.find((item) => item.id === old.id)
  assert.equal(oldStored.supersededBy, fresh.id)

  const visible = scopeCards({ cards: stored, scope: 'workspace', sessionId: 's', workspace: 'D:\\p' })
  assert.deepEqual(visible.map((item) => item.id), [fresh.id])
})

test('钉住的旧结论不会被取代', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-sup-'))
  const store = createStore(join(dir, 'cards'))
  const pinned = card('配色定为雾霾蓝', { pinned: true })
  store.add(pinned)
  store.add(card('配色改成墨绿色', { at: '2026-02-01T00:00:00.000Z' }))
  assert.equal(store.all().find((item) => item.id === pinned.id).supersededBy, undefined)
})

test('不同工作区不会被互相取代', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-sup-'))
  const store = createStore(join(dir, 'cards'))
  const a = card('配色定为雾霾蓝', { workspace: 'D:\\a' })
  store.add(a)
  store.add(card('配色改成墨绿色', { at: '2026-02-01T00:00:00.000Z', workspace: 'D:\\b' }))
  assert.equal(store.all().find((item) => item.id === a.id).supersededBy, undefined)
})

test('删除长句后，同一内容的短句也不会再进来（包含即算已删）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-sup-'))
  const store = createStore(join(dir, 'cards'))
  const long = card('配色定为雾霾蓝到紫罗兰的渐变，整体低饱和')
  store.add(long)
  store.remove(long.id)

  const short = card('配色定为雾霾蓝到紫罗兰的渐变')
  assert.equal(store.add(short), 'deleted')
  assert.equal(store.all().length, 0)
})

test('包含匹配不会把无关短句一起误删', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-sup-'))
  const store = createStore(join(dir, 'cards'))
  const long = card('配色定为雾霾蓝到紫罗兰的渐变，整体低饱和')
  store.add(long)
  store.remove(long.id)

  const other = card('预算三万块，材料用旧木料')
  assert.equal(store.add(other), 'added')
})
