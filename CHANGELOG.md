# Changelog

本项目遵循语义化版本；`0.x` 阶段的破坏性变更会在条目里显式标注。

## 1.2.0 — 2026-12-27

结构重构与测试补齐。注入文本、模板哈希与 `bridge` 字节数全部不变。

- 拆分 `lib/guard.js`（816 行）为 `lib/guard/` 下 6 个按职责划分的模块：`host.js`（宿主服务与段访问，叶子模块）、`normalize.js`（注册项归一化）、`enforce.js`（段序与裁剪）、`messages.js`（消息构造与插值）、`system-updates.js`（重试路径）、`index.js`（状态机与安装入口）。最大模块从 816 行降到 291 行。
- 对外导出面保持原样：`index.js` 以 `export ... from` 形式转发 `OUR_SECTION_ORDER`、`MODE_COMPAT`、`MODE_OVERRIDE`、`OUR_SECTION_NAME`、`resolveModelContext`，`lib/index.js` 与测试的导入路径同步更新，公共 API 无破坏性变更。
- 新增 `tests/guard-split.test.js`：断言各模块可独立导入、`host.js` 保持叶子（无环）、对外导出面不漂移、单体文件已移除。
- 新增 `scripts/smoke.mjs`（`npm run smoke`）：校验 `files` 声明的每个路径都真实存在、钉住的模板 SHA-256 仍与磁盘一致、净化版仍为 97 行、`BRIDGE_TEXT` 仍为 1621 字节、guard 在模拟宿主上真能装并把 Codex 段顶到第一位、每个 lib 模块可单独 import。无需安装 DSH，CI 直接跑。
- 新增 `scripts/e2e-real-dsh.mjs`（`npm run test:e2e`）：从本机 `app.asar` 解出真实 `@deepseek-ai/dsh-system-prompt` 与 `cordis`，在进程内挂载真实 `SystemPrompt` 服务后跑 11 项场景矩阵；缺 `app.asar` 时自动跳过并以 0 退出，因此可在 CI 安全保留。
- `npm run check` 覆盖 `lib/guard/*.js`；CI 增加 `npm run smoke` 步骤。

## 1.1.1 — 2026-12-27

仅文档与打包元数据，注入文本与代码行为不变。

- 新增 `docs/debug_md/e2e.md`：端到端调试地图，记录如何用 `app.asar` 里的真实 DSH `SystemPrompt` 实现验证 L2 装配，含 13 项场景矩阵与三个真实宿主坑（`ctx.plugin` 静默不挂载、`assemble` 是 async、volatile 字段要传 getter）。已按此在 DSH 0.3.0-rc.4 上实测通过。
- `docs/` 纳入 `package.json` 的 `files`，README 深入阅读表补上该文档链接。

## 1.1.0 — 2026-12-27

可维护性与隐藏缺陷修复。注入文本、模板哈希与 `bridge` 字节数全部不变。

### 修复

- **glob 匹配改为线性扫描**：`*` 不再编译成 `.*`，连续多个 `*` 的模型规则不会触发正则回溯（12 个 `*` 的旧实现单次匹配约 3 秒）。语义不变：大小写不敏感、整串锚定、`*` 任意串、`?` 单字符、其余字符按字面量。
- **`autoGpt` 改为前缀判定**：只认 `gpt`、`gpt-6.3-astra`、`gpt-oss-20b` 这类名字；`chatgpt-4o`、`notgpt-9`、`gptx` 不再被误判为 GPT 模型。
- **`demotedComplete` 合并键修正**：同一 assembly token 上多个 guard hook 的降级段现在能正确合并（旧代码读 `context`、写 `token`，合并是死代码）。
- **提示词完整性错误可定位**：哈希不匹配时附带具体原因（BOM / CRLF 检出 / 首尾空白），不再只给一个 digest 差异。
- **`loadCodexPrompt` 接受 `file:` URL 字符串**，与 JSDoc 一致。
- **净化下限改为相对值**：原来固定的 8000 字符下限与模板规模绑死；改为“至少保留原文 50%”，并新增死工具名残留检查，防止上游改名后静默漏净化。

### 可维护性

- 新增 `lib/order.js`，`guard.js` 与 `bridge.js` 共用段排序常量，不再各写一份 `Number.MIN_SAFE_INTEGER + 1`。
- 配置 schema 的默认值改为从 `DEFAULT_COMPAT_DROP` 派生，`dropIsDefault` 判定同理，避免两处漂移。
- 段名校验抽成 `SECTION_NAME_PATTERN`，schema 与 `normalizeConfig` 用同一条规则：空白、首尾空格、控制字符在配置校验阶段就被拒绝，不必等到 `apply()` 才报错。
- 默认模板改为按 `DEFAULT_TEMPLATE_FILE` 解析，不再硬编码 `gpt-6.3-astra`。
- 删除 `guard.js` 末尾冗余的 `isEnabledForModel` / `BRIDGE_TEXT` re-export（`index.js` 已从各自模块导出）。
- 补 4 项回归测试：病态 glob、`autoGpt` 边界、CRLF/BOM/空白诊断、`file:` URL。

### 打包与元数据

- `package.json` 增加 `repository` / `bugs` / `homepage`；`CONTEXT.md` 纳入发布文件，修掉 README 里的死链。
- `engines.node` 收紧到 `>=24`（与 DSH 宿主一致），`engines.dsh` 收紧到 `<0.4.0-0`：0.4 预发布未实测。
- 新增 `.github/workflows/ci.yml`：Node 24 上跑 `npm test` 与 `npm run check`。

## 1.0.0 — 2026-12-23

首个发布版本：逐字节注入 Codex 官方提示词、按模型分模板、compat/override 双模式、静态净化与环境桥接段。
