import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { extractFromTurn, parseMarker } from '../lib/extract.js'
import { createStore } from '../lib/store.js'

const turn = (users) => extractFromTurn({
  users,
  sessionId: 's1',
  workspace: 'D:\\w',
  turn: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
})

test('（标记）/（不标记）会被识别并去掉', () => {
  assert.deepEqual(parseMarker('以后都用深色（标记）'), { text: '以后都用深色', mode: 'pin' })
  assert.deepEqual(parseMarker('今天天气不错（不标记）'), { text: '今天天气不错', mode: 'skip' })
  assert.deepEqual(parseMarker('随便说一句'), { text: '随便说一句', mode: null })
  // 全角半角括号都认
  assert.equal(parseMarker('这条很重要(钉住)').mode, 'pin')
  assert.equal(parseMarker('这条别记（别记）').mode, 'skip')
})

test('（标记）存成 pinned，括号不留在卡片里', () => {
  const cards = turn(['以后界面都用深色（标记）'])
  assert.equal(cards.length, 1)
  assert.equal(cards[0].pinned, true)
  assert.equal(cards[0].text.includes('标记'), false)
})

test('（不标记）整条不记', () => {
  assert.deepEqual(turn(['我住在杭州（不标记）']), [])
  // 同一段里有多句话，也整条跳过
  assert.deepEqual(turn(['我住在杭州。电话是123（不标记）']), [])
})

test('（标记）能让平时会被过滤的句子也存下来', () => {
  const cards = turn(['这条你要记住，别忘（标记）'])
  assert.equal(cards.length, 1)
  assert.equal(cards[0].pinned, true)
})

test('clear 默认保留钉住的卡片，--force 才全清', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-pin-'))
  const store = createStore(join(dir, 'cards'))
  const cards = turn(['以后界面都用深色（标记）', '这个项目的预算三万块，材料全部用旧木料'])
  for (const card of cards) store.add(card)
  assert.equal(store.all().length, 2)

  assert.deepEqual(store.clear(), { removed: 1, kept: 1 })
  assert.equal(store.all().length, 1)
  assert.equal(store.all()[0].pinned, true)

  assert.deepEqual(store.clear({ force: true }), { removed: 1, kept: 0 })
  assert.equal(store.all().length, 0)
})

test('钉住的卡片不会被回填复活逻辑绕过（墓碑只记被删的）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-pin-'))
  const store = createStore(join(dir, 'cards'))
  const [pinned] = turn(['这个项目的配色定为雾霾蓝（标记）'])
  store.add(pinned)
  store.clear()
  assert.equal(store.all().length, 1)
  // 未钉住的同一条再加一次，应当正常进入（说明它没有被误记成墓碑）
  const plain = { ...pinned, pinned: undefined }
  assert.equal(store.add(plain), 'merged')
})
