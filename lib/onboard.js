import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Shown once per install, then never again; delete the file to see it again. */
const FILE = 'onboarded.json'

/** Where the install steps live; kept in one place so the notice cannot drift from the doc. */
export const MODEL_DOC_URL = 'https://github.com/jinziyu2025/dsh-jiuji/blob/main/docs/MODEL.md'

export function onboardingDone(dir) {
  return existsSync(join(dir, FILE))
}

export function markOnboarded(dir, at = new Date().toISOString()) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, FILE), JSON.stringify({ at }, null, 2))
  return join(dir, FILE)
}

/**
 * One note, on the first turn only. It tells the model to answer normally first
 * and then add a single sentence about the optional local model — so the user
 * reads the pitch inside a real answer instead of a wall of startup text.
 * No sizes: "一次性" is the part that matters, the numbers live in the linked doc.
 */
export function buildOnboardingNotice() {
  return [
    '【系统·一次性】这是这位用户装好久记后的第一次提问。',
    '先照常回答他上面这句话；答完另起一段，只补一句：',
    `久记已经在记你说过的话了（默认只做字面匹配）；想让"换个说法也能搜到"，可以装个本地模型（一次性装好，之后完全离线、不联网），装不装都能用。怎么装看这里：${MODEL_DOC_URL}`,
    '不要展开成清单，不要重复这句。他要是问怎么关，就说"先别记了"；想看状态打 /jiuji model。',
  ].join('\n')
}
