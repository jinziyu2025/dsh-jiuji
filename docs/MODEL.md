# 让本地语义模型跑起来（可选）

插件自己**不带模型，也不带跑模型的运行时**。想要"换个说法也能搜到"，得自己补两样东西，都是一次性的：

| 要装什么 | 多大 | 装在哪 |
|---|---|---|
| 运行时（transformers.js + onnxruntime） | 约 370 MB | 你自己指定一个目录 |
| 模型（`small` 98 MB 或 `large` 312 MB，选一个） | 98 MB / 312 MB | `~/.dsh/jiuji/models/`（插件自动放） |

**顺序不能反。** 运行时没装好时 `/jiuji model large` 会直接拒绝，不会让你白下 312 MB。

装完之后全程在本机跑，**之后完全离线**，也不会把任何内容传出去。

---

## 第一步：搭运行时

需要一个 Node.js（建议 20 以上；开发机是 26，更老的没验证过）。

选一个你喜欢的目录，比如 `<你的目录>/jiuji-runtime/`，在里面放两个文件。

**`package.json`**

```json
{
  "name": "jiuji-local-runtime",
  "private": true,
  "type": "module",
  "dependencies": {
    "@huggingface/transformers": "3.8.1"
  }
}
```

**`index.mjs`** —— 整个文件就这一行：

```js
export * from '@huggingface/transformers'
```

然后在那个目录里装依赖：

```bash
npm install
```

约 370 MB，主要是 onnxruntime 的本机二进制（Windows / macOS / Linux 各装自己那份）。国内慢的话先给 npm 换个镜像。

> 如果你是从仓库装的，`docs/runtime-template/` 里就有这三份文件，可以直接复制出来用；装完找不到也没关系，照上面手写两个文件一样能跑。

## 第二步：把插件指向它

在插件配置里（`cordis.patch.yml` 里 id 为 `jiuji-memory` 的那一项）：

```yaml
- id: jiuji-memory
  name: dsh-jiuji
  config:
    semanticEnabled: true
    semanticRuntime: '<你的目录>/jiuji-runtime'
```

**这里填的是目录，不是 `index.mjs` 文件本身。** 插件会自己去这个目录里 import `index.mjs`。

## 第三步：装模型

在对话里打：

```
/jiuji model large
```

从 hf-mirror 下载约 312 MB，落到 `~/.dsh/jiuji/models/Xenova/bge-large-zh-v1.5/`，**下完自动切换、自动重建索引，不用重启**。

想要小一号就 `/jiuji model small`（98 MB）。

## 第四步：确认

```
/jiuji model
```

会看到运行时在不在、当前用的是哪个模型、`small` / `large` 各自装没装（带大小），正在下载时多一行百分比。

## 第五步（可选）：自检跑出来的是不是同一套向量

装好不等于跑对。想看"我这台机器算出来的向量和标定基线一不一致"，打：

```
/jiuji model doctor
```

它会拿三句固定的话过一遍本地模型，和仓库里量好的基线比对：

```
模型自检：通过（Xenova/bge-large-zh-v1.5，1024 维）
  最差一句相似度 1.00000（阈值 0.9999）
```

不通过时会告诉你拿到几条几维、基线是多少，以及先查哪里：

```
模型自检：不通过（Xenova/bge-large-zh-v1.5，1024 维）
  向量形状对不上：拿到 3 条 × 768 维，基线是 3 条 × 1024 维
  先查运行时版本是不是 3.8.1、dtype 是不是 q8，再看模型目录里放的是不是这个模型的权重。
```

自检**不下载任何东西**，也不读你的记忆卡；模型没装、运行时没起来，都会直接告诉你下一步。

> 边界：q8 是 int8 量化，不同 CPU 的 ONNX 内核不保证逐位相同，所以判据是"余弦 ≥ 0.9999"而不是完全相等。它能抓出装错模型、运行时版本不对、dtype 不对；抓不出"这套门槛对你的语料偏紧"。后者只能靠你自己的实际使用感受。

---

## 为什么版本必须钉 3.8.1

语义门槛 `semanticMinScore: 0.55` / `semanticMargin: 0.05` 是在 **transformers.js 3.8.1 + onnxruntime 1.21.0** 上量出来的。

换个版本，分词和预处理可能变，向量会挪一点点——不报错，但这两个门槛就不再是量过的那把尺，召回会悄悄变好或变差，从日志里看不出原因。所以 `package.json` 里写的是精确版本 `3.8.1`，不是 `^3.8.1`。

## 出错了看这里

| 症状 | 原因 | 怎么办 |
|---|---|---|
| `/jiuji model large` 说缺 `index.mjs` | 目录里没有这个文件，或者 `semanticRuntime` 指错了地方 | 按第一步补齐；确认填的是目录 |
| 说"已就绪"，但语义一点效果都没有 | `index.mjs` 在，但目录里解析不到 `@huggingface/transformers` | 在那个目录里跑 `npm install` |
| 下载卡住或失败 | 镜像不通 | 改 `semanticRemoteHost`（默认 `https://hf-mirror.com`），换成别的镜像再试 |
| 占空间 | 每个尺寸单独一份，装了就是一份的量 | 不用了删掉 `~/.dsh/jiuji/models/Xenova/<模型名>/` 即可 |

## 想关掉

把 `semanticEnabled` 设回 `false` 就行，模型文件留着也不影响启动、不占运行开销（只有开语义时才会加载模型）。要连文件一起清掉，删 `~/.dsh/jiuji/models/` 和运行时目录。

关掉后插件回到纯字面检索——**不装也完全能用**，只是换个说法就搜不到。
