import { fold } from './normalize.js'
import { SYLLABLE_CHARS } from './pinyin-data.js'

/** 汉字 → 无调拼音，首次使用时从音节表反建。 */
let CHAR_PINYIN = null
function pinyinOf(char) {
  if (CHAR_PINYIN === null) {
    CHAR_PINYIN = new Map()
    for (const [syllable, chars] of Object.entries(SYLLABLE_CHARS)) {
      for (const item of chars) CHAR_PINYIN.set(item, syllable)
    }
  }
  return CHAR_PINYIN.get(char)
}

const STOP_CHARS = new Set('的了是在和就都也不很我你他她它这那有要会能给把被让对说个上下里'.split(''))

/** Very common bigrams: matched, but they carry little meaning on their own. */
export const GENERIC_BIGRAMS = new Set([
  '这个', '那个', '一个', '什么', '怎么', '可以', '我们', '你们', '他们', '它们',
  '现在', '时候', '然后', '因为', '所以', '如果', '但是', '就是', '不是', '没有',
  '一下', '有点', '一点', '起来', '出来', '东西', '事情', '问题', '需要', '应该',
  '还是', '已经', '知道', '觉得', '希望', '帮我', '请你', '麻烦', '项目', '文件',
  '内容', '上面', '下面', '前面', '后面', '里面', '外面', '大家', '这些', '那些',
])

/** Words that mean the same thing for retrieval; both sides map to one token. */
const SYNONYM_GROUPS = [
  ['配色', '颜色', '色调', '色系', '主色', '主题色', '色板', '调色', 'color', 'colour', 'palette'],
  ['界面', 'ui', '画面', '版式', '布局', '排版', 'layout'],
  ['字体', '字号', '字型', '字形', 'typeface', 'font'],
  ['按钮', '按键', '控件', 'button'],
  ['背景', '底色', '底图', 'background'],
  ['深色', '暗色', '夜间', '黑底', '暗黑'],
  ['浅色', '亮色', '白底', '明亮'],
  ['登录', '登陆', '注册', '账号', '帐号', 'login', 'signin'],
  ['部署', '上线', '发布', '打包', 'ship', 'deploy', 'release'],
  ['文档', '说明', '手册', 'readme', 'docs', 'doc'],
  ['价格', '费用', '价钱', '报价', '成本', 'price', 'cost', 'budget', '预算'],
  ['客户', '用户', '甲方', '需求方', 'user', 'customer'],
  ['视频', '短片', '片子', '片子素材', 'video'],
  ['数据库', 'db', '库表', '数据表', 'database'],
  ['接口', 'api', 'endpoint', '接口地址'],
  ['截图', '配图', '图片', '插图', 'image', 'screenshot'],
  ['名字', '名叫', '店名', '命名', '称为', '标题', '叫'],
  ['时间', '几点', '营业时间', '开门', '关门', '开始', '结束'],
  ['导出', 'export'],
  ['导入', 'import'],
]

const SYNONYM_INDEX = new Map()
SYNONYM_GROUPS.forEach((group, index) => {
  for (const word of group) SYNONYM_INDEX.set(word.toLowerCase(), '#s' + index)
})

/** A matched bigram carries weight only when it is specific, not common glue. */
export function isGenericTerm(term) {
  if (GENERIC_BIGRAMS.has(term)) return true
  // A bigram that starts with a function character is usually a cross-word artefact
  // ("个项", "的配"), while "存在" or "放在" are real content.
  if (term.length === 2 && STOP_CHARS.has(term[0])) return true
  return false
}

/** Normalized text used for card identity and repeat detection. */
export function normalizeText(text) {
  return fold(text).replace(/[\s\u3000]+/g, '').replace(/[，。！？；：、,.!?;:"'`（）()【】\[\]]/g, '')
}

/** Latin words, Chinese bigrams, plus one canonical token per synonym group. */
export function tokenize(text) {
  const out = new Set()
  const lower = fold(text)
  if (lower === '') return []
  for (const match of lower.matchAll(/[a-z0-9][a-z0-9_.:/-]{1,}/g)) out.add(match[0])
  const runs = lower.match(/[\u4e00-\u9fff]+/g) ?? []
  const bigrams = new Set()
  for (const run of runs) {
    if (run.length === 1) {
      out.add(run)
      continue
    }
    for (let i = 0; i + 2 <= run.length; i++) {
      const bigram = run.slice(i, i + 2)
      if (STOP_CHARS.has(bigram[0]) && STOP_CHARS.has(bigram[1])) continue
      bigrams.add(bigram)
      out.add(bigram)
      // 拼音输入容错：只给"具体词"登记拼音，"xiangmu" 这种泛词拼音只会添乱
      if (!isGenericTerm(bigram)) {
        const first = pinyinOf(bigram[0])
        const second = pinyinOf(bigram[1])
        if (first !== undefined && second !== undefined) out.add(first + second)
      }
    }
  }
  for (const [word, canonical] of SYNONYM_INDEX) {
    if (word.length === 2 ? bigrams.has(word) : lower.includes(word)) out.add(canonical)
  }
  return [...out]
}


