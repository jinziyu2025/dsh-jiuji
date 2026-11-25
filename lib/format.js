/** 相对时间：注入块里给每条记忆标年龄，模型自己判断新旧。 */
export function relativeTime(iso, now = Date.now()) {
  const time = Date.parse(String(iso ?? ''))
  if (!Number.isFinite(time)) return ''
  const diff = Math.max(0, now - time)
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`
  if (diff < 365 * day) return `${Math.floor(diff / (30 * day))} 个月前`
  return `${Math.floor(diff / (365 * day))} 年前`
}
