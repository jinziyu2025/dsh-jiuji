import { test } from 'node:test'
import assert from 'node:assert/strict'

import { pickCardObjects } from '../lib/recall.js'

test('关键字路径返回的是卡片本身，不是 {card, score}', () => {
  const ranked = [
    { card: { id: 'a', text: '配色定为雾霾蓝', kind: 'decision' }, score: 1.2 },
    { card: { id: 'b', text: '预算三万', kind: 'fact' }, score: 0.4 },
  ]
  const cards = pickCardObjects({ ranked, maxItems: 3, charBudget: 600, minScore: 0.8 })
  assert.equal(cards.length, 1)
  assert.equal(cards[0].id, 'a')
  assert.equal(cards[0].text, '配色定为雾霾蓝')
  assert.equal(cards[0].score, undefined)
})
