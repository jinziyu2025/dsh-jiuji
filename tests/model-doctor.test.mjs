import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MODEL_FILES, modelDir } from '../lib/model-manager.js'
import {
  PROBE_TEXTS,
  TOLERANCE,
  checkVectors,
  formatDoctor,
  loadBaseline,
  runDoctor,
} from '../lib/model-doctor.js'

const MODEL = 'Xenova/bge-large-zh-v1.5'
const BASE = { dim: 3, vectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }
const quiet = { write: () => {} }

/** A cache directory that looks like the model is installed. */
function cacheWith(model) {
  const cache = mkdtempSync(join(tmpdir(), 'jiuji-doctor-'))
  const dir = modelDir(cache, model)
  mkdirSync(join(dir, 'onnx'), { recursive: true })
  for (const name of MODEL_FILES) writeFileSync(join(dir, ...name.split('/')), 'x')
  return cache
}

test('探针固定三条：基线就是照它们量的', () => {
  assert.equal(PROBE_TEXTS.length, 3)
  assert.ok(PROBE_TEXTS.every((text) => typeof text === 'string' && text !== ''))
})

test('向量一致就通过，偏了就不过，并报最差那一句', () => {
  const same = checkVectors([[1, 0, 0], [0, 1, 0], [0, 0, 1]], BASE)
  assert.equal(same.ok, true)
  assert.ok(same.worst >= TOLERANCE)

  const off = checkVectors([[0.9, 0.3, 0], [0, 1, 0], [0, 0, 1]], BASE)
  assert.equal(off.ok, false)
  assert.ok(off.worst < TOLERANCE)
  assert.equal(off.count, 3)
})

test('数量或维度对不上时判失败，并说清拿到什么、基线是什么', () => {
  const short = checkVectors([[1, 0, 0]], BASE)
  assert.equal(short.ok, false)
  assert.equal(short.count, 1)
  assert.equal(short.expected, 3)

  const narrow = checkVectors([[1, 0], [0, 1], [0, 0]], BASE)
  assert.equal(narrow.ok, false)
  assert.equal(narrow.gotDim, 2)
  assert.equal(narrow.dim, 3)

  assert.equal(checkVectors(undefined, BASE).ok, false)
  assert.ok(Number.isNaN(checkVectors([[1, 0, 0]], BASE).worst))
})

test('仓库里的基线覆盖两个可选模型，维度对得上探针数量', () => {
  for (const model of ['Xenova/bge-base-zh-v1.5', MODEL]) {
    const baseline = loadBaseline(model)
    assert.ok(baseline !== null, model)
    assert.equal(baseline.vectors.length, PROBE_TEXTS.length)
    assert.equal(baseline.vectors[0].length, baseline.dim)
    assert.equal(baseline.version, '3.8.1')
  }
  assert.equal(loadBaseline('Xenova/never-calibrated'), null)
})

test('自检文本：通过时给最差分数，不通过时给排查方向', () => {
  const pass = formatDoctor({
    model: MODEL,
    checked: { ok: true, dim: 1024, worst: 0.99998, tolerance: TOLERANCE, count: 3 },
    version: '3.8.1',
  })
  assert.ok(pass.includes('通过'))
  assert.ok(pass.includes('0.99998'))

  const fail = formatDoctor({
    model: MODEL,
    checked: { ok: false, dim: 1024, worst: 0.98, tolerance: TOLERANCE, count: 3 },
    version: '3.9.0',
  })
  assert.ok(fail.includes('不通过'))
  assert.ok(fail.includes('0.98000'))
  assert.ok(fail.includes('3.8.1'))

  const drift = formatDoctor({
    model: MODEL,
    checked: { ok: true, dim: 1024, worst: 0.99999, tolerance: TOLERANCE, count: 3 },
    version: '3.9.0',
  })
  assert.ok(drift.includes('门槛仍成立'))
})

test('runDoctor：没装模型 / 没基线 / 运行时起不来，各给各的下一步', async () => {
  const missing = await runDoctor({
    runtimePath: '',
    model: MODEL,
    cacheDir: mkdtempSync(join(tmpdir(), 'jiuji-empty-')),
    remoteHost: '',
    log: quiet,
  })
  assert.equal(missing.ok, false)
  assert.ok(missing.text.includes('没装'))

  const uncatalogued = await runDoctor({
    runtimePath: '',
    model: 'Xenova/never-calibrated',
    cacheDir: cacheWith('Xenova/never-calibrated'),
    remoteHost: '',
    log: quiet,
  })
  assert.equal(uncatalogued.ok, false)
  assert.ok(uncatalogued.text.includes('基线'))

  const noRuntime = await runDoctor({
    runtimePath: '',
    model: MODEL,
    cacheDir: cacheWith(MODEL),
    remoteHost: '',
    log: quiet,
  })
  assert.equal(noRuntime.ok, false)
  assert.ok(noRuntime.text.includes('运行时没跑起来'))
})

test('runDoctor：塞进基线向量就通过，塞进偏掉的就不通过', async () => {
  const cache = cacheWith(MODEL)
  const vectors = loadBaseline(MODEL).vectors
  const pass = await runDoctor({
    runtimePath: '',
    model: MODEL,
    cacheDir: cache,
    remoteHost: '',
    log: quiet,
    embedder: { embed: async () => vectors },
  })
  assert.equal(pass.ok, true)
  assert.ok(pass.text.includes('通过'))

  const shifted = vectors.map((vector, index) => (index === 0 ? vector.map(() => 0) : vector))
  const fail = await runDoctor({
    runtimePath: '',
    model: MODEL,
    cacheDir: cache,
    remoteHost: '',
    log: quiet,
    embedder: { embed: async () => shifted },
  })
  assert.equal(fail.ok, false)
  assert.ok(fail.text.includes('不通过'))
})
