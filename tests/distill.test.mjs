import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  buildDistillPrompt,
  buildMaterialPrompt,
  distillText,
  parseDistillCards,
  pickDistillMode,
} from '../lib/distill.js'
import { makeCard } from '../lib/extract.js'

test('提炼提示词带上原话，并要求只输出 JSON', () => {
  const prompt = buildDistillPrompt(['登录就用手机号吧', '按钮别用圆角'])
  assert.ok(prompt.includes('登录就用手机号吧'))
  assert.ok(prompt.includes('按钮别用圆角'))
  assert.ok(prompt.includes('只输出 JSON 数组'))
  assert.ok(prompt.includes('第 2 段'))
})

test('素材模式提示词要求提设定，不要复述情节', () => {
  const prompt = buildMaterialPrompt(['林野二十六岁，干过维修。'])
  assert.ok(prompt.includes('林野二十六岁'))
  assert.ok(prompt.includes('设定'))
  assert.ok(prompt.includes('不要复述情节') || prompt.includes('不要评价文笔'))
  assert.ok(prompt.includes('最多 10 条'))
})

test('模式选择：长正文走素材，短话走陈述，强制模式优先', () => {
  assert.equal(pickDistillMode(['短句']), 'statement')
  assert.equal(pickDistillMode(['字'.repeat(900)]), 'material')
  assert.equal(pickDistillMode(['字'.repeat(900)], { mode: 'statement' }), 'statement')
  assert.equal(pickDistillMode(['短句'], { mode: 'material' }), 'material')
  assert.equal(pickDistillMode(['字'.repeat(50)], { mode: 'auto', minChars: 40 }), 'material')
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

test('流式调用收集文本，并回报结束原因', async () => {
  const ok = {
    stream: () => (async function* () {
      yield { type: 'text-delta', index: 0, text: '[{"kind":"fact",' }
      yield { type: 'text-delta', index: 0, text: '"text":"端口是 8080"}]' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })(),
  }
  const result = await distillText({ llm: ok, provider: 'p', model: 'm', users: ['端口是 8080'] })
  assert.equal(result.finishKind, 'stop')
  assert.equal(parseDistillCards(result.text).length, 1)

  const truncated = {
    stream: () => (async function* () {
      yield { type: 'text-delta', index: 0, text: '[]' }
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    })(),
  }
  const cut = await distillText({ llm: truncated, provider: 'p', model: 'm', users: ['x'] })
  assert.equal(cut.finishKind, 'max-tokens')
})

test('error / aborted 结束会抛错，而不是静默返回空', async () => {
  const failed = {
    stream: () => (async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } }
    })(),
  }
  await assert.rejects(
    () => distillText({ llm: failed, provider: 'p', model: 'm', users: ['x'] }),
    /RATE_LIMIT/,
  )

  const aborted = {
    stream: () => (async function* () {
      yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } }
    })(),
  }
  await assert.rejects(
    () => distillText({ llm: aborted, provider: 'p', model: 'm', users: ['x'] }),
    /aborted/,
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
