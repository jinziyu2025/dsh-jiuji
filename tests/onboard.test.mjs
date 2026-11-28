import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MODEL_DOC_URL, buildOnboardingNotice, markOnboarded, onboardingDone } from '../lib/onboard.js'

test('第一次没标记，标记后就不会再提醒', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-onboard-'))
  assert.equal(onboardingDone(dir), false)
  const file = markOnboarded(dir)
  assert.equal(onboardingDone(dir), true)
  assert.ok(file.endsWith('onboarded.json'))
})

test('说明要求"先照常回答、再补一句"，并给出链接和关闭说法', () => {
  const text = buildOnboardingNotice()
  // 先答后补，且只补一句
  assert.ok(text.includes('先照常回答'))
  assert.ok(text.includes('只补一句'))
  assert.ok(text.includes('不要重复'))
  // 模型是可选的，装法有链接
  assert.ok(text.includes(MODEL_DOC_URL))
  assert.ok(text.includes('一次性'))
  assert.ok(text.includes('装不装都能用'))
  // 不能悄悄记：必须让用户知道它已经在记了
  assert.ok(text.includes('已经在记'))
  // 关掉的说法和查看状态仍然要提
  assert.ok(text.includes('先别记了'))
  assert.ok(text.includes('/jiuji model'))
  // 不能承诺默认就有语义检索
  assert.ok(!text.includes('默认开启语义'))
  // 文案里不写体积数字（数字在链接的文档里）
  assert.ok(!/\d+\s?MB/.test(text))
})
