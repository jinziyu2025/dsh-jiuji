#!/usr/bin/env node
/**
 * 生成插件市场索引 market/index.json。
 *
 * 前提：已经 `git remote add origin https://github.com/<你>/<仓库>.git` 并推送过。
 * 用法：npm run market-index
 *
 * 说明：索引里的 source 必须指向一个**具体的 commit**，所以生成时要能读 HEAD。
 * 生成后把 market/index.json 提交并推送，然后用户可以把这个文件的 raw 地址
 * 加到 DSH 的插件市场里（需要先启用实验性的 plugin-market 包）。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

let remote
try {
  remote = git(['config', '--get', 'remote.origin.url'])
} catch {
  console.error('没有找到 origin 远端。先执行：git remote add origin https://github.com/<你>/<仓库>.git')
  process.exit(1)
}

// 把 SSH 远端写法（git@host:user/repo）也转成 https
const httpsUrl = remote
  .replace(/^git@([^:]+):/, 'https://$1/')
  .replace(/\.git$/, '')
const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(httpsUrl)
if (match === null) {
  console.error('只支持 GitHub 仓库，当前 origin 是：' + remote)
  process.exit(1)
}
const [, owner, repo] = match

const commit = git(['rev-parse', 'HEAD'])
const rawBase = `https://raw.githubusercontent.com/${owner}/${repo}/${commit}`
const version = pkg.version
const now = Math.floor(Date.now() / 1000)

const index = {
  format: 1,
  title: { en: 'JiuJi', zh: '久记' },
  description: {
    en: 'Plugins by JiuJi: local long-term memory for DSH.',
    zh: '久记的插件：给 DSH 的本地长期记忆。',
  },
  metadata: {
    categories: {
      memory: { title: { en: 'Memory', zh: '记忆' } },
    },
    labels: {
      local: { title: { en: 'Local only', zh: '纯本地' } },
      experimental: { title: { en: 'Experimental', zh: '测试版' } },
    },
    sortKeys: {},
  },
  plugins: [
    {
      name: pkg.name,
      title: { en: 'JiuJi long-term memory', zh: '久记 · 长期记忆' },
      description: {
        en: 'A new chat, and it still remembers what you decided last week. Local only, no API key. Measured: 20 of 23 questions answered first try.',
        zh: '新开一个对话，它还认得你上周定过什么。纯本地、不联网、不用 API Key——23 道题 20 道一次答对。',
      },
      icon: `${rawBase}/icon.svg`,
      author: owner,
      homepage: `${httpsUrl}#readme`,
      repository: { url: httpsUrl },
      metadata: {
        category: 'memory',
        keywords: ['memory', 'long-term', 'local', 'recall', '记忆', '长期记忆', '上下文', '跨对话', '不用重复交代'],
        labels: ['local'],
        sortKeys: {},
      },
      versions: [
        {
          version,
          publishTimestamp: now,
          source: { type: 'git', url: `${httpsUrl}.git`, commit },
          engines: { dsh: '>=0.2.0' },
        },
      ],
    },
  ],
}

mkdirSync(join(root, 'market'), { recursive: true })
const target = join(root, 'market', 'index.json')
writeFileSync(target, JSON.stringify(index, null, 2) + '\n', 'utf8')

const rawIndex = `https://raw.githubusercontent.com/${owner}/${repo}/main/market/index.json`
console.log('已生成：' + target)
console.log('仓库：' + httpsUrl)
console.log('版本：' + version + ' @ ' + commit.slice(0, 8))
console.log('')
console.log('提交并推送之后，索引地址是（用分支名，永远指向最新）：')
console.log('  ' + rawIndex)
