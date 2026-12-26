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

## Update procedure

1. Download `codex-rs/models-manager/models.json` from the upstream commit you want to track.
2. Extract `models[0].model_messages.instructions_template` (UTF-8, no trailing newline).
3. Write the exact bytes to `prompts/codex-system-prompt.md`.
4. Update `CODEX_PROMPT_SHA256` in `lib/prompt.js`, this file, and run `npm test`.
