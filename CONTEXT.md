# 术语表

- **Codex 原文**：`prompts/codex-system-prompt.md` 的 18,161 字节快照（SHA-256 固定校验）。只含自然语言指令，不含任何工具 schema 或工具声明。是「Codex 原文逐字节注入」承诺的对象。
- **DSH 工具描述**：由 DSH 每次请求单独下发的 `tools` 字段，以及 `tools:sdk`、`tools:hybrid` 等系统提示段提供，不由本插件生成。PTC 模式下顶层入口为 `run_code`，程序内通过 `tools.*` SDK 调用。
- **宿主专有引用**：Codex 原文中指向原生 Codex 宿主、DSH 不存在的构造，包括 `commentary` / `final` / `analysis` 通道、`functions.send_message_to_user_async`、`functions.request_user_input_async`、`skills.list` / `skills.read` / `## Skills` / `SKILL.md` 定位方式、`ALL_TOOLS`、`list_mcp_resources`、`list_mcp_resource_templates`、插件/App 标签与 `ImageGen`。
- **引用净化（`compat.stripCodexRefs`）**：已定方案 A，裁剪粒度为 1（语义块级）。**默认开启**（2026-12-26 按用户要求改为默认，仅 `compat`）；在 `compat` 模式下只剔除 Codex 原文中的宿主专有块：整节删 `# Using skills`、`# Plugins and Apps`；整段删双通道段与 `functions.*` 段；句级删通道机制句与 `ImageGen` 句；其余文本保持原文（含 PowerShell 句），不留半截句；仅对 5 个 gpt-6+ 新模板中的 `functions.exec` 做中性替换以保留并行纪律。默认模板净化结果 11,982 字节 / 97 行，sha256 `cc39d0679b4a1b9e6c06cc8c0017b798d9c9099369537ab15b67a326c14cb958`（默认 gpt-6.3-astra 模板；其余 gpt-6+ 模板由同一套通用语义锚点净化，各自静态哈希校验）。设 `stripCodexRefs: false` 时 Codex 原文 18,161 字节逐字节注入。`override` 始终使用完整原文。
- **bridge 段**：`lib/bridge.js` 提供的单一静态英文环境映射段，位于 Codex 段之后（仅 `compat` 生效，`bridge: false` 可关）。已定：统一为“零工具名”通用文案，不出现 Codex 死工具名，也不点名任何可选工具（`exec_command`、`apply_patch`、`fl_bash`、`ImageGen` 等均移除），只保留 DSH 真实概念：声明的工具清单、PTC 顶层 `run_code` 与 `tools:sdk` 的 `tools.*` 绑定、`<available_skills>`、普通助手文本更新、已声明的提问能力、压缩摘要约定。开关 `stripCodexRefs` 开/关共用同一份文本；与引用净化相互独立。
- **前缀缓存稳定**：同一模型、同一开关状态下，每次请求的 `system` 前缀逐字节一致且不在轮次间变化；引用净化结果为静态文本。
- **autoGpt（默认 `true`）**：模型名包含 `gpt`（大小写不敏感，如 `gpt-6.3-astra`、`GPT-4o`）时自动启用注入；`default` 默认改为 `false`。启用判定优先级：显式 `models` 规则（provider/model 优先于 bare）→ `autoGpt` → `default`。安装后无需任何配置即可对 GPT 模型生效，非 GPT 模型默认不注入；去重名单与 `bridge` 本身已默认开启。
- **运行时记忆注入**：实际使用中由其他记忆插件在运行时追加的记忆条目/索引段，不属于提示词正文；不纳入本次改写与排查范围，也不能用它推断提示词源文件的行数或内容。
- **模型分模板**：按当前请求的模型选择对应版本的官方 Codex 指令模板；`gpt-6` 以上版本用各自官方模板，其他模型回退到 `gpt-6.3-astra` 模板。与 `autoGpt`（决定“是否注入”）相互独立。

关系：引用净化作用于所选 Codex 模板并生成开启态下的 Codex 段文本；bridge 段独立跟随其后；DSH 工具描述与 PTC SDK 段始终由 DSH 提供，默认保留。autoGpt 只决定“哪些模型注入”，模型分模板只决定“注入哪一份官方模板”。运行时记忆注入与本插件的段装配相互独立。
