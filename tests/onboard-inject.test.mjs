import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 新用户装完插件后，第一次提问应该看到一条"这是什么、模型可选"的说明，
 * 而且只出现一次。
 */
test('第一次提问插一条说明，第二次不再插', async () => {
  const home = mkdtempSync(join(tmpdir(), 'jiuji-onboard-inject-'))
  mkdirSync(join(home, 'jiuji', 'cards'), { recursive: true })
  process.env.DSH_HOME = home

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

  const payload = () => ({
    agent: {
      session: { id: 'session-first', header: { cwd: 'D:\\p' } },
      options: { provider: 'p', model: 'm' },
    },
    messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: '你好' }], source: { kind: 'user' } }],
    step: 1,
    turn: 1,
    signal: { aborted: false },
  })

  const first = await preStep(payload(), async () => ({ kind: 'enter', messages: payload().messages }))
  const notices = first.messages.filter((item) => item.source?.kind === 'jiuji-notice')
  assert.equal(notices.length, 1)
  assert.ok(notices[0].content[0].text.includes('/jiuji model'))

  const second = await preStep(payload(), async () => ({ kind: 'enter', messages: payload().messages }))
  assert.equal(second.messages.filter((item) => item.source?.kind === 'jiuji-notice').length, 0)

  process.exit(0)
})
