#!/usr/bin/env node
/**
 * 重新生成 lib/model-baseline.json。只有当你换了 transformers 版本、dtype，
 * 或者改了 PROBE_TEXTS 时才需要跑。
 *
 *   node scripts/make-model-baseline.mjs <运行时目录> <模型 id> [更多模型 id...]
 *
 * 例：node scripts/make-model-baseline.mjs ../jiuji-runtime Xenova/bge-large-zh-v1.5
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { PROBE_TEXTS } from '../lib/model-doctor.js'
import { EXPECTED_RUNTIME_VERSION, readRuntimeVersion } from '../lib/model-manager.js'
import { loadSemantic } from '../lib/semantic.js'

const [runtimePath, ...models] = process.argv.slice(2)
if (runtimePath === undefined || models.length === 0) {
  console.error('用法：node scripts/make-model-baseline.mjs <运行时目录> <模型 id> [...]')
  process.exit(1)
}

const file = fileURLToPath(new URL('../lib/model-baseline.json', import.meta.url))
const existing = (() => {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return { models: {} } }
})()

const version = readRuntimeVersion(runtimePath)
if (version !== EXPECTED_RUNTIME_VERSION) {
  console.error(`运行时是 ${version || '(读不到)'}，标定版本是 ${EXPECTED_RUNTIME_VERSION}。拒绝生成。`)
  process.exit(1)
}

const cacheDir = join(homedir(), '.dsh', 'jiuji', 'models')
const quiet = { write: () => {} }
const baseline = { version, generatedAt: new Date().toISOString(), models: { ...existing.models } }

for (const model of models) {
  const embedder = await loadSemantic({ runtimePath, model, cacheDir, remoteHost: 'https://hf-mirror.com', log: quiet })
  if (embedder === null) {
    console.error(`加载失败：${model}`)
    process.exit(1)
  }
  const vectors = await embedder.embed(PROBE_TEXTS)
  const flat = new Float32Array(vectors.length * vectors[0].length)
  vectors.forEach((vector, row) => flat.set(vector, row * vectors[0].length))
  baseline.models[model] = {
    dim: vectors[0].length,
    count: vectors.length,
    vectors: Buffer.from(flat.buffer).toString('base64'),
  }
  console.log(`${model}：${vectors.length} 条 × ${vectors[0].length} 维`)
}

writeFileSync(file, JSON.stringify({
  note: 'vectors 是 Float32 小端 base64；改动 PROBE_TEXTS 或运行时版本后用 scripts/make-model-baseline.mjs 重新生成。',
  ...baseline,
}, null, 1), 'utf8')
console.log('已写入 ' + file)
