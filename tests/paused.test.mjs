import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'

import { backfillWorkspace } from '../lib/backfill.js'
import { createStore } from '../lib/store.js'
import { createPausedStore } from '../lib/paused.js'

const SESSION_ID = 'session-paused-test'
const WS = 'D:\\paused-ws'

function makeSessionsRoot() {
  const root = join(mkdtempSync(join(tmpdir(), 'jiuji-backfill-')), 'sessions')
  const dir = join(root, '--paused--', SESSION_ID)
  mkdirSync(dir, { recursive: true })
  const lines = [
    { type: 'session', version: 4, id: SESSION_ID, cwd: WS, createdAt: 1767225600000 },
    { type: 'turn/start', time: 1767225601000, data: { turn: 1 } },
    {
      type: 'user/message',
      time: 1767225602000,
      data: {
        content: [{ type: 'text', text: '以后所有按钮都用直角，不要再用圆角了' }],
        source: { kind: 'user' },
      },
    },
    { type: 'turn/end', time: 1767225603000, data: { turn: 1 } },
  ]
  const text = lines.map((line) => JSON.stringify(line)).join('\n') + '\n'
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(text, 'utf8')))
  return root
}

test('暂停期间产生的回合，回填不会重新收编', () => {
  const root = makeSessionsRoot()
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-store-'))

  // 不暂停：正常收编
  const open = createStore(join(dir, 'a'))
  const report = backfillWorkspace({ sessionsRoot: root, workspace: WS, excludeSessionId: '', store: open })
  assert.equal(report.matched, 1)
  assert.ok(report.added >= 1, '正常情况下应生成卡片')

  // 暂停：同一会话同一轮被跳过
  const pausedStore = createPausedStore(join(dir, 'paused.jsonl'))
  pausedStore.mark(SESSION_ID, 1)
  const closed = createStore(join(dir, 'b'))
  const skipped = backfillWorkspace({
    sessionsRoot: root,
    workspace: WS,
    excludeSessionId: '',
    store: closed,
    paused: pausedStore.loadSet(),
  })
  assert.equal(skipped.matched, 1)
  assert.equal(skipped.added, 0, '暂停的回合不应被回填')
  assert.equal(closed.all().length, 0)
})

test('暂停清单按会话+轮次精确匹配', () => {
  const root = makeSessionsRoot()
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-store-'))
  const pausedStore = createPausedStore(join(dir, 'paused.jsonl'))
  pausedStore.mark(SESSION_ID, 2) // 只暂停第 2 轮，第 1 轮应正常写入
  const store = createStore(join(dir, 'c'))
  const report = backfillWorkspace({
    sessionsRoot: root,
    workspace: WS,
    excludeSessionId: '',
    store,
    paused: pausedStore.loadSet(),
  })
  assert.ok(report.added >= 1)
})
