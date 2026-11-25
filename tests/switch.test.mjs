import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createSwitch, findSwitchCommand, parseSwitchCommand } from '../lib/switch.js'

test('短句触发词能被识别', () => {
  assert.deepEqual(parseSwitchCommand('先别记了'), { capture: false, label: '暂停记录', scope: 'workspace' })
  assert.deepEqual(parseSwitchCommand('暂停记录。'), { capture: false, label: '暂停记录', scope: 'workspace' })
  assert.deepEqual(parseSwitchCommand('继续记'), { capture: true, label: '恢复记录', scope: 'workspace' })
  assert.deepEqual(parseSwitchCommand('关掉记忆'), { capture: false, recall: false, label: '记录和召回都关', scope: 'workspace' })
  assert.deepEqual(parseSwitchCommand('打开记忆！'), { capture: true, recall: true, label: '记录和召回都恢复', scope: 'workspace' })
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
  assert.deepEqual(findSwitchCommand(text), { capture: false, label: '暂停记录', scope: 'workspace' })
  assert.equal(findSwitchCommand('帮我看看这个问题'), null)
})

test('默认只切当前工作区，别的目录不受影响', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-switch-'))
  const toggle = createSwitch(join(dir, 'switch.json'), { capture: true, recall: true })
  const state = toggle.apply({ capture: false }, { workspace: 'D:\\proj-a' })
  assert.equal(state.capture, false)
  assert.equal(toggle.effective('D:\\proj-a').capture, false)
  assert.equal(toggle.effective('d:/proj-a/').capture, false, '路径写法不同也算同一个工作区')
  assert.equal(toggle.effective('D:\\proj-b').capture, true, '别的工作区不受影响')
})

test('说"所有工作区"时切全局', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-switch-'))
  const toggle = createSwitch(join(dir, 'switch.json'), { capture: true, recall: true })
  toggle.apply({ capture: false }, { workspace: 'D:\\proj-a' })
  const command = parseSwitchCommand('所有工作区都别记了')
  assert.equal(command.scope, 'all')
  toggle.apply(command, { workspace: 'D:\\proj-b', scope: command.scope })
  assert.equal(toggle.effective('D:\\proj-a').capture, false)
  assert.equal(toggle.effective('D:\\proj-b').capture, false)
  assert.equal(toggle.effective('D:\\proj-c').capture, false)
})

test('工作区开关会落盘', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-switch-'))
  const file = join(dir, 'switch.json')
  createSwitch(file, { capture: true, recall: true }).apply({ capture: false }, { workspace: 'D:\\proj-a' })
  const reopened = createSwitch(file, { capture: true, recall: true })
  assert.equal(reopened.effective('D:\\proj-a').capture, false)
  assert.equal(reopened.effective('D:\\proj-b').capture, true)
})


test('全局指令会压掉工作区覆盖', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-switch-'))
  const toggle = createSwitch(join(dir, 'switch.json'), { capture: true, recall: true })
  // 工作区里说过"继续记"，覆盖为开
  toggle.apply({ capture: true }, { workspace: 'D:\\proj-a' })
  // 再说"所有工作区都别记了"
  const pause = parseSwitchCommand('所有工作区都别记了')
  toggle.apply(pause, { workspace: 'D:\\proj-b', scope: pause.scope })
  assert.equal(toggle.effective('D:\\proj-a').capture, false, '全局关闭必须压过工作区覆盖')
  assert.deepEqual(toggle.state().workspaces, {}, '工作区覆盖应被清空')
})

test('全局恢复同理压掉"先别记了"的覆盖', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuji-switch-'))
  const toggle = createSwitch(join(dir, 'switch.json'), { capture: true, recall: true })
  toggle.apply({ capture: false }, { workspace: 'D:\\proj-a' })
  const resume = parseSwitchCommand('所有工作区都继续记')
  toggle.apply(resume, { workspace: 'D:\\proj-b', scope: resume.scope })
  assert.equal(toggle.effective('D:\\proj-a').capture, true)
})
