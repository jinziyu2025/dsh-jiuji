import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildOnboardingNotice, markOnboarded, onboardingDone } from '../lib/onboard.js'

test('第一次没标记，标记后就不会再提醒', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-onboard-'))
  assert.equal(onboardingDone(dir), false)
  const file = markOnboarded(dir)
  assert.equal(onboardingDone(dir), true)
  assert.ok(file.endsWith('onboarded.json'))
})

test('说明里讲清三件事：会记忆、模型可选、怎么关', () => {
  const text = buildOnboardingNotice()
  assert.ok(text.includes('记住你以前说过的话') || text.includes('记成小卡片'))
  assert.ok(text.includes('/jiuji model'))
  assert.ok(text.includes('可选'))
  assert.ok(text.includes('先别记了'))
  // 不能承诺默认就有语义检索
  assert.ok(!text.includes('默认开启语义'))
})
