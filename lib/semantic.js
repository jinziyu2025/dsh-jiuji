import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

/**
 * Load the local embedding stack from a runtime directory that stays outside the
 * plugin package. Returns `null` when the runtime or the model is unavailable, so
 * recall can fall back to the keyword path without failing the step.
 */
export async function loadSemantic({ runtimePath, model, cacheDir, remoteHost, log }) {
  try {
    const mod = await import(pathToFileURL(join(runtimePath, 'index.mjs')).href)
    const { env, pipeline } = mod
    env.cacheDir = cacheDir
    if (typeof remoteHost === 'string' && remoteHost !== '') env.remoteHost = remoteHost
    env.allowLocalModels = true

    const extractor = await pipeline('feature-extraction', model, { dtype: 'q8' })

    return {
      model,
      async embed(texts) {
        const out = await extractor(texts, { pooling: 'cls', normalize: true })
        return out.tolist()
      },
    }
  } catch (error) {
    // A missing log must not turn a broken runtime into a thrown error: the caller
    // is told "unavailable" and falls back to keyword search either way.
    log?.write?.({ event: 'semantic-unavailable', error: String(error?.message ?? error).slice(0, 300) })
    return null
  }
}

export function cosine(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}
