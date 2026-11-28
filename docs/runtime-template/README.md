# 运行时模板

把这个目录复制到任意位置（例如 `<你的目录>/jiuji-runtime/`），在里面跑：

```bash
npm install
```

然后把插件配置里的 `semanticRuntime` 指向那个目录，`semanticEnabled` 设为 `true`。

完整步骤、版本要求、排错表见上一层的 [MODEL.md](../MODEL.md)。

- `index.mjs` 里只有一行代码（`export * from '@huggingface/transformers'`），**不要改**
- `package.json` 里钉死了 `3.8.1`，**不要改成 `^3.8.1`**（换版本会让语义门槛失准）
