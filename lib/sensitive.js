/**
 * Secret hygiene: keys and tokens must never become memory — an injected card is
 * sent to the model on every later turn and written to the recall log.
 */
const RULES = [
  { re: /sk-[A-Za-z0-9_-]{16,}/g, replacement: 'sk-***' },
  { re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, replacement: '[redacted-key]' },
  { re: /\b(?:ghp|gho|github_pat)_[A-Za-z0-9_]{20,}/g, replacement: '[redacted-token]' },
  { re: /(\bBearer\s+)[A-Za-z0-9\-._~+/]{20,}={0,2}/gi, replacement: '$1***' },
  {
    re: /((?:密码|口令|密钥|秘钥|私钥|令牌|api[_-]?key|apikey|secret|access[_-]?key|token)\s*(?:[:=：是为]|\bis\b)\s*)([^\s，。；;、,]{6,})/gi,
    replacement: (match, prefix, value) => (value.includes('***') ? match : prefix + '***'),
  },
  { re: /\b[0-9a-f]{32,}\b/gi, replacement: '[redacted-hash]' },
  { re: /\b[A-Za-z0-9+/]{40,}={0,2}\b/g, replacement: '[redacted-blob]' },
]

/** Mask every recognised secret; returns the input unchanged when nothing matches. */
export function redactSecrets(text) {
  let out = String(text ?? '')
  for (const { re, replacement } of RULES) out = out.replace(re, replacement)
  return out
}

/** True when the text still contains something that looks like a credential. */
export function isSensitive(text) {
  const value = String(text ?? '')
  return RULES.some(({ re }) => {
    const probe = new RegExp(re.source, re.flags.replace('g', ''))
    return probe.test(value)
  })
}
