import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildDistillPrompt, distillText, parseDistillCards } from '../lib/distill.js'
import { makeCard } from '../lib/extract.js'

test('提炼提示词带上原话，并要求只输出 JSON', () => {
  const prompt = buildDistillPrompt(['登录就用手机号吧', '按钮别用圆角'])
  assert.ok(prompt.includes('登录就用手机号吧'))
  assert.ok(prompt.includes('按钮别用圆角'))
  assert.ok(prompt.includes('只输出 JSON 数组'))
  assert.ok(prompt.includes('第 2 段'))
})

test('解析正常数组，并按上限截断', () => {
  const raw = '[{"kind":"decision","text":"登录方式定为手机号"},{"kind":"preference","text":"按钮不要圆角"}]'
  assert.deepEqual(parseDistillCards(raw), [
    { kind: 'decision', text: '登录方式定为手机号' },
    { kind: 'preference', text: '按钮不要圆角' },
  ])
  assert.equal(parseDistillCards(raw, { max: 1 }).length, 1)
})

test('模型夹带解释或代码块也能解析', () => {
  const raw = '好的，结果如下：\n```json\n[{"kind":"fact","text":"接口基址是 api.example.com/v2"}]\n```\n以上。'
  assert.deepEqual(parseDistillCards(raw), [{ kind: 'fact', text: '接口基址是 api.example.com/v2' }])
})

test('非法 kind、过短、过长、重复一律丢掉', () => {
  const long = '配'.repeat(260)
  const raw = JSON.stringify([
    { kind: 'guess', text: '这条类型不合法' },
    { kind: 'fact', text: '嗯' },
    { kind: 'fact', text: long },
    { kind: 'decision', text: '导出先做 PNG' },
    { kind: 'decision', text: '导出先做 PNG' },
  ])
  assert.deepEqual(parseDistillCards(raw), [{ kind: 'decision', text: '导出先做 PNG' }])
})

test('空输入与坏 JSON 返回空数组', () => {
  assert.deepEqual(parseDistillCards(''), [])
  assert.deepEqual(parseDistillCards('没有可记的内容'), [])
  assert.deepEqual(parseDistillCards('[{"kind":'), [])
})

test('流式调用收集文本；error finish 会抛错', async () => {
  const ok = {
    stream: () => (async function* () {
      yield { type: 'text-delta', index: 0, text: '[{"kind":"fact",' }
      yield { type: 'text-delta', index: 0, text: '"text":"端口是 8080"}]' }
      yield { type: 'finish', kind: 'stop' }
    })(),
  }
  const text = await distillText({ llm: ok, provider: 'p', model: 'm', users: ['端口是 8080'] })
  assert.equal(parseDistillCards(text).length, 1)

  const bad = {
    stream: () => (async function* () {
      yield { type: 'finish', kind: 'error', failure: { code: 'RATE_LIMIT' } }
    })(),
  }
  await assert.rejects(
    () => distillText({ llm: bad, provider: 'p', model: 'm', users: ['x'] }),
    /RATE_LIMIT/,
  )
})

test('提炼出的卡和规则抽取的卡形状一致', () => {
  const card = makeCard({
    kind: 'decision',
    text: '配色定为雾霾蓝到紫罗兰的渐变',
    source: { sessionId: 's', workspace: 'D:\\p', turn: 3, createdAt: '2026-01-01T00:00:00.000Z' },
  })
  assert.equal(card.kind, 'decision')
  assert.match(card.id, /^card-/)
  assert.ok(Array.isArray(card.terms) && card.terms.length > 0)
  assert.equal(card.stats.mentions, 1)
  assert.equal(card.version, 1)
})
