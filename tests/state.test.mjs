import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  buildStatePrompt,
  bumpCounter,
  makeStateCard,
  parseStateText,
  readCounters,
  resetCounter,
  shouldSummarize,
  stateId,
  upsertState,
} from '../lib/state.js'

test('计数按工作区分开，够数才总结', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-state-'))
  assert.deepEqual(readCounters(dir), {})
  assert.equal(bumpCounter(dir, 'A'), 1)
  assert.equal(bumpCounter(dir, 'A'), 2)
  assert.equal(bumpCounter(dir, 'B'), 1)
  assert.equal(readCounters(dir).A, 2)

  assert.equal(shouldSummarize({ count: 9, every: 10 }), false)
  assert.equal(shouldSummarize({ count: 10, every: 10 }), true)
  assert.equal(shouldSummarize({ count: 99, every: 0 }), false)

  resetCounter(dir, 'A')
  assert.equal(readCounters(dir).A, 0)
})

test('每个工作区一张现状卡，id 稳定', () => {
  assert.equal(stateId('D:\\p'), stateId('D:\\p'))
  assert.notEqual(stateId('D:\\p'), stateId('D:\\q'))
  const card = makeStateCard({ text: '做到 0.3.8', workspace: 'D:\\p' })
  assert.equal(card.state, true)
  assert.ok(card.text.startsWith('项目现状'))
  assert.ok(Array.isArray(card.terms))
})

test('提示词带上卡片、摘要，并禁止推测', () => {
  const prompt = buildStatePrompt({
    cards: [{ kind: 'decision', text: '导出先做 PNG' }, { kind: 'fact', text: '端口 8080' }],
    brief: '项目摘要内容',
    maxChars: 200,
  })
  assert.ok(prompt.includes('[decision] 导出先做 PNG'))
  assert.ok(prompt.includes('端口 8080'))
  assert.ok(prompt.includes('项目摘要内容'))
  assert.ok(prompt.includes('不许推测'))
  assert.ok(prompt.includes('200 字'))
})

test('解析清洗：去代码块、去引号、截断到上限', () => {
  assert.equal(parseStateText('```\n做到 0.3.8\n```'), '做到 0.3.8')
  assert.equal(parseStateText('“做到 0.3.8”'), '做到 0.3.8')
  assert.equal(parseStateText('现状卡：做到 0.3.8'), '做到 0.3.8')
  assert.equal(parseStateText('字'.repeat(300), 100).length, 100)
  assert.equal(parseStateText('   '), '')
})

test('upsert 只替换同一张卡，其它卡片不动', () => {
  const cards = [
    { id: 'card-a', text: '保留' },
    { id: stateId('D:\\p'), text: '旧的现状' },
  ]
  const store = {
    all: () => cards,
    replaceAll: (next) => { cards.length = 0; cards.push(...next) },
  }
  upsertState(store, makeStateCard({ text: '新的现状', workspace: 'D:\\p' }))
  assert.equal(cards.length, 2)
  assert.equal(cards.filter((card) => card.id === stateId('D:\\p')).length, 1)
  assert.ok(cards.find((card) => card.id === stateId('D:\\p')).text.includes('新的现状'))
  assert.ok(cards.some((card) => card.text === '保留'))
})
