import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  EXPECTED_RUNTIME_VERSION,
  MODEL_CHOICES,
  MODEL_FILES,
  downloadModel,
  filePlan,
  formatModelStatus,
  modelDir,
  modelInstalled,
  planModelAction,
  readOverride,
  readRuntimeVersion,
  resolveModel,
  runtimeReady,
  writeOverride,
} from '../lib/model-manager.js'

const temp = () => mkdtempSync(join(tmpdir(), 'jiuji-model-'))

function fakeRuntime() {
  const dir = temp()
  writeFileSync(join(dir, 'index.mjs'), 'export const env = {}\n')
  return dir
}

function fakeModel(cacheDir, model) {
  mkdirSync(join(modelDir(cacheDir, model), 'onnx'), { recursive: true })
  for (const name of MODEL_FILES) writeFileSync(join(modelDir(cacheDir, model), ...name.split('/')), 'x')
}

test('三个选项、四个必需文件，大小写在明面上', () => {
  assert.deepEqual(MODEL_CHOICES.map((item) => item.id), ['none', 'small', 'large'])
  assert.equal(MODEL_CHOICES.find((item) => item.id === 'large').sizeMB, 312)
  assert.equal(MODEL_FILES.length, 4)
  assert.ok(MODEL_FILES.includes('onnx/model_quantized.onnx'))
})

test('运行时与模型是否就位', () => {
  const cache = temp()
  const runtime = fakeRuntime()
  assert.equal(runtimeReady(runtime), true)
  assert.equal(runtimeReady(join(runtime, 'nope')), false)
  assert.equal(runtimeReady(''), false)

  assert.equal(modelInstalled(cache, 'Xenova/bge-base-zh-v1.5'), false)
  fakeModel(cache, 'Xenova/bge-base-zh-v1.5')
  assert.equal(modelInstalled(cache, 'Xenova/bge-base-zh-v1.5'), true)
})

test('override 优先于配置文件，坏文件自动忽略', () => {
  const dir = temp()
  assert.equal(resolveModel(dir, 'Xenova/bge-base-zh-v1.5'), 'Xenova/bge-base-zh-v1.5')
  writeOverride(dir, 'Xenova/bge-large-zh-v1.5')
  assert.equal(resolveModel(dir, 'Xenova/bge-base-zh-v1.5'), 'Xenova/bge-large-zh-v1.5')
  writeFileSync(join(dir, 'model.json'), '{ 坏掉的 json')
  assert.equal(readOverride(dir), null)
  assert.equal(resolveModel(dir, 'Xenova/bge-base-zh-v1.5'), 'Xenova/bge-base-zh-v1.5')
})

test('计划：未知选项、关掉、缺运行时、已下载、需下载', () => {
  const cache = temp()
  const runtime = fakeRuntime()

  assert.equal(planModelAction({ runtimePath: runtime, cacheDir: cache, choiceId: 'huge' }).ok, false)
  assert.equal(planModelAction({ runtimePath: runtime, cacheDir: cache, choiceId: 'none' }).action, 'none')
  assert.equal(planModelAction({ runtimePath: '', cacheDir: cache, choiceId: 'large' }).ok, false)
  assert.equal(planModelAction({ runtimePath: runtime, cacheDir: cache, choiceId: 'large' }).action, 'download')

  fakeModel(cache, 'Xenova/bge-large-zh-v1.5')
  assert.equal(planModelAction({ runtimePath: runtime, cacheDir: cache, choiceId: 'large' }).action, 'already')
})

test('缺运行时的提示要给出下一步，而不是只说"没装好"', () => {
  const plan = planModelAction({ runtimePath: '', cacheDir: temp(), choiceId: 'large' })
  assert.equal(plan.ok, false)
  assert.equal(plan.action, 'none')
  assert.ok(plan.reason.includes('index.mjs'))
  assert.ok(plan.reason.includes('npm install'))
  assert.ok(plan.reason.includes('docs/MODEL.md'))
})

test('下载地址与落盘位置一一对应', () => {
  const plan = filePlan({ cacheDir: 'C:\\cache', model: 'Xenova/bge-large-zh-v1.5', remoteHost: 'https://hf-mirror.com' })
  assert.equal(plan.length, MODEL_FILES.length)
  assert.ok(plan[0].url.startsWith('https://hf-mirror.com/Xenova/bge-large-zh-v1.5/resolve/main/'))
  assert.ok(plan[3].path.endsWith(join('onnx', 'model_quantized.onnx')))
})

test('下载：写临时文件再改名，进度可回报，内容正确', async () => {
  const cache = temp()
  const chunks = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]
  const fakeFetch = async (url) => ({
    ok: true,
    status: 200,
    headers: { get: () => '5' },
    body: (async function* () { for (const chunk of chunks) yield chunk })(),
  })
  const progress = []
  const result = await downloadModel({
    cacheDir: cache,
    model: 'Xenova/bge-large-zh-v1.5',
    remoteHost: 'https://hf-mirror.com',
    fetchImpl: fakeFetch,
    onProgress: (done, total) => progress.push([done, total]),
  })
  assert.equal(result.files.length, MODEL_FILES.length)
  assert.equal(progress.at(-1)[0], 5 * MODEL_FILES.length)
  const onnx = join(modelDir(cache, 'Xenova/bge-large-zh-v1.5'), 'onnx', 'model_quantized.onnx')
  assert.deepEqual([...readFileSync(onnx)], [1, 2, 3, 4, 5])
})

test('下载失败不留下"看起来已安装"的目录', async () => {
  const cache = temp()
  const fakeFetch = async () => ({ ok: false, status: 404, headers: { get: () => null }, body: null })
  await assert.rejects(
    () => downloadModel({ cacheDir: cache, model: 'Xenova/bge-large-zh-v1.5', remoteHost: 'https://hf-mirror.com', fetchImpl: fakeFetch }),
    /HTTP 404/,
  )
  assert.equal(modelInstalled(cache, 'Xenova/bge-large-zh-v1.5'), false)
})

test('状态文本说清运行时、当前模型、谁已下载', () => {
  const cache = temp()
  const runtime = fakeRuntime()
  fakeModel(cache, 'Xenova/bge-base-zh-v1.5')
  const text = formatModelStatus({
    runtimePath: runtime,
    cacheDir: cache,
    currentModel: 'Xenova/bge-base-zh-v1.5',
    downloading: null,
  })
  assert.ok(text.includes('运行时：已就绪'))
  assert.ok(text.includes('已下载'))
  assert.ok(text.includes('正在用'))
  assert.ok(text.includes('/jiuji model large'))

  const missing = formatModelStatus({ runtimePath: '', cacheDir: cache, currentModel: '', downloading: { model: 'x', percent: 42 } })
  assert.ok(missing.includes('运行时：缺失'))
  assert.ok(missing.includes('42%'))
})

function fakeRuntimeWithVersion(version) {
  const dir = fakeRuntime()
  const pkg = join(dir, 'node_modules', '@huggingface', 'transformers')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ version }))
  return dir
}

test('状态不再骗人：没下载的模型不写"正在用"，并显示语义开关', () => {
  const cache = temp()
  const runtime = fakeRuntime()

  const off = formatModelStatus({
    runtimePath: runtime,
    cacheDir: cache,
    currentModel: 'Xenova/bge-large-zh-v1.5',
    downloading: null,
    semanticEnabled: false,
  })
  assert.ok(off.includes('已选，未下载'))
  assert.ok(!off.includes('正在用'))
  assert.ok(off.includes('语义检索：已关闭'))

  fakeModel(cache, 'Xenova/bge-large-zh-v1.5')
  const on = formatModelStatus({
    runtimePath: runtime,
    cacheDir: cache,
    currentModel: 'Xenova/bge-large-zh-v1.5',
    downloading: null,
    semanticEnabled: true,
  })
  assert.ok(on.includes('已下载 ← 正在用'))
  assert.ok(on.includes('语义检索：已开启'))
})

test('运行时版本：标定版本说清楚，别的版本提示门槛可能偏', () => {
  const cache = temp()

  const ok = fakeRuntimeWithVersion(EXPECTED_RUNTIME_VERSION)
  const okText = formatModelStatus({ runtimePath: ok, cacheDir: cache, currentModel: '', downloading: null })
  assert.ok(okText.includes('标定版本'))
  assert.ok(!okText.includes('≠'))

  const drift = fakeRuntimeWithVersion('3.9.0')
  const driftText = formatModelStatus({ runtimePath: drift, cacheDir: cache, currentModel: '', downloading: null })
  assert.ok(driftText.includes('3.9.0'))
  assert.ok(driftText.includes('≠'))
  assert.ok(driftText.includes('语义门槛可能偏'))
})

test('readRuntimeVersion：读不到或读坏了都返回空串，不抛', () => {
  assert.equal(readRuntimeVersion(''), '')
  assert.equal(readRuntimeVersion(temp()), '')
  const broken = fakeRuntimeWithVersion('x')
  writeFileSync(join(broken, 'node_modules', '@huggingface', 'transformers', 'package.json'), '{ 坏掉的 json')
  assert.equal(readRuntimeVersion(broken), '')
  assert.equal(readRuntimeVersion(fakeRuntime()), '')
})
