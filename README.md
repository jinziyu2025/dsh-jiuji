# 久记 · DSH 长期记忆插件

不用你提醒，它自己会翻你以前说过的话。

DSH（DeepSeek Harness）的本地长期记忆插件：把会话里你说过的**事实 / 偏好 / 决定**切成小卡片，下一次相关提问时自动挑出最相关的 1~3 张，放在这句话后面交给模型。

- 只用本机数据，不发任何网络请求
- 每次最多 3 张、600 字，超时 300ms 就放弃，不卡对话
- 三档记忆范围：仅本对话 / 本工作区 / 全部对话
- 每一轮都能在日志里查到「查了什么、命中什么、注入什么、耗时多少」

## 安装

**本地目录安装**（开发时用）

```
Plugins → Add plugin → 填入本仓库的绝对路径
```

或者用 DSH 的插件管理能力直接装：

```json
{ "name": "dsh-jiuji", "dsh": { "bundle": { "patch": "./cordis.patch.yml" } } }
```

装好后在 Plugins 页面里启用 `久记 · 长期记忆`，下一条消息起生效。

## 配置

写在插件行的 `config` 里（`cordis.patch.yml` 的 `jiuji-memory`）：

| 字段 | 默认 | 说明 |
|---|---|---|
| `preset` | `balanced` | `conservative` / `balanced` / `aggressive` |
| `enabled` | `true` | 总开关 |
| `scope` | `workspace` | `session` / `workspace` / `all` |
| `recallEnabled` | `true` | 只控"使用记忆" |
| `captureEnabled` | `true` | 只控"记录新记忆" |
| `timeoutMs` | `300` | 检索死线 |
| `dedupeTurns` | `3` | 同一张卡在多少轮内不重复注入（0 = 关） |
| `semanticEnabled` | `false` | 本地语义检索开关（需本机运行时 + 模型） |
| `semanticRuntime` | `''` | 运行时目录（含 `index.mjs`），空则关闭语义 |
| `semanticModel` | `bge-base-zh-v1.5` | 本地 ONNX 模型 |

预设只填你没显式写的字段，显式写了的以你为准：

| 预设 | 最多带 | 字面门槛 | 语义门槛 / 差距 | 评测 |
|---|---|---|---|---|
| `conservative` | 1 | 1.0 | 0.62 / 0.10 | 13 次注入全对、0 噪音 |
| `balanced` | 3 | 0.8 | 0.55 / 0.05 | 命中@1 13/16、噪音 21% |
| `aggressive` | 3 | 0.6 | 0.52 / 0.04 | 命中同均衡、噪音 44%（更杂） |

## 数据

```
~/.dsh/jiuji/cards/cards.json     记忆卡片
~/.dsh/jiuji/cards/deleted.json   删除墓碑（防止回填复活）
~/.dsh/jiuji/recall.jsonl         每轮召回日志
```

管理：`node bin/jiuji.mjs list | rm <id 或片段> | clear`。
删除会记墓碑——卡片是从会话记录派生的，不记墓碑的话下次回填会把它重新生成出来。

## 工作方式

1. **索引**：读取 `~/.dsh/sessions` 下同工作区会话的 `session.v4.jsonl.zstd`（zstd 分帧、按帧解压），按轮切成卡片；只记用户说过的话。
2. **召回**：`agent/pre-step` 钩子里，先把本轮输入"去杂"（丢掉指令句、引用回来的记忆块），再分词（中文双字 + 英文词 + 同义词映射），算 idf 加权匹配，去掉"这个/项目/什么"这类泛词，只有命中**具体词**的卡片才算候选。
   开了本地语义后多一路：整句过一遍本地小模型，只有"语义足够明确且与第二名拉开差距"时才放行语义卡片，避免语义分把 3 个位置塞满。
3. **注入**：把 1~3 张卡片拼成一段 `【参考记忆 · 可能已过时；与当前对话冲突时，以当前对话为准】`，插在本轮 user 消息之后进入模型上下文。

## 已知限制

- 默认字面检索；开了本地语义能覆盖同义改写，但仍会漏（评测 16 条正例：字面漏 4、加语义漏 1）。
- 抽取是规则式的，只认带明显信号的句子（决定 / 偏好 / 事实）。
- 卡片只增不减，靠 `minScore` + 条数上限控制噪音。
- 注入内容是一条真实的 user 消息，会留在对话记录里并占用后续上下文。
- 单机，不跨设备；语义模型只在本机，不经网络。
- 长文粘贴（>900 字或明显文档结构）不入记忆。
- 密钥类文本入库前会被打码；看起来仍像凭证的卡片不会被注入。

## 测试

```
node --test
```

覆盖：密钥打码、工作区路径归一、重复注入窗口、关键字选取的返回形状。

## 开发

```
plugins/dsh-jiuji/
├─ index.js              插件入口：捕获、召回、注入
├─ lib/config.js         配置归一化与默认值（三档预设）
├─ lib/store.js          卡片存储（JSON，mtime 热加载 + 删除墓碑）
├─ lib/extract.js        规则式抽取、查询去杂
├─ lib/recall.js         分词打分与选取
├─ lib/tokenize.js       中文双字切分、泛词表、同义词
├─ lib/sensitive.js      密钥打码与敏感判定
├─ lib/paths.js          工作区路径归一
├─ lib/dedupe.js         重复注入窗口
├─ lib/backfill.js       历史会话回填（zstd 分帧解析）
├─ lib/semantic.js       可选的本地语义通道
└─ lib/log.js            召回日志
```

改完代码后，在 DSH 里停用再启用本插件即可重新加载（无需重启应用）。
