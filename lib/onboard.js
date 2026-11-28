import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Shown once per install, then never again; delete the file to see it again. */
const FILE = 'onboarded.json'

export function onboardingDone(dir) {
  return existsSync(join(dir, FILE))
}

export function markOnboarded(dir, at = new Date().toISOString()) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, FILE), JSON.stringify({ at }, null, 2))
  return join(dir, FILE)
}

/**
 * One short sentence that tells a new user what the plugin does and that a local
 * model is optional. It deliberately does not promise anything that needs a download.
 */
export function buildOnboardingNotice() {
  return [
    '【系统】久记已开始工作：它会把你以前说过的话记成小卡片，需要时自动带到提问旁边。',
    '默认只做字面匹配；想让"换个说法也能搜到"，打 /jiuji model 看本地模型选项（可选，约 100–300MB，不装也能用）。',
    '不想让它记就说一句"先别记了"，想看明细就打 /jiuji list。',
  ].join('\n')
}
