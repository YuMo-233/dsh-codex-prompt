# dsh-codex-prompt

![Node](https://img.shields.io/badge/node-%3E%3D22-blue?logo=node.js&logoColor=white)
![DSH](https://img.shields.io/badge/dsh-%3E%3D0.3.0--0-blue)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**提示词换一次客户端，行为就废一次。**

在 DSH 里，各种预设插件各自往 system 提示词里塞角色、纪律和工具规则。你想用 Codex 的系统提示词，就得跟别的插件抢第一段、防重复，还要担心上下文压缩后前缀缓存失效。
dsh-codex-prompt 给这件事另一种做法：把 `openai/codex` 最新系统提示词冻结，剔除宿主专有引用后以最高优先级注入为第一段，可按模型开关。
**默认净化版逐字节稳定、永不重复、压缩后前缀仍一致；关掉净化可还原 18,161 字节完整原文。装完即用：以 `gpt` 开头的模型自动启用，去重、净化与环境映射默认开，非 GPT 模型默认不注入。**

![工作原理示例图](assets/how-it-works.svg)

```text
# 主 agent 请求里的 system 字段（实测开头）
You are Codex, an agent based on GPT-6. You and the user share a workspace, ...
```

> 提示词取自 `openai/codex` `rust-v0.180.0` 的官方 `instructions_template`；默认 `compat.stripCodexRefs: true` 注入静态净化版（`gpt-6.3-astra` 为 11,982 字节），关闭净化可还原完整原文（18,161 字节）。`bridge` 段只说明 DSH 的真实环境，不篡改文本。

**按模型分模板**：内置 6 份官方 `gpt-6` 以上模板，精确匹配 8 个官方 slug（`gpt-6.3-astra`、`gpt-6.2-sol` / `gpt-6.2-astra`、`gpt-6.1-sol`、`gpt-6-astra` / `gpt-6.1-terra`、`gpt-6-sol`、`gpt-6-luna`），provider/model 优先；其余模型回退到 `gpt-6.3-astra`。同一模型每次请求文本逐字节恒定，切模型才换模板。

## 安装

需要 DSH `>=0.3.0`（`engines.dsh` 的下限）。已经装过 `@deepseek-ai/dsh` CLI 的话，把 `npx -y @deepseek-ai/dsh@latest` 换成 `dsh` 即可。

```sh
# 从本地目录装（已 clone / 已解压）；把路径换成你本机的真实目录
npx -y @deepseek-ai/dsh@latest plugin --profile web add /path/to/dsh-codex-prompt
```

桌面版用户在插件管理界面里安装。`--profile` 要写你实际在用的 profile 名：CLI 随附的模板是 `acp` / `web` / `headless` 等，没有随附 `desktop`——只有你的桌面端确实建过名为 `desktop` 的 profile 时才写它。

<details>
<summary>只有源码包，想打成 tarball 再装？</summary>

```sh
cd dsh-codex-prompt
npm pack
npx -y @deepseek-ai/dsh@latest plugin --profile web add ./dsh-codex-prompt-1.1.0.tgz
```

包内带运行所需文件（`lib/`、`prompts/`、`cordis.patch.yml`），以及来源溯源 `prompts/PROVENANCE.md`、README 用的 `assets/` 配图和文档；不含 `tests/`（测试在仓库里跑）。

</details>

<details>
<summary>要改这个插件的源码？</summary>

```sh
cd dsh-codex-prompt
npx @deepseek-ai/dsh plugin --profile web add .
```

无构建步骤，改代码重启 DSH 即生效。装插件不需要手改 profile 的 `package.json`：安装会把包名登记进 `dsh.profile.bundles`，`id: codex-system-prompt` 行由包自带的 `dsh.bundle.patch` 在配置合成时插入（`--dump-config` 可见）。只有**覆写配置**时才改 profile 的 `cordis.patch.yml`，见下文。

</details>

装完重启 DSH。`dsh --profile web --dump-config` 里应出现 `id: codex-system-prompt` 行；`--dump-config-schema` 能看到本插件的原生配置 schema。

## 60 秒跑通

包本身零配置就能工作：安装后，模型名以 `gpt` 开头（`gpt`、`gpt-6.3-astra`、`gpt-oss-20b` 等，大小写不敏感）的模型自动注入（`autoGpt: true`），`chatgpt-4o`、`notgpt-9` 这类只是包含 gpt 子串的名字不算；DeepSeek 等其他模型默认不注入；`compat` 去重、`stripCodexRefs` 引用净化与 `bridge` 默认开，无需写任何配置。

想手动开关某些模型，或者给纯 PTC 场景去噪，在 profile 的 `cordis.patch.yml` 里覆写 `config`（patch 替换整个 `config`；缺省键取默认值，`models` 与 `compat.drop` 列表不会深合并）：

```yaml
- id: codex-system-prompt
  config:
    mode: compat
    autoGpt: true             # 默认开：模型名以 gpt 开头自动启用
    default: false
    models:
      "deepseek-*": true      # 手动为非 GPT 模型开启
      "gpt-6.3-astra": false  # 单独关闭某个 GPT（规则优先于 autoGpt）
    compat:
      stripCodexRefs: true    # 默认开：剔除 Codex 原文里的宿主专有块；设 false 可还原 18,161 字节完整原文
```

保存后走 Cordis HMR 或重启 DSH。新会话里主 agent 请求的 `system` 字段必须以 `prompts/codex-system-prompt.md` 的净化版（默认）或完整原文（`stripCodexRefs: false`）逐字节开头。

## 它能干什么

| 能力 | 一句话 | 怎么做的 |
|---|---|---|
| 原文保真 | Codex 快照静态冻结后进 `system` 第一段 | 完整快照 18,141 字符 / 18,161 字节，加载期校验 SHA-256；默认净化版 11,982 字节，`stripCodexRefs: false` 可还原完整原文；`interpolate: false` 保留 `{{plugin_id}}` 字面量；段定义冻结 |
| 按模型分模板 | 只覆盖官方 `gpt-6+`，其余统一回退 | 内置 6 份官方模板、精确匹配 8 个 slug，provider/model 优先；同一模型前缀逐字节恒定，切模型才换模板 |
| 最高优先级 | 压过竞争插件而不报错 | 归一化对方 `complete` 段（含冻结定义）、同名 shadow、前缀抢占段与后置瀑布监听，不触发 `multiple complete prompt sections` |
| 双模式 | 默认兼容，也可切覆盖 | `compat`：Codex 第一，只裁别人的重复角色/纪律段；`override`：用原生 `complete: true` 只发 Codex 单段 |
| 模型级开关 | 按模型启用 / 禁用 | 默认自动启用名字以 `gpt` 开头的模型（`autoGpt: true`）；`models` 有序 glob 规则优先于它，非 GPT 模型默认不注入 |
| 前缀稳定 | 压缩后前缀不丢 | 稳态 `systemUpdates()` 为 0；compaction 重建后 `system` 与压缩前逐字节一致 |
| PTC 去噪 | 默认消除宿主死引用噪声 | `stripCodexRefs: true`（默认）剔除 Codex 原文中的宿主专有块；`bridge` 段完全不点名工具 |

## 默认裁剪名单（只裁别人的段）

| 段名 | 来源 | 裁剪理由 |
|---|---|---|
| `harness:identity` | DSH 内置 | 与 Codex 角色定义重复 |
| `deployment:persona-prefix` | `dsh-persona` | 与 Codex 角色定义重复 |
| `deployment:persona-suffix` | `dsh-persona` / `dsh-flash-presets` 的 13 条 `FLASH OPERATING RULES` | 与 Codex 行为 / 工具纪律重叠或冲突 |

空文本撤回段与 `retire: true` 退役通知即使命中名单也会放行，避免破坏旧会话状态。

**Codex 段 `codex:system-prompt` 永不被裁剪**，即使写进 `compat.drop` 也无效。`AGENTS.md`（`agent-instructions`）、工具 SDK、计划模式等用户/功能段默认保留。

## 和 fl_bash / 优化版 PTC 共存

`LarryE135/dsh-flash-presets` 提供 `fl_bash`、`lean-v3.5` 优化版 PTC 预设（`persona.suffix` 13 条规则）以及多个 system section（`tools:sdk`、`tools:hybrid`、`plan-mode:protocol`、`delivery-gate`）。

| 场景 | 配置 | 结果 |
|---|---|---|
| 默认兼容 | 不配（`mode: compat`） | Codex 净化版第一段；13 条 `FLASH OPERATING RULES` 被裁；`tools:sdk` / `tools:hybrid` / `plan-mode:protocol` 保留；`run_code` / `fl_bash` 照常工作 |
| 想保留 13 条规则 | `compat.keep: ["deployment:persona-suffix"]` | 保留 `FLASH OPERATING RULES`，其余兼容裁剪照旧 |
| 纯 PTC 去噪 | `compat.stripCodexRefs: true`（默认） | Codex 段缩到 11,982 字节，宿主专有引用清除；`tools:sdk` 与声明的工具不动 |
| 想保留完整原文 | `compat.stripCodexRefs: false` | Codex 段恢复 18,161 字节完整快照，其余兼容裁剪照旧 |
| 只要 Codex 单段 | `mode: override` | 覆盖所有预设；PTC 行为规则与 SDK 说明全部失效；`fl_bash` 工具本身仍可用 |
| 不要环境桥接 | `bridge: false` | Codex 段后不再追加环境映射，其余不变 |

## 配置

```yaml
- id: codex-system-prompt
  config:
    mode: compat              # compat（默认，精简兼容）| override（仅 Codex 单段覆盖）
    enabled: true             # 总开关；false 时完全旁路
    default: false            # models 与 autoGpt 都未命中时的默认值；设 true 则所有模型都注入
    autoGpt: true             # 自动启用模型名以 gpt 开头的模型（大小写不敏感）；默认开
    unknownModel: false       # 无法解析模型时的值
    bridge: true              # 仅 compat：Codex 后追加静态 DSH 环境映射（不点名工具）
    models:                   # 有序规则；先匹配 provider/model，再匹配 model
      "deepseek-*": true
      "gpt-6.3-astra": false
      "openrouter/deepseek-v4*": true
    compat:
      drop:                   # 完整裁剪名单；写 [] 表示不裁剪任何段
        - harness:identity
        - deployment:persona-prefix
        - deployment:persona-suffix
      keep: []                # 强制保留的段名（可豁免 drop 或被降级的 complete 段）
      dropToolDiscipline: false  # 可选：额外裁 tool:read/write/edit/glob/grep/workflow
      stripCodexRefs: true    # 默认：剔除 Codex 宿主专有块，其余原文保留；false 还原完整快照
```

规则要点：

- 匹配顺序：先看 `models` 规则（provider/model 全表优先于纯 `model` 全表；同轮按书写顺序先命中生效），再看 `autoGpt`（模型名以 `gpt` 开头后接 `-` / `.` / `_` / 数字或结束，大小写不敏感），最后回退 `default`（默认 `false`）。
- glob 大小写不敏感：`*` 任意串、`?` 单字符，其他正则元字符按字面量匹配。
- 显式 `models` 规则优先于 `autoGpt`：`"gpt-6.3-astra": false` 可单独关闭某个 GPT；`autoGpt: false` 关闭自动识别；`default: true` 可让所有模型都注入。
- `autoGpt` 只认 `gpt` 家族前缀（`gpt`、`gpt-6.3-astra`、`gpt-oss-20b`），不认 `chatgpt-4o` / `notgpt-9` / `gptx` 这类仅包含子串的名字。
- 模型来源为 `context.modelSelection`（agent 每步注入的最新选择），缺失时回退 `context.agent?.model?.current?.()`；完全解析不到时用 `unknownModel`（默认 `false`）。
- 非法配置在加载期抛错，不会半启用；配置变更走 Cordis HMR。

## 工作原理

1. **L1**：注册冻结的唯一 section `codex:system-prompt`（`order: Number.MIN_SAFE_INTEGER`、`interpolate: false`）。
2. **L2**：包装 `ctx.systemPrompt.assemble`，通过临时替换 `registration.definition` 引用（不 splice 数组、不写他人对象）归一化竞争 `complete` 与同名 shadow；在 waterfall 入口与 `finally` 双点幂等恢复，不跨 `await` 泄漏。
3. **L3**：每次装配注册最外层瀑布监听，确保 Codex 段逐字节排第一、无重复，并按 `compat` 名单裁剪别人的重复段；`override` 下强制单段。

## 项目结构

```
dsh-codex-prompt/
├── lib/
│   ├── index.js            # 插件入口：注册 section、校验配置、挂 guard
│   ├── config.js           # 配置归一化与严格校验（含 glob 匹配、autoGpt 判定）
│   ├── order.js            # 共享的段排序常量（Codex / bridge / 退役段）
│   ├── prompt.js           # 加载 6 份 Codex 模板、精确 slug 映射与 SHA-256 校验
│   ├── strip.js            # 通用语义锚点净化，生成静态净化版文本
│   ├── bridge.js           # 静态 DSH 环境映射（零工具名）
│   └── guard/              # L1/L2/L3 优先级、去重、裁剪与恢复（按职责拆成 6 个模块）
│       ├── host.js         # 宿主服务与段访问（叶子模块，不被兄弟模块依赖）
│       ├── normalize.js    # 注册项归一化、drop 集合构建
│       ├── enforce.js      # waterfall 之后的段序、唯一性与裁剪
│       ├── messages.js     # 系统消息构造与模板插值
│       ├── system-updates.js # systemUpdates 包装与重试路径
│       └── index.js        # 状态机与安装入口，对外导出面保持不变
├── prompts/
│   ├── codex-system-prompt.md  # gpt-6.3-astra 完整原文快照（18,161 字节）
│   ├── templates/              # 其余 5 份 gpt-6+ 官方模板
│   └── PROVENANCE.md           # 来源、哈希、更新步骤
├── tests/
│   ├── plugin.test.js      # 46 项离线单测
│   ├── guard-split.test.js # 拆分回归：模块独立可导入、对外导出面不漂移
│   └── fake-dsh.js         # 测试用最小 DSH 宿主
├── scripts/
│   ├── smoke.mjs           # 冒烟：打包完整性、快照哈希、guard 真装得上（无需 DSH）
│   └── e2e-real-dsh.mjs    # 端到端：从 app.asar 取真实 DSH SystemPrompt 跑场景矩阵
├── assets/
│   └── how-it-works.svg    # 工作原理示例图
├── cordis.patch.yml        # dsh.bundle.patch：把插件行插入 profile
├── CHANGELOG.md            # 版本变更记录
├── CONTEXT.md              # 术语表与净化/桥接决策
├── README.md
└── LICENSE
```

## 深入阅读

| 文档 | 内容 |
|---|---|
| [prompts/PROVENANCE.md](prompts/PROVENANCE.md) | Codex 快照来源、SHA-256、更新步骤 |
| [CONTEXT.md](CONTEXT.md) | 术语表与 `stripCodexRefs` / `bridge` 决策 |
| [docs/debug_md/e2e.md](docs/debug_md/e2e.md) | 端到端调试地图：如何用真实 DSH 实现验证 L2 装配 |

## DSH 版本兼容与边界

`package.json` 声明 `engines.dsh: >=0.3.0-0 <0.4.0-0`，并在 **0.3.0-rc.4** 上实测通过（Linux + Node 24，含 `dsh-flash-presets` 的 `fl_bash` 预设）。0.4 预发布尚未实测，因此没有放开上限。

- **工具 schema 不由本插件提供**：DSH 每次请求单独下发 `tools` 字段，工具 schema 始终是 DSH 的。默认开启 `stripCodexRefs` 时，通道、`functions.*`、skills/plugins 章节、`ImageGen` 等宿主专有块直接从快照中去除；设 `stripCodexRefs: false` 保留完整原文，此时这些文字仍在，由 `bridge` 提示忽略未声明引用。
- **`stripCodexRefs` 是静态净化（默认开启）**：整节删 `# Using skills`、`# Plugins and Apps`，整段删双通道段与 `functions.*` 段，句级删通道机制句与 `ImageGen` 句，`functions.exec` 中性替换为声明的 shell 工具以保留并行纪律，不放宽任何工具行为；净化结果为 11,982 字节 / 97 行，关闭后恢复完整 18,161 字节快照。
- **`bridge` 是静态英文映射**（1,621 字节，`interpolate: false`）：不出现死工具名或可选工具名，只认 DSH 真实概念（声明工具、纯 PTC 顶层 `run_code` 与 hybrid 声明入口、`tools:sdk` 的 `tools.*`、`<available_skills>`、普通文本更新、已声明的提问能力、压缩摘要）。
- **L2 依赖内部字段**：`systemPrompt.layers` / `chainLayers`（DSH 0.3–0.4）；未来变更时输出一次告警并降级。
- **未测路由**：只实测了 `dsh-llm-deepseek` 的 `/anthropic` 序列化；pi-ai 的 `anthropic-messages` 未验证。
- **`override` 只接管 system sections**：其他插件写入 `contexts` 的 user 上下文块仍会照常发送。
- **辅助 LLM 调用不受影响**：会话标题等独立调用有自己的 system prompt，不属于主 agent 装配。
- **模型开关关闭时**：本插件不注入 Codex、不归一化竞争段；若多个其他插件同时注册 `complete` 段，DSH 原生仍会报错。
- **并发装配**：若其他插件在 `assemble` 外层插入 `await` 并同时并发发起多次装配，归一化窗口可能与并发装配交错；建议避免这种包装组合。
- **`fl_bash` 平台限制**：`fl_bash` 工具本体仅 Windows x64 可用；Linux / macOS 上自动跳过加载，但 compat 去重与 bridge 仍生效。

## 排障

| 现象 | 原因与处理 |
|---|---|
| `dsh --dump-config` 没有 `codex-system-prompt` | 插件未装入该 profile；运行 `dsh plugin --profile <p> add <path>` |
| `unknown prompt variable "{{plugin_id}}"` | 其他插件改写了本插件的 `interpolate`；检查是否有插件替换了同名 section |
| 依旧出现 `multiple complete prompt sections` | 本插件被 `enabled: false` 或模型开关禁用，或对方冻结了 `registration` 对象；禁用冲突插件，或打开对应模型开关 |
| `run_code` 的 PTC 说明缺失 | 在 `compat.drop` 中误删了 `tools:sdk` / `tools:hybrid`；把它们加入 `compat.keep` |
| 提示词仍然偏长 | 在 `compat.drop` 追加其他重复段名、设 `dropToolDiscipline: true`、`bridge: false`，或切 `mode: override` |
| 启动报 `integrity check failed` 且提示 CRLF | 提示词快照被换行符污染（Windows 检出）；错误信息会直接点明 BOM / CR 字节数 / 首尾空白，按它提示修复后重跑 |
| 想要完整 Codex 原文 | 设 `compat.stripCodexRefs: false`（默认 `true` 注入 11,982 字节净化版） |
| 配置改完看不出效果 | Cordis 配置校验失败只打 stderr（`did not activate`）并以 exit 0 继续；先看 stderr 是否有 `ValidationError`，再用 `--dump-config-schema` 确认本插件 entry 为 `status: "schema"` |

## 开发

```sh
npm test          # 56 项离线单元测试
npm run check     # 语法检查（lib/ 下全部模块）
npm run smoke     # 冒烟检查（无需安装 DSH）
npm run test:e2e  # 端到端（需要本机 app.asar，缺失时自动跳过）
```

真实 DSH 上可再跑：

```sh
dsh --profile web --dump-config-schema   # 本插件 entry 应为 status: "schema"，0 diagnostics
```

真实运行检查：主 agent 请求的 `system` 字段必须以 `prompts/codex-system-prompt.md` 的净化版（默认）或完整原文（`stripCodexRefs: false`）逐字节开头；已有历史 system 段时 DSH 会在 Codex 之前追加自己的 supersession 通知块，Codex 文本块本身不变。

## 卸载

```sh
dsh plugin --profile web remove dsh-codex-prompt
```

卸载时 Cordis effect 自动移除 section、监听器与 `assemble` 包装，无残留。

## License

[MIT](./LICENSE)
