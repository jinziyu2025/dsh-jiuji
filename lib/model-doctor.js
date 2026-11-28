import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { EXPECTED_RUNTIME_VERSION, modelInstalled, readRuntimeVersion } from './model-manager.js'
import { cosine, loadSemantic } from './semantic.js'

/**
 * Three fixed sentences. The baseline vectors were measured on exactly these, so
 * they must not change without regenerating `model-baseline.json`.
 */
export const PROBE_TEXTS = Object.freeze([
  '配色定为雾霾蓝',
  '部署要跑三次测试',
  '回复尽量短一点',
])

/** How close a fresh vector must be to the measured one. */
export const TOLERANCE = 0.9999

const BASELINE_FILE = fileURLToPath(new URL('./model-baseline.json', import.meta.url))

/** Measured vectors for one model, or null when this model was never calibrated. */
export function loadBaseline(model, file = BASELINE_FILE) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const entry = parsed?.models?.[model]
    if (typeof entry?.vectors !== 'string' || typeof entry.dim !== 'number') return null
    const raw = Buffer.from(entry.vectors, 'base64')
    const flat = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
    const vectors = []
    for (let i = 0; i < flat.length; i += entry.dim) vectors.push(Array.from(flat.subarray(i, i + entry.dim)))
    return { model, dim: entry.dim, vectors, version: parsed?.version ?? '' }
  } catch {
    return null
  }
}

/** Compare freshly embedded probe vectors against the baseline. */
export function checkVectors(vectors, baseline, tolerance = TOLERANCE) {
  const expected = baseline.vectors.length
  const dim = baseline.dim
  const count = Array.isArray(vectors) ? vectors.length : 0
  const gotDim = Array.isArray(vectors?.[0]) ? vectors[0].length : 0
  if (count !== expected || gotDim !== dim) {
    return { ok: false, dim, gotDim, count, expected, worst: Number.NaN, tolerance }
  }
  const worst = Math.min(...vectors.map((vector, index) => cosine(vector, baseline.vectors[index])))
  return { ok: Number.isFinite(worst) && worst >= tolerance, dim, gotDim, count, expected, worst, tolerance }
}

/** One-screen verdict, Chinese, no JSON. */
export function formatDoctor({ model, checked, version }) {
  const lines = [checked.ok
    ? `模型自检：通过（${model}，${checked.dim} 维）`
    : `模型自检：不通过（${model}，${checked.dim} 维）`]
  if (Number.isFinite(checked.worst)) {
    lines.push(`  最差一句相似度 ${checked.worst.toFixed(5)}（阈值 ${checked.tolerance}）`)
  } else {
    lines.push(`  向量形状对不上：拿到 ${checked.count} 条 × ${checked.gotDim} 维，基线是 ${checked.expected} 条 × ${checked.dim} 维`)
  }
  if (!checked.ok) {
    lines.push(`  先查运行时版本是不是 ${EXPECTED_RUNTIME_VERSION}、dtype 是不是 q8，再看模型目录里放的是不是这个模型的权重。`)
  } else if (version !== '' && version !== EXPECTED_RUNTIME_VERSION) {
    lines.push(`  运行时是 transformers ${version}（标定 ${EXPECTED_RUNTIME_VERSION}），但向量一致，门槛仍成立。`)
  }
  return lines.join('\n')
}

/**
 * Embed the probes and compare. `embedder` is injectable so tests never need a
 * real runtime; production passes nothing and loads the same stack recall uses.
 */
export async function runDoctor({ runtimePath, model, cacheDir, remoteHost, log, embedder = null }) {
  if (!modelInstalled(cacheDir, model)) {
    return { ok: false, text: `模型自检：没装 ${model}。先 /jiuji model large，装完再自检。` }
  }
  const baseline = loadBaseline(model)
  if (baseline === null) {
    return { ok: false, text: `模型自检：没有 ${model} 的基线数据，这个模型不在标定范围内。` }
  }
  const active = embedder ?? await loadSemantic({ runtimePath, model, cacheDir, remoteHost, log })
  if (active === null) {
    return { ok: false, text: '模型自检：运行时没跑起来。先按 docs/MODEL.md 把运行时装好，再看日志里的 semantic-unavailable。' }
  }
  const checked = checkVectors(await active.embed(PROBE_TEXTS), baseline)
  return { ...checked, text: formatDoctor({ model, checked, version: readRuntimeVersion(runtimePath) }) }
}
