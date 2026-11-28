import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 回归：工作区里没有「项目摘要」时，召回路径曾把 `undefined` 当卡片读 `.text`
 * 而直接抛错，导致整轮对话失败（"Cannot read properties of undefined"）。
 */
test('没有摘要卡时，pre-step 照常返回而不是抛错', async () => {
  const home = mkdtempSync(join(tmpdir(), 'jiuji-pre-'))
  const cardsDir = join(home, 'jiuji', 'cards')
  mkdirSync(cardsDir, { recursive: true })
  writeFileSync(join(cardsDir, 'cards.json'), JSON.stringify({
    version: 1,
    cards: [{
      id: 'card-1',
      kind: 'preference',
      text: '以后界面都用深色',
      source: { sessionId: 's0', workspace: 'D:\\p', turn: 1, createdAt: '2026-01-01T00:00:00.000Z' },
      terms: ['界面', '深色'],
      vector: null,
      stats: { mentions: 1, hits: 0, lastHitAt: null },
      version: 1,
    }],
  }))
  process.env.DSH_HOME = home
  // 这个用例只测召回，提前把"首次说明"标记掉，免得第一条插的是欢迎语
  writeFileSync(join(home, 'jiuji', 'onboarded.json'), JSON.stringify({ at: '2026-01-01T00:00:00.000Z' }))

  const { apply } = await import('../index.js')
  const handlers = new Map()
  const ctx = {
    on: (name, fn) => { handlers.set(name, fn); return () => {} },
    effect: () => () => {},
    get: () => undefined,
    commands: { register: () => () => {} },
  }
  apply(ctx, { semanticEnabled: false, selfCheckMinutes: 0, captureEnabled: false })

  const preStep = handlers.get('agent/pre-step')
  assert.equal(typeof preStep, 'function')

  const messages = [{
    id: 'm1',
    role: 'user',
    content: [{ type: 'text', text: '界面还是用深色吧' }],
    source: { kind: 'user' },
  }]
  const payload = {
    agent: {
      session: { id: 'session-x', header: { cwd: 'D:\\p' } },
      options: { provider: 'p', model: 'm' },
    },
    messages,
    step: 1,
    turn: 2,
    signal: { aborted: false },
  }

  const result = await preStep(payload, async () => ({ kind: 'enter', messages }))
  assert.equal(result.kind, 'enter')
  const injected = result.messages.filter((item) => item.source?.kind === 'jiuji-memory')
  assert.equal(injected.length, 1)
  assert.ok(injected[0].content[0].text.includes('深色'))

  process.exit(0)
})
