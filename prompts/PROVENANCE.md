# Provenance — Codex system prompt snapshot

This directory contains the exact, unmodified system prompt this plugin injects.

| Field | Value |
|---|---|
| Upstream repository | `https://github.com/openai/codex` |
| Upstream release at capture time | `rust-v0.180.0` (published 2026-12-23) |
| Upstream file | `codex-rs/models-manager/models.json` |
| Upstream commit adding this model | `219674a394f68f29af6b2a10225c5bd176c9b74c` (2026-12-11, "Add GPT-6.3 Astra to the Codex model catalogs (#67276)") |
| Selected model | `gpt-6.3-astra` (priority 1 — the current default/first-listed Codex model) |
| Selected field | `models[0].model_messages.instructions_template` |
| Characters / UTF-8 bytes | 18141 / 18161 |
| SHA-256 | `6e6fec53f844610a8e2283eb363f6796ac96ae04a6ac9cdbaab04edc1b968655` |

## Why this source

Codex CLI resolves its `instructions` field from, in order:

1. `model_instructions_file` if the user configured one;
2. the selected model's `base_instructions` — the `model_messages.instructions_template` in
   `models.json` bundled with the current Codex release.

`gpt-6.3-astra` is the priority-1 model in the catalog shipped with `rust-v0.180.0`, so its
template is the latest stock Codex system prompt. The older static fallback
`codex-rs/protocol/src/prompts/base_instructions/default.md` is not used by default (it is the
fallback for models without a catalog entry).

The template references `{{plugin_id}}` and `{{connector_id}}` literally. They are intentional
upstream text; this plugin sets `interpolate: false` so DeepSeek Harness never treats them as
prompt variables.

## Bundled gpt-6+ templates

All six bundled files come from the same upstream `models.json`; the official templates of shared-slug pairs are byte-identical. Trailing newlines from `models.json` are trimmed so every file has no leading/trailing whitespace (DSH trims section text); the body is byte-identical to upstream. Full SHA-256 values are pinned in `lib/prompt.js` (`CODEX_TEMPLATE_SHA256`) and verified at module load.

| File | Official slug(s) | Full bytes | SHA-256 (trimmed) |
|---|---|---|---|
| `codex-system-prompt.md` | `gpt-6.3-astra` | 18,161 | `6e6fec53f844610a8e2283eb363f6796ac96ae04a6ac9cdbaab04edc1b968655` |
| `templates/gpt-6.2-sol.md` | `gpt-6.2-sol`, `gpt-6.2-astra` | 25,958 | `6c8bdad0f92784f908323ae3bcf7cb12c2fcd15fd7fbb36bc67d608da826165e` |
| `templates/gpt-6.1-sol.md` | `gpt-6.1-sol` | 21,532 | `3c43dfaabb60f17def6b94fb672f4600b08b4f35ca4e27912595947329fe9da2` |
| `templates/gpt-6-astra.md` | `gpt-6-astra`, `gpt-6.1-terra` | 21,182 | `90d6721b2848a8462e1ca2bb5aac10fad29ab7707a669d982b504e98a332e9b1` |
| `templates/gpt-6-sol.md` | `gpt-6-sol` | 18,753 | `8fa2135c6f2f3369f6f8e507c63371b097503bd6d02c248d45cb87b0c5185ca9` |
| `templates/gpt-6-luna.md` | `gpt-6-luna` | 17,798 | `4a9dd6b80dd8acba9d82183141c9c1b0f7ac273558de414c6e2734e7b9fc2b29` |

`gpt-5.x` and other models outside the gpt-6+ slug list fall back to `gpt-6.3-astra` (`codex-system-prompt.md`); newer official gpt-6+ slugs can be added to `MODEL_TEMPLATES` in `lib/prompt.js` after bundling their template.

## Update procedure

1. Download `codex-rs/models-manager/models.json` from the upstream commit you want to track.
2. Extract each gpt-6+ entry's `model_messages.instructions_template` (UTF-8, `trim()` only to remove trailing newlines).
3. Write the exact bytes to the corresponding file in `prompts/` / `prompts/templates/`.
4. Update `CODEX_TEMPLATE_SHA256` and `MODEL_TEMPLATES` in `lib/prompt.js` and this file, then run `npm test` (which checks integrity and generic semantic-anchor stripping for every template).
