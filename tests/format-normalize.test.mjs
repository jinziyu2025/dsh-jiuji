import { test } from 'node:test'
import assert from 'node:assert/strict'

import { relativeTime } from '../lib/format.js'
import { fold, foldWidth } from '../lib/normalize.js'
import { normalizeText, tokenize } from '../lib/tokenize.js'

const NOW = Date.parse('2026-11-26T12:00:00.000Z')

test('相对时间：从刚刚到几年前', () => {
  const at = (minutes) => new Date(NOW - minutes * 60 * 1000).toISOString()
  assert.equal(relativeTime(at(0.2), NOW), '刚刚')
  assert.equal(relativeTime(at(5), NOW), '5 分钟前')
  assert.equal(relativeTime(at(180), NOW), '3 小时前')
  assert.equal(relativeTime(at(60 * 24 * 3), NOW), '3 天前')
  assert.equal(relativeTime(at(60 * 24 * 70), NOW), '2 个月前')
  assert.equal(relativeTime(at(60 * 24 * 400), NOW), '1 年前')
  assert.equal(relativeTime('不是时间', NOW), '')
})

test('全角转半角', () => {
  assert.equal(foldWidth('ＡＢＣ１２３！'), 'ABC123!')
  assert.equal(foldWidth('全角　空格'), '全角 空格')
})

test('繁体常用字归一', () => {
  assert.equal(fold('這個專案'), '这个专案')
  assert.equal(fold('記憶開關'), '记忆开关')
})

test('繁体与简体检索一致', () => {
  const simplified = new Set(tokenize('这个项目的配色开关'))
  const traditional = new Set(tokenize('這個項目的配色開關'))
  for (const token of simplified) assert.equal(traditional.has(token), true, token)
})

test('全角与半角检索一致', () => {
  const half = new Set(tokenize('API 接口地址'))
  const full = new Set(tokenize('ＡＰＩ 接口地址'))
  for (const token of half) assert.equal(full.has(token), true, token)
})

test('卡片 id 对繁简/全半角不敏感', () => {
  assert.equal(normalizeText('記憶開關'), normalizeText('记忆开关'))
  assert.equal(normalizeText('ＡＰＩ'), normalizeText('API'))
})
