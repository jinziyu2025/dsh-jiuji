import { test } from 'node:test'
import assert from 'node:assert/strict'

import { messageText } from '../index.js'

test('消息内容的各种形状都能取出文字', () => {
  assert.equal(messageText('纯字符串'), '纯字符串')
  assert.equal(messageText([{ type: 'text', text: '第一段' }, { type: 'text', text: '第二段' }]), '第一段\n第二段')
  assert.equal(messageText([{ type: 'text', text: '有字' }, { type: 'image' }]), '有字')
})

test('缺字段、脏字段一律不抛错', () => {
  assert.equal(messageText(undefined), '')
  assert.equal(messageText(null), '')
  assert.equal(messageText([]), '')
  assert.equal(messageText({}), '')
  assert.equal(messageText([null, undefined, 42]), '')
  assert.equal(messageText([{ type: 'text' }]), '')
  assert.equal(messageText([{ type: 'text', text: 123 }]), '')
})
