import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createSwitch, findSwitchCommand, parseSwitchCommand } from '../lib/switch.js'

test('短句触发词能被识别', () => {
  assert.deepEqual(parseSwitchCommand('先别记了'), { capture: false, label: '暂停记录' })
  assert.deepEqual(parseSwitchCommand('暂停记录。'), { capture: false, label: '暂停记录' })
  assert.deepEqual(parseSwitchCommand('继续记'), { capture: true, label: '恢复记录' })
  assert.deepEqual(parseSwitchCommand('关掉记忆'), { capture: false, recall: false, label: '全部关闭' })
  assert.deepEqual(parseSwitchCommand('打开记忆！'), { capture: true, recall: true, label: '全部恢复' })
})

test('长句里顺带提到不算触发', () => {
  const examples = [
    '我现在把开关关掉，后面说的话都不进入历史记录',
    '当然我这只是举例，你不要真的这么干',
    '我这句话也是举例，你不要真的写进去',
    '这个功能要怎么关掉记忆呢，你想想',
  ]
  for (const text of examples) assert.equal(parseSwitchCommand(text), null, text)
})

test('开关状态会落盘，并跨实例生效', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-switch-'))
  const file = join(dir, 'switch.json')
  const a = createSwitch(file, { capture: true, recall: true })
  assert.equal(a.capture, true)
  assert.deepEqual(a.apply({ capture: false }), { capture: false, recall: true })
  const b = createSwitch(file, { capture: true, recall: true })
  assert.equal(b.capture, false, '新实例读到关闭状态')
  assert.deepEqual(b.apply({ capture: true, recall: true }), { capture: true, recall: true })
})

test('同一回合里追加了说明文字也能识别', () => {
  const text = '先别记了\nYour final answer is delivered automatically if your parent is still online.'
  assert.deepEqual(findSwitchCommand(text), { capture: false, label: '暂停记录' })
  assert.equal(findSwitchCommand('帮我看看这个问题'), null)
})
