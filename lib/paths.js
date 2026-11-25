/**
 * Workspace identity for memory scoping. Windows paths differ in case and
 * trailing separators, so compare a normalized form instead of raw strings.
 */
export function normalizeWorkspace(value) {
  if (typeof value !== 'string') return ''
  let path = value.trim().replace(/\//g, '\\').replace(/\\+$/, '')
  if (path === '') return ''
  if (process.platform === 'win32') path = path.toLowerCase()
  return path
}

export function sameWorkspace(a, b) {
  const left = normalizeWorkspace(a)
  return left !== '' && left === normalizeWorkspace(b)
}
