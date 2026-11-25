# JiuJi — long-term memory for DeepSeek Harness

It remembers what you already said, without being asked.

Jiuji reads the conversations DSH already stores in one workspace, cuts them into small notes (facts, preferences, decisions), and — before each of your questions — puts the few most relevant notes next to that question.

- Local by default: no API key, no upload, no network call (the optional semantic path only downloads a model file)
- At most 3 notes and 600 characters per turn; gives up after 300 ms instead of blocking
- Three memory scopes: this conversation / this workspace / everything
- Every turn is traceable: what was searched, what matched, what was injected, how long it took

## Install

Local directory:

```
Plugins → Add plugin → the absolute path of this repository
```

Or add the name to your profile's `dsh.profile.bundles`. After installation, enable **JiuJi** in the Plugins page; it takes effect from your next message.

## Configure

In the plugin row's `config` (`jiuji-memory` in `cordis.patch.yml`):

| Field | Default | Meaning |
|---|---|---|
| `preset` | `balanced` | `conservative` / `balanced` / `aggressive` |
| `enabled` | `true` | master switch |
| `scope` | `workspace` | `session` / `workspace` / `all` |
| `recallEnabled` | `true` | only the "use memory" half |
| `captureEnabled` | `true` | only the "record memory" half |
| `timeoutMs` | `300` | retrieval deadline |
| `semanticEnabled` | `false` | optional local semantic path (needs a local runtime + model) |

A preset only fills fields you left unset; an explicit value always wins.

| Preset | Max notes | Keyword floor | Semantic floor / margin | Measured |
|---|---|---|---|---|
| `conservative` | 1 | 1.0 | 0.62 / 0.10 | injected 13 times, all correct, zero noise |
| `balanced` | 3 | 0.8 | 0.55 / 0.05 | hit@1 13/16, noise 21% |
| `aggressive` | 3 | 0.6 | 0.52 / 0.04 | same hits as balanced, noise 44% |

## Data

```
~/.dsh/jiuji/cards/cards.json     memory notes
~/.dsh/jiuji/cards/deleted.json   tombstones (so rebuilds cannot resurrect deletions)
~/.dsh/jiuji/recall.jsonl         per-turn recall log
```

Manage with `node bin/jiuji.mjs list | rm <id or text> | clear`. Deletions are remembered because notes are derived from session logs.

## How it works

1. **Index**: reads the zstd-framed session logs under `~/.dsh/sessions` for the same workspace, splits them per turn, and keeps only what you actually typed (`source.kind === 'user'`).
2. **Extract**: rule-based notes — decisions, preferences, and concrete facts; pasted documents are skipped.
3. **Recall**: in the `agent/pre-step` hook, the current question is cleaned (instructions and echoed memory blocks removed), tokenized (Chinese bigrams + Latin words + a synonym table), and scored with idf weights; generic words are discounted, and only specific matches count.
4. **Inject**: 1–3 notes go into the context right after the user message as a clearly labelled block, never touching the system prompt.

## Known limits

- Literal retrieval by default; the optional local semantic path covers paraphrases, but still misses some.
- Rule-based extraction: it keeps signal-bearing sentences, not whole documents.
- Notes only grow; `minScore` and the item cap control noise. No automatic decay yet.
- Injected notes are real user messages: they stay in the transcript and consume context.
- Single machine, no sync.
- Pasted documents over 900 characters are not remembered.

## Development

```
plugins/dsh-jiuji/
├─ index.js            entry: capture, recall, injection
├─ lib/config.js       presets, defaults, normalization
├─ lib/store.js        note store with tombstones
├─ lib/extract.js      rule-based extraction + query cleaning
├─ lib/recall.js       tokenizing, scoring, selection
├─ lib/tokenize.js     Chinese bigrams, generic words, synonyms
├─ lib/backfill.js     history backfill (zstd frame parsing)
├─ lib/semantic.js     optional local embedding path
└─ bin/jiuji.mjs       list / rm / clear
```

Disable then re-enable the plugin in DSH to reload code; no app restart needed.

## License

MIT
