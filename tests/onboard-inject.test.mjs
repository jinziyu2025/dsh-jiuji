import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../index.js'
import { MODEL_FILES, modelDir } from '../lib/model-manager.js'

/**
 * 新用户装完插件后，第一次提问应该让模型"先照常回答、再补一句模型说明"，
 * 而且只出现一次；已经装了模型或已经开着语义的人，不该被推销。
 */

function freshHome({ withModel = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'jiuji-onboard-inject-'))
  mkdirSync(join(home, 'jiuji', 'cards'), { recursive: true })
  if (withModel) {
    const dir = modelDir(join(home, 'jiuji', 'models'), 'Xenova/bge-base-zh-v1.5')
    mkdirSync(join(dir, 'onnx'), { recursive: true })
    for (const name of MODEL_FILES) writeFileSync(join(dir, ...name.split('/')), 'x')
  }
  return home
}

function makeCtx() {
  const handlers = new Map()
  return {
    handlers,
    ctx: {
      on: (name, fn) => { handlers.set(name, fn); return () => {} },
      effect: () => () => {},
      get: () => undefined,
      commands: { register: () => () => {} },
    },
  }
}

function payload() {
  return {
    agent: {
      session: { id: 'session-first', header: { cwd: 'D:\\p' } },
      options: { provider: 'p', model: 'm' },
    },
    messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: '你好' }], source: { kind: 'user' } }],
    step: 1,
    turn: 1,
    signal: { aborted: false },
  }
}

const enter = (messages) => async () => ({ kind: 'enter', messages })

test('第一次提问插一条说明，第二次不再插', async () => {
  process.env.DSH_HOME = freshHome()
  const { ctx, handlers } = makeCtx()
  apply(ctx, { semanticEnabled: false, selfCheckMinutes: 0, captureEnabled: false })
  const preStep = handlers.get('agent/pre-step')

  const first = await preStep(payload(), enter(payload().messages))
  const notices = first.messages.filter((item) => item.source?.kind === 'jiuji-notice')
  assert.equal(notices.length, 1)
  assert.ok(notices[0].content[0].text.includes('/jiuji model'))

  const second = await preStep(payload(), enter(payload().messages))
  assert.equal(second.messages.filter((item) => item.source?.kind === 'jiuji-notice').length, 0)
})

test('模型已经装好时，不再插说明', async () => {
  process.env.DSH_HOME = freshHome({ withModel: true })
  const { ctx, handlers } = makeCtx()
  apply(ctx, { semanticEnabled: false, selfCheckMinutes: 0, captureEnabled: false })
  const preStep = handlers.get('agent/pre-step')

  const result = await preStep(payload(), enter(payload().messages))
  assert.equal(result.messages.filter((item) => item.source?.kind === 'jiuji-notice').length, 0)
})

test('已经开着语义时，不再插说明', async () => {
  process.env.DSH_HOME = freshHome()
  const { ctx, handlers } = makeCtx()
  apply(ctx, { semanticEnabled: true, selfCheckMinutes: 0, captureEnabled: false })
  const preStep = handlers.get('agent/pre-step')

  const result = await preStep(payload(), enter(payload().messages))
  assert.equal(result.messages.filter((item) => item.source?.kind === 'jiuji-notice').length, 0)
})
