import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * What `/jiuji model` offers. Sizes are the quantized (q8) files actually
 * downloaded, not the fp32 originals: 98 MB and 312 MB, measured.
 */
export const MODEL_CHOICES = Object.freeze([
  { id: 'none', model: '', sizeMB: 0, label: '不装，只用字面检索' },
  { id: 'small', model: 'Xenova/bge-base-zh-v1.5', sizeMB: 98, label: '小模型，默认，够用' },
  { id: 'large', model: 'Xenova/bge-large-zh-v1.5', sizeMB: 312, label: '大模型，更准（推荐）' },
])

/** The four files a transformers.js feature-extraction pipeline needs on disk. */
export const MODEL_FILES = Object.freeze([
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/model_quantized.onnx',
])

/**
 * The transformers.js version the semantic thresholds were measured on. Another
 * version shifts the vectors a little, silently — the 0.55 / 0.05 cut-offs stop
 * meaning what they were calibrated to mean.
 */
export const EXPECTED_RUNTIME_VERSION = '3.8.1'

export function modelDir(cacheDir, model) {
  return join(cacheDir, ...String(model).split('/'))
}

export function modelInstalled(cacheDir, model) {
  if (cacheDir === '' || model === '') return false
  return MODEL_FILES.every((file) => existsSync(join(modelDir(cacheDir, model), file)))
}

export function runtimeReady(runtimePath) {
  return typeof runtimePath === 'string' && runtimePath !== '' && existsSync(join(runtimePath, 'index.mjs'))
}

/** The transformers.js version a runtime directory actually resolved, or '' when unreadable. */
export function readRuntimeVersion(runtimePath) {
  if (typeof runtimePath !== 'string' || runtimePath === '') return ''
  try {
    const file = join(runtimePath, 'node_modules', '@huggingface', 'transformers', 'package.json')
    if (!existsSync(file)) return ''
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return typeof parsed?.version === 'string' ? parsed.version : ''
  } catch {
    return ''
  }
}

/** Runtime line of `/jiuji model`: present or not, and whether the version is the calibrated one. */
function runtimeLine(runtimePath) {
  if (!runtimeReady(runtimePath)) return '运行时：缺失（装法见 docs/MODEL.md）'
  const version = readRuntimeVersion(runtimePath)
  if (version === '') return '运行时：已就绪（版本未知：没读到 transformers 的 package.json）'
  if (version === EXPECTED_RUNTIME_VERSION) return `运行时：已就绪（transformers ${version}，标定版本）`
  return `运行时：已就绪（transformers ${version} ≠ 标定 ${EXPECTED_RUNTIME_VERSION}，语义门槛可能偏）`
}

/** The model chosen through `/jiuji model`, which outranks the patch config. */
export function readOverride(dir) {
  const file = join(dir, 'model.json')
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return typeof parsed?.model === 'string' && parsed.model !== '' ? parsed : null
  } catch {
    return null
  }
}

export function writeOverride(dir, model) {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'model.json')
  writeFileSync(file, JSON.stringify({ model, updatedAt: new Date().toISOString() }, null, 2))
  return file
}

/** Resolve the model this install should use: override, then config, then default. */
export function resolveModel(dir, configured) {
  return readOverride(dir)?.model ?? configured
}

/**
 * Decide what a `/jiuji model <id>` request means, without touching the disk.
 * @returns {{ok: boolean, action: 'none'|'already'|'download', reason?: string, choice?: object}}
 */
export function planModelAction({ runtimePath, cacheDir, choiceId }) {
  const choice = MODEL_CHOICES.find((item) => item.id === choiceId)
  if (choice === undefined) {
    return { ok: false, action: 'none', reason: `没有「${choiceId}」这个选项，可选：${MODEL_CHOICES.map((item) => item.id).join(' / ')}` }
  }
  if (choice.id === 'none') return { ok: true, action: 'none', choice }
  if (!runtimeReady(runtimePath)) {
    return {
      ok: false,
      action: 'none',
      reason: [
        '本地语义运行时没装好（缺 index.mjs），装模型也跑不起来，所以先没下。三步：',
        '  1. 建一个空目录，比如 <你的目录>/jiuji-runtime',
        `  2. 里面放两个文件：index.mjs（一行：export * from '@huggingface/transformers'）和 package.json（依赖钉死 3.8.1）`,
        '  3. 在这个目录里跑 npm install（约 370 MB）',
        '然后把 semanticRuntime 指向这个目录。完整步骤见 docs/MODEL.md；仓库里的 docs/runtime-template/ 有这三份文件，可直接复制。',
      ].join('\n'),
    }
  }
  if (modelInstalled(cacheDir, choice.model)) return { ok: true, action: 'already', choice }
  return { ok: true, action: 'download', choice }
}

export function filePlan({ cacheDir, model, remoteHost }) {
  const base = `${remoteHost}/${model}/resolve/main`
  return MODEL_FILES.map((name) => ({
    name,
    url: `${base}/${name}`,
    path: join(modelDir(cacheDir, model), ...name.split('/')),
  }))
}

/**
 * Download one model. Streams each file to a temp name and renames it on
 * success, so an interrupted download never looks installed.
 */
export async function downloadModel({ cacheDir, model, remoteHost, fetchImpl = globalThis.fetch, onProgress = () => {}, signal }) {
  const files = filePlan({ cacheDir, model, remoteHost })
  let total = 0
  let done = 0
  for (const file of files) {
    const response = await fetchImpl(file.url, signal === undefined ? {} : { signal })
    if (!response.ok) throw new Error(`下载失败 ${file.name}: HTTP ${response.status}`)
    const declared = Number(response.headers?.get?.('content-length') ?? 0)
    const expected = Number.isFinite(declared) && declared > 0 ? declared : 0
    total += expected
    mkdirSync(join(file.path, '..'), { recursive: true })
    const tmp = file.path + '.part'
    const sink = createWriteStream(tmp)
    try {
      for await (const chunk of response.body) {
        sink.write(chunk)
        done += chunk.length
        onProgress(done, total, file.name)
      }
    } finally {
      sink.end()
      await new Promise((resolve, reject) => {
        sink.on('finish', resolve)
        sink.on('error', reject)
      })
    }
    renameSync(tmp, file.path)
  }
  return { files: files.map((file) => file.name), bytes: done }
}

export function formatModelStatus({ runtimePath, cacheDir, currentModel, downloading, semanticEnabled }) {
  const lines = []
  lines.push(runtimeLine(runtimePath))
  if (semanticEnabled !== undefined) {
    lines.push(semanticEnabled
      ? '语义检索：已开启（模型就位后会参与召回）'
      : '语义检索：已关闭（`semanticEnabled` 为 false，现在只用字面检索）')
  }
  lines.push(`当前模型：${currentModel === '' ? '未设置' : currentModel}`)
  lines.push('')
  lines.push('可选项：')
  for (const choice of MODEL_CHOICES) {
    if (choice.id === 'none') {
      lines.push(`  · none   ${choice.label}`)
      continue
    }
    const installed = modelInstalled(cacheDir, choice.model)
    const state = installed ? '已下载' : `未下载（约 ${choice.sizeMB} MB）`
    // "正在用" only when the files are really there; a configured-but-absent
    // model is "已选" — saying 正在用 here made new users think it was running.
    const mark = choice.model !== currentModel
      ? ''
      : installed ? ' ← 正在用' : ' ← 已选，未下载'
    lines.push(`  · ${choice.id.padEnd(5)} ${choice.label}｜${state}${mark}`)
  }
  if (downloading !== null && downloading !== undefined) {
    lines.push('')
    lines.push(`正在下载 ${downloading.model}：${downloading.percent ?? 0}%`)
  }
  lines.push('')
  lines.push('用法：/jiuji model small 或 /jiuji model large（下完自动切换并重建索引）')
  return lines.join('\n')
}
