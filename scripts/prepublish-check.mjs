#!/usr/bin/env node
/**
 * 发布前自检：扫仓库文件（可选再扫 git 历史）里的个人信息与凭证特征。
 *
 *   node scripts/prepublish-check.mjs
 *   node scripts/prepublish-check.mjs --history
 *
 * 追加自定义黑名单（逗号分隔）：
 *   JIUJI_DENY="10506,贾维斯" node scripts/prepublish-check.mjs
 *
 * 命中即退出码 1，用于提交前拦截。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = process.cwd()
const withHistory = process.argv.includes('--history')
const deny = (process.env.JIUJI_DENY ?? '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)

/** 测试里用的假字符串，允许出现。 */
const DUMMIES = new Set(['sk-abcdefghijklmnopqrstuvwx', 'abcdefghijklmnopqrstuvwxyz'])

const CHECKS = [
  { name: 'DeepSeek/OpenAI 风格密钥', re: /sk-[A-Za-z0-9_-]{16,}/g },
  { name: '云厂商 AccessKey', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'GitHub token', re: /\b(?:ghp|gho|github_pat)_[A-Za-z0-9_]{20,}/g },
  { name: 'Bearer 凭证', re: /\bBearer\s+[A-Za-z0-9\-._~+/]{20,}={0,2}/g },
  { name: '邮箱', re: /[\w.+-]+@[\w-]+\.[a-z]{2,}/gi },
  { name: '长哈希', re: /\b[0-9a-f]{32,}\b/g },
]

function listFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(full))
    else if (entry.size === 0 || statSync(full).size < 512 * 1024) out.push(full)
  }
  return out
}

function scan(text, where) {
  const findings = []
  // 市场索引里的 commit 与图标地址都含 40 位 commit，属于合法内容，先替换掉再扫
  const cleaned = String(text ?? '')
    .replace(/"commit"\s*:\s*"[0-9a-f]{40}"/g, '"commit":"[sha]"')
    .replace(/\/[0-9a-f]{40}\//g, '/[sha]/')
  for (const { name, re } of CHECKS) {
    for (const match of cleaned.matchAll(re)) {
      const value = match[0]
      if (DUMMIES.has(value) || DUMMIES.has(value.replace(/^Bearer\s+/, ''))) continue
      findings.push(`${where}  ${name}  ${value.slice(0, 12)}…`)
    }
  }
  for (const word of deny) {
    if (cleaned.includes(word)) findings.push(`${where}  黑名单词  ${word}`)
  }
  return findings
}

const findings = []

// 1) 真实本机绝对路径（带 <占位符> 的文档示例不算）
const PATH_RE = /[A-Za-z]:\\[^\s"'`）)]+/g
for (const file of listFiles(root)) {
  if (file.endsWith('prepublish-check.mjs')) continue
  const text = readFileSync(file, 'utf8')
  for (const match of text.matchAll(PATH_RE)) {
    const value = match[0]
    // 文档占位符不算；只在本机真实存在的路径才值得报警（测试里的假路径自然不存在）
    if (value.includes('<') || value.includes('…')) continue
    if (!existsSync(value)) continue
    findings.push(`${relative(root, file)}  本机绝对路径  ${value}`)
  }
  findings.push(...scan(text, relative(root, file)))
}

// 2) git 历史
if (withHistory) {
  try {
    const history = execFileSync('git', ['log', '-p', '--all', '--pretty=format:%h %s'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    findings.push(...scan(history, 'git-history'))
  } catch (error) {
    console.warn('读取 git 历史失败，跳过：' + String(error.message).slice(0, 120))
  }
}

if (findings.length === 0) {
  console.log('✓ 未发现个人信息或凭证特征' + (withHistory ? '（含 git 历史）' : ''))
  process.exit(0)
}
console.log('✗ 发现 ' + findings.length + ' 处可疑内容：')
for (const line of [...new Set(findings)]) console.log('  ' + line)
process.exit(1)
