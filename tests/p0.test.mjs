import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isSensitive, redactSecrets } from '../lib/sensitive.js'
import { normalizeWorkspace, sameWorkspace } from '../lib/paths.js'
import { createRecentInjections } from '../lib/dedupe.js'
import { extractFromTurn } from '../lib/extract.js'

test('常见密钥会被打码', () => {
  assert.equal(redactSecrets('key 是 sk-abcdefghijklmnopqrstuvwx'), 'key 是 sk-***')
  assert.equal(redactSecrets('密码：hunter2hunter2'), '密码：***')
  assert.equal(redactSecrets('Authorization: Bearer abcdefghijklmnopqrstuvwxyz'), 'Authorization: Bearer ***')
  assert.equal(redactSecrets('普通一句话没有密钥'), '普通一句话没有密钥')
})

test('打码后仍被判定为敏感（防御性检查）', () => {
  assert.equal(isSensitive('sk-abcdefghijklmnopqrstuvwx'), true)
  assert.equal(isSensitive('密码=hunter2hunter2'), true)
  assert.equal(isSensitive('配色定为雾霾蓝到紫罗兰的渐变'), false)
})

test('抽取时密钥不会原样入库', () => {
  const cards = extractFromTurn({
    users: ['接口密钥是 sk-abcdefghijklmnopqrstuvwx，别忘了'],
    sessionId: 's1',
    workspace: 'D:\\w',
    turn: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
  })
  assert.ok(cards.length >= 1)
  for (const card of cards) {
    assert.equal(card.text.includes('sk-abcdefghijklmnopqrstuvwx'), false)
    assert.equal(card.text.includes('sk-***'), true)
  }
})

test('工作区比较忽略大小写与尾斜杠', () => {
  assert.equal(normalizeWorkspace('D:\\Proj\\'), 'd:\\proj')
  assert.equal(sameWorkspace('D:\\Proj', 'd:/proj/'), true)
  assert.equal(sameWorkspace('D:\\Proj', 'D:\\Other'), false)
  assert.equal(sameWorkspace('', ''), false)
})

test('重复注入窗口按轮次生效', () => {
  const recent = createRecentInjections(3)
  const card = { id: 'c1', text: 'x' }
  assert.deepEqual(recent.filter('s1', [card], 1), [card])
  recent.record('s1', [card], 1)
  assert.deepEqual(recent.filter('s1', [card], 2), [])
  assert.deepEqual(recent.filter('s1', [card], 3), [])
  assert.deepEqual(recent.filter('s1', [card], 4), [card])
  assert.deepEqual(recent.filter('s2', [card], 2), [card], '别的会话不受影响')
})

test('窗口为 0 时不拦截', () => {
  const recent = createRecentInjections(0)
  const card = { id: 'c1', text: 'x' }
  recent.record('s1', [card], 1)
  assert.deepEqual(recent.filter('s1', [card], 2), [card])
})
