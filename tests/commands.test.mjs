import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createStore } from '../lib/store.js'
import { createSwitch } from '../lib/switch.js'
import { handleCommand } from '../lib/commands.js'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'jiuji-cmd-'))
  const store = createStore(join(root, 'cards'))
  const toggle = createSwitch(join(root, 'switch.json'), { capture: true, recall: true })
  const config = { preset: 'balanced' }
  return { root, store, toggle, config }
}

const card = (text, extra = {}) => ({
  id: 'card-' + text.length + '-' + text.charCodeAt(0),
  kind: 'fact',
  text,
  source: { sessionId: 's', workspace: 'D:\\w', turn: 1, createdAt: '2026-01-01T00:00:00.000Z' },
  stats: { mentions: 1, hits: 0, lastHitAt: null },
  version: 1,
  ...extra,
})

test('/jiuji status 显示开关与数量', () => {
  const ctx = setup()
  ctx.store.add(card('配色定为雾霾蓝'))
  const result = handleCommand({ rawInput: 'status', workspace: 'D:\\w', ...ctx, dir: ctx.root })
  assert.equal(result.kind, 'success')
  assert.match(result.text, /记忆库：1 张/)
  assert.match(result.text, /记录开 \/ 召回开/)
  assert.match(result.text, /预设 balanced/)
})

test('/jiuji list 列出卡片，空库有提示', () => {
  const ctx = setup()
  assert.match(handleCommand({ rawInput: 'list', workspace: 'D:\\w', ...ctx, dir: ctx.root }).text, /空的/)
  ctx.store.add(card('配色定为雾霾蓝'))
  assert.match(handleCommand({ rawInput: 'list', workspace: 'D:\\w', ...ctx, dir: ctx.root }).text, /配色定为雾霾蓝/)
})

test('pin / unpin / rm 的配合', () => {
  const ctx = setup()
  ctx.store.add(card('护城河要做'))
  assert.match(handleCommand({ rawInput: 'pin 护城河', workspace: 'D:\\w', ...ctx, dir: ctx.root }).text, /已钉住/)
  assert.equal(ctx.store.all()[0].pinned, true)
  assert.match(handleCommand({ rawInput: 'rm 护城河', workspace: 'D:\\w', ...ctx, dir: ctx.root }).text, /先 \/jiuji unpin/)
  assert.equal(ctx.store.all().length, 1)
  handleCommand({ rawInput: 'unpin 护城河', workspace: 'D:\\w', ...ctx, dir: ctx.root })
  assert.match(handleCommand({ rawInput: 'rm 护城河', workspace: 'D:\\w', ...ctx, dir: ctx.root }).text, /已删除 1 张/)
  assert.equal(ctx.store.all().length, 0)
})

test('clear 默认保留钉住的', () => {
  const ctx = setup()
  ctx.store.add(card('保留这条', { pinned: true }))
  ctx.store.add(card('删掉这条', { id: 'card-x' }))
  const result = handleCommand({ rawInput: 'clear', workspace: 'D:\\w', ...ctx, dir: ctx.root })
  assert.match(result.text, /已清空 1 张，保留钉住的 1 张/)
  assert.equal(ctx.store.all().length, 1)
})

test('未知子命令给出帮助', () => {
  const ctx = setup()
  const result = handleCommand({ rawInput: '什么鬼', workspace: 'D:\\w', ...ctx, dir: ctx.root })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /未知子命令/)
})

test('/jiuji model doctor 走自检，不会被当成模型 id 去下载', async () => {
  const ctx = setup()
  const downloads = []
  const models = {
    status: () => 'status-text',
    start: (id) => { downloads.push(id); return { kind: 'success', text: 'downloading ' + id } },
    doctor: () => ({ kind: 'success', text: '自检结果' }),
  }
  const result = await handleCommand({ rawInput: 'model doctor', workspace: 'D:\\w', ...ctx, dir: ctx.root, models })
  assert.equal(result.text, '自检结果')
  assert.deepEqual(downloads, [])

  const small = handleCommand({ rawInput: 'model small', workspace: 'D:\\w', ...ctx, dir: ctx.root, models })
  assert.deepEqual(downloads, ['small'])
  assert.equal(small.kind, 'success')
})

test('/jiuji model doctor 把自检结果包成命令契约', async () => {
  const ctx = setup()
  const pass = { status: () => 's', start: () => ({ kind: 'success', text: 'start' }), doctor: async () => ({ ok: true, text: '自检通过' }) }
  const passResult = await handleCommand({ rawInput: 'model doctor', workspace: 'D:\\w', ...ctx, dir: ctx.root, models: pass })
  assert.equal(passResult.kind, 'success')
  assert.equal(passResult.text, '自检通过')

  const failModels = { ...pass, doctor: async () => ({ ok: false, text: '自检不通过' }) }
  const failResult = await handleCommand({ rawInput: 'model doctor', workspace: 'D:\\w', ...ctx, dir: ctx.root, models: failModels })
  assert.equal(failResult.kind, 'error')
  assert.equal(failResult.text, '自检不通过')
})

test('每个子命令的返回都符合命令契约：kind 必须是 success 或 error', async () => {
  const ctx = setup()
  ctx.store.add(card('配色定为雾霾蓝'))
  const models = {
    status: () => 'status',
    start: () => ({ kind: 'success', text: 'start' }),
    doctor: async () => ({ ok: true, text: '自检通过' }),
  }
  const backup = join(ctx.root, 'b.json')
  const inputs = [
    '', 'help', 'status', 'list', 'pin 配色', 'unpin 配色', 'rm 配色', 'clear',
    'brief', 'export ' + backup, 'import ' + backup, 'import /nope.json',
    'model', 'model small', 'model doctor', 'model 乱写',
    'review', 'apply', 'undo', '乱七八糟',
  ]
  for (const rawInput of inputs) {
    for (const wiring of [undefined, models]) {
      const result = await handleCommand({ rawInput, workspace: 'D:\\w', ...ctx, dir: ctx.root, models: wiring })
      assert.ok(result.kind === 'success' || result.kind === 'error',
        `「${rawInput}」返回了非法 kind：${JSON.stringify(result)}`)
      if (result.kind === 'error') assert.ok(typeof result.text === 'string' && result.text !== '')
    }
  }
})

test('/jiuji model 没接上时给错误，而不是静默无事', () => {
  const ctx = setup()
  const result = handleCommand({ rawInput: 'model doctor', workspace: 'D:\\w', ...ctx, dir: ctx.root })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /模型管理没接上/)
})

test('/jiuji export 与 import 往返', () => {
  const ctx = setup()
  ctx.store.add(card('配色定为雾霾蓝'))
  const file = join(ctx.root, 'b.json')
  const exported = handleCommand({ rawInput: 'export ' + file, workspace: 'D:\\w', ...ctx, dir: ctx.root })
  assert.match(exported.text, /已导出 1 张/)
  const backup = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(backup.cards.length, 1)

  const fresh = setup()
  const imported = handleCommand({ rawInput: 'import ' + file, workspace: 'D:\\w', ...fresh, dir: fresh.root })
  assert.match(imported.text, /新增 1 张/)
  assert.equal(fresh.store.all().length, 1)
})
