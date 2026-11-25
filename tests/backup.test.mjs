import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BACKUP_VERSION, buildBackup, mergeBackup, parseBackup } from '../lib/backup.js'

const card = (id, text, extra = {}) => ({
  id,
  kind: 'fact',
  text,
  source: { sessionId: 's', workspace: 'D:\\p', turn: 1, createdAt: '2026-01-01T00:00:00.000Z' },
  stats: { mentions: 1, hits: 0, lastHitAt: null },
  version: 1,
  ...extra,
})

const emptyTombstones = () => ({ ids: [], keys: [], texts: [] })

test('导出再导入：内容不丢', () => {
  const backup = buildBackup({
    cards: [card('c1', '配色定为雾霾蓝'), card('c2', '预算三万块')],
    tombstones: { ids: ['c9'], keys: ['text-abc'], texts: ['删掉的一句话'] },
  })
  const parsed = parseBackup(JSON.stringify(backup))
  assert.equal(parsed.ok, true)
  assert.equal(parsed.data.cards.length, 2)
  assert.deepEqual(parsed.data.tombstones.texts, ['删掉的一句话'])
})

test('改过内容会被校验和拦住', () => {
  const backup = buildBackup({ cards: [card('c1', '配色定为雾霾蓝')], tombstones: emptyTombstones() })
  backup.cards[0].text = '偷偷改掉的内容'
  const parsed = parseBackup(JSON.stringify(backup))
  assert.equal(parsed.ok, false)
  assert.match(parsed.reason, /校验和/)
})

test('版本不对会拒绝', () => {
  const backup = buildBackup({ cards: [], tombstones: emptyTombstones() })
  backup.version = 99
  const parsed = parseBackup(JSON.stringify(backup))
  assert.equal(parsed.ok, false)
  assert.match(parsed.reason, /版本/)
})

test('带 BOM 的备份也能读', () => {
  const backup = buildBackup({ cards: [], tombstones: emptyTombstones() })
  assert.equal(parseBackup('\uFEFF' + JSON.stringify(backup)).ok, true)
})

test('坏文件不会抛异常', () => {
  assert.equal(parseBackup('不是 json').ok, false)
  assert.equal(parseBackup('').ok, false)
})

test('合并导入：跳过重复、保留现有、墓碑挡住的不要', () => {
  const current = {
    cards: [card('c1', '配色定为雾霾蓝'), card('c2', '预算三万块', { pinned: true })],
    tombstones: { ids: [], keys: [], texts: [] },
  }
  const incoming = {
    cards: [card('c1', '配色定为雾霾蓝'), card('c3', '登录用手机号'), card('c4', '已删除的话')],
    tombstones: { ids: ['c4'], keys: [], texts: [] },
  }
  const merged = mergeBackup(current, incoming)
  assert.equal(merged.added, 1)
  assert.equal(merged.skipped, 2)
  assert.deepEqual(merged.cards.map((item) => item.id), ['c1', 'c2', 'c3'])
  assert.equal(merged.cards.find((item) => item.id === 'c2').pinned, true)
})

test('--replace 时以备份为准', () => {
  const current = { cards: [card('c1', '旧内容')], tombstones: emptyTombstones() }
  const incoming = { cards: [card('c2', '备份里的内容')], tombstones: emptyTombstones() }
  const merged = mergeBackup(current, incoming, { replace: true })
  assert.deepEqual(merged.cards.map((item) => item.id), ['c2'])
})

test('备份版本常量存在', () => {
  assert.equal(BACKUP_VERSION, 1)
})

