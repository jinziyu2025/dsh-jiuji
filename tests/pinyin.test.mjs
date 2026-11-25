import { test } from 'node:test'
import assert from 'node:assert/strict'

import { tokenize } from '../lib/tokenize.js'
import { rankCards } from '../lib/recall.js'

const card = (id, text) => ({
  id,
  kind: 'fact',
  text,
  source: { sessionId: 's', workspace: 'D:\\w', turn: 1, createdAt: '2026-01-01T00:00:00.000Z' },
})

const cards = [
  card('c1', '配色定为雾霾蓝到紫罗兰的渐变，整体低饱和'),
  card('c2', '按钮不要圆角，看起来太软'),
  card('c3', '登录用手机号加验证码，不用邮箱'),
  card('c4', '导出先做 PNG，PDF 排在下一版'),
  card('c5', '记忆默认范围是本工作区，不跨项目'),
]

test('具体词会登记拼音', () => {
  const tokens = new Set(tokenize('配色'))
  assert.equal(tokens.has('peise'), true)
  assert.equal(new Set(tokenize('按钮')).has('anniu'), true)
})

test('泛词的拼音不登记（避免 xiangmu 之类乱匹配）', () => {
  assert.equal(new Set(tokenize('项目')).has('xiangmu'), false)
})

test('拼音查询能命中中文卡片', () => {
  const top = rankCards({ cards, query: 'peise' })[0]
  assert.equal(top.card.id, 'c1')
  const top2 = rankCards({ cards, query: 'anniu' })[0]
  assert.equal(top2.card.id, 'c2')
})

test('英文同义词能命中中文卡片', () => {
  assert.equal(rankCards({ cards, query: 'button' })[0].card.id, 'c2')
  assert.equal(rankCards({ cards, query: 'login' })[0].card.id, 'c3')
  assert.equal(rankCards({ cards, query: 'export' })[0].card.id, 'c4')
})

test('拼音不会把泛词卡带出来', () => {
  const ranked = rankCards({ cards, query: 'xiangmu' })
  assert.equal(ranked.some((entry) => entry.card.id === 'c5'), false)
})
