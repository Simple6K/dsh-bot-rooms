# 调研 006 · 房间消息渲染：复用 dsh 的 Markdown 渲染器

> 位置：`docs/research/`（2026-12-27 自 `docs/arch/` 挪来，#25 用户决定）。编号 005–007 是它们曾占用的设计编号，挪走后设计编号也**不复用**（下一个设计从 008 起，已有 008–014）。

> 状态：**第一批已实现**（2026-12-17，ab9f8d0：bot 正文经 dsh `MarkdownText` + `MarkdownDelegateProvider` 渲染，房间文案在 `client/stream/markdownLabels.ts`；**人消息也改走 dsh 原语**）。调研时运行时版本 0.3.0-rc.2。实现与本调研的出入逐条记在 §8「实现记录」（#21，2026-12-26）；决定记 `DECISIONS.md` AB。
> 本文的 `dsh/...` 均指安装目录 `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/...`；`bot-rooms/...` 指本仓库。行号以 2026-12-16 为准。

## 0. 一句话与摘要

| | 结论 |
|---|---|
| 🎯 缺陷根因 | 房间消息正文在 `bot-rooms/client/stream/Stream.tsx:141` 走插件自带的 `renderRich()`（`:24-38`）：只认三个反引号的代码块和单反引号行内代码，其余一律纯文本 + `<br>`；不是 dsh 会话用的 Markdown 渲染器 |
| 🔎 真正的渲染器 | dsh 会话的助手正文由 `@deepseek-ai/dsh-client-ui-chat` 的 `AssistantMarkdown` 调 **`MarkdownText`**（来自 `@deepseek-ai/dsh-client-ui-primitives/client`）；`dsh-client-ui-renderer` 只是 Slot/React 装配根，**不提供 Markdown** |
| 🔌 能否复用 | **能，且不用改 dsh**：`dsh-client-ui-primitives` 是 dsh 客户端共享模块基线的 `immediately` 行（`dsh-client-modules/README.md:63`），导出 `MarkdownText`（`dsh-client-ui-primitives/src/client/index.ts:131-132`）；bot-rooms 的构建配置已把它列进 baseline external（`bot-rooms/tsdown.config.ts:28-35`） |
| 🧩 结论档位 | **需要少量适配**（不是"直接替换一行"）：要补 `labels` 文案、接入外部链接 delegate、按 dsh 的语义只让 bot 回复走 Markdown、处理主题令牌和样式（详见 §3、§4） |
| ✅ 推荐 | **方案 A**：bot 回复改用 `MarkdownText`（+ `MarkdownDelegateProvider`）；人消息/系统消息/引用/补课保持现状。不改 ui-chat、不抄会话组件、不引入新 Markdown 库 |
| 📦 预计改动 | 1 个新小组件 + 4 个文件改动（`Stream.tsx`、`locale.ts`、`styles.css`、`package.json`；`tsdown.config.ts` 无需改），约 150–250 行（含测试与文案） |

**先纠正一个容易走偏的点**：`bot-rooms/package.json:37-43` 的 `dsh.client.inject` 里已有 `@deepseek-ai/dsh-client-ui-renderer`，但这不等于"dsh 的 Markdown 渲染器就在手边可用"。`ui-renderer` 是 Slot 绑定、`ctx.uiRenderer` 和应用根装配，不是消息正文渲染器；真正的正文渲染器在 `ui-primitives`，当前 bot-rooms **没有安装它**（`node_modules/@deepseek-ai/` 下无 `dsh-client-ui-primitives`，`package.json` 的 devDependencies 也没有它）。

## 1. 问题 1：dsh 会话窗口的消息是怎么渲染的

### 1.1 调用链（读安装版源码）

| 层 | 证据 | 作用 |
|---|---|---|
| 会话视图 | `dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/src/client/chat/ChatView.tsx:290-301` | `<MarkdownDelegateProvider ... openFile={requestOpenFile} openExternalLink={openExternalLink} ...>` 包住整个消息流；流式区域由 `renderSlot('conversation.chat.flow', ...)` 渲染 |
| 助手正文组件 | `.../dsh-client-ui-chat/src/client/chat/AssistantMarkdown.tsx:5`、`:62-64`、`:85-96` | 导入 `MarkdownText` 与 `MarkdownLabels` 类型；用 `useMemo(() => markdownLabels(t), [t])` 造稳定 labels；文本块渲染 `<MarkdownText text={block.text} streaming={streaming} labels={labels} ... />` |
| labels 来源 | `.../dsh-client-ui-chat/src/client/markdown-labels.ts:11-15` | 需要的完整 `MarkdownLabels`：`code.copyLabel`、`code.copiedLabel`、`code.toolbarLabels.{codeLabel,wrapLabel,unwrapLabel}`、`footnotes` |
| Markdown 组件 | `dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/markdown/MarkdownText.tsx:189-218` | `memo` 组件；props：`text`、`streaming`、`labels`、`fileMentions`、`pathImages`、`variant`（`'body' \| 'compact'`）、`omitHtml`、`textInteractionSource`；根节点是 `div` |
| 渲染实现 | `.../markdown/MarkdownText.tsx:31-61`（settled）、`:69-155`（streaming 缓存）；`.../markdown/parse.ts:29-45`；`.../markdown/render.tsx:1-17,40-53` | `mdast` 直出 React，不经过 `react-markdown`/`rehype`；GFM 语法 `gfm` + 中英混排加粗 `cjkFriendlyStrong` + Windows 路径；结算时叠加 TeX 数学；原始 HTML 不进入 DOM；链接按协议过滤 |
| 用户消息 | `.../dsh-client-ui-chat/src/client/chat/UserContent.tsx:4,47-52`；`dsh-client-ui-primitives/README.md:83-84` | **用户消息不走 MarkdownText**：用 `UserMessageBubble`（plain-text wrapping）+ `UserTextRun`（uninterpreted inline text）。所以 dsh 会话是"助手 Markdown、用户纯文本" |

### 1.2 依赖包与"如何拿上下文"

- 真正要用的包：**`@deepseek-ai/dsh-client-ui-primitives`**（README 自述 "Pure React atoms ... controls, icons, markdown, and JSON inspectors (zero cordis)"；导出 `MarkdownText`/`MarkdownDelegateProvider` 等在 `src/client/index.ts:127-132`，见 `package.json:2-4`）。
- 不需要 Cordis 服务：`MarkdownText` 是纯 React，不依赖 `ctx`/slot；它通过 **props 拿 labels**，通过 **`MarkdownDelegateProvider` context** 拿链接/代码围栏的委托回调（`.../markdown/MarkdownDelegate.tsx:35-64,79-93`）。这意味着第三方插件可以直接 import 组件使用，不需要注册 slot，也不需要向 dsh 注入 service。
- 主题：Markdown 的 CSS modules 用 **`--dsw-*`** 令牌（`.../markdown/MarkdownText.module.css:5-14` 设字体/颜色；`:20-22` 标题字号；`:49-50` 段落；`:64-71` 链接；`:116-132` 列表；`:171-188` 代码）。这些令牌由 dsh 的 `ui-theme` 提供，作用域在页面根；组件不需要 import theme。
- 用户消息纯文本：见上表 `UserContent.tsx:47-48` 与 `ui-primitives/README.md:83-84`。

### 1.3 支持哪些语法（助手正文）

- **GFM + TeX 数学**：`parse.ts:20-45`（`gfm` 解析器，`singleTilde:false`；结算时 `parseGfmWithMath` 加 `math`）；标题/段落/列表/引用/表格/删除线/任务列表/脚注/自动链接等由 GFM 扩展覆盖；数学公式结算后 KaTeX 渲染。
- **语法高亮**：代码围栏由内置 `CodeBlock`/`FenceCodeBlock` 渲染，Shiki 负责高亮；`ui-primitives/README.md:36` 说明 KaTeX、Shiki、Markdown parser 打进 `lib/client.js`，常用语法直接注册，其他语言首次使用时按需下载分片。
- **安全**：原始 HTML 不进入 DOM（`render.tsx:7-12`；`MarkdownText` 文档 `:185-187`：raw HTML never renders as markup）；链接协议过滤（`render.tsx:55-72` 拒绝 `javascript:`/`vbscript:`/`data:`/`blob:`）；本地文件链接仅在 owner 提供 `openFile` 时可点（`MarkdownText.tsx:179-182`；无 opener 则保持文本）。
- **变体**：`variant="body"`（默认，会话正文排版）与 `variant="compact"`（13px/20px 紧凑，适合次要内容；`README.md:129`）。
- **链接导航**：外层 `MarkdownDelegateProvider` 的 `openExternalLink` 在 dsh 会话里由 `ui-chat/src/client/apply.ts:301-306` 实现（可开侧栏浏览器 tab，否则 `window.open(url, '_blank', 'noopener,noreferrer')`）；`openFile` 把本地路径送到侧栏资源（`apply.ts:293-299`）。无 provider 时 HTTP(S) 链接保留原生 `<a>` 行为（`MarkdownDelegate.tsx:48-49`）。

## 2. 问题 2：`renderRich` 现在做到了什么程度

**代码**：`bot-rooms/client/stream/Stream.tsx:24-38`（正则 `/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/u`，`export function renderRich`）；样式在 `client/styles.css:189-191`。

| 语法 | 现在是否支持 | 证据 |
|---|---|---|
| 三个反引号代码块（含可选语言名、未闭合到结尾） | ✅ 输出 `<pre className="br-code">`，但语言被丢弃、不高亮、无复制按钮 | `Stream.tsx:28-31` |
| 单反引号行内代码 | ✅ `<code className="br-inline">` | `Stream.tsx:32` |
| 换行 | ✅ 按行 `\n` 插 `<br>` | `Stream.tsx:33-36` |
| 标题 `#`、加粗/斜体、删除线 | ❌ 纯文本原样显示 | 无分支 |
| 无序/有序/嵌套列表 | ❌ 原样显示 | 无分支 |
| 引用 `>`、表格、分隔线 `---` | ❌ 原样显示 | 无分支 |
| 链接 / 自动链接 / 图片 | ❌ 原样显示，不生成 `<a>`/`<img>` | 无分支 |
| 行内/块级数学公式 | ❌ 原样显示 | 无分支 |
| 脚注、任务列表 | ❌ 原样显示 | 无分支 |
| 波浪线围栏 `~~~`、更多语言标识（如 `c++` 带 `+`） | ❌ 不识别（只匹配反引号，lang 仅 `[a-zA-Z0-9_-]*`） | `Stream.tsx:26,29` |
| 原始 HTML | 保持文本（React 默认转义；没有 Markdown HTML 渲染） | 无 HTML 注入路径 |
| 代码块复制/换行按钮 | ❌ 无 | — |

**渲染位置**：`Message` 组件里 `Stream.tsx:141` 对所有非 system、非 card 的 post（即 bot 回复 **和** 人发的消息）都用 `renderRich(post.text)`；外层 `.br-msg__text` 是 `white-space: pre-wrap; word-break: break-word; font-size: 13px`（`styles.css:189`），`.br-code`/`.br-inline` 是这套自研渲染的配套样式（`styles.css:190-191`）。

**结论**：当前"聊天窗口没渲染"不是样式丢失，而是**消息正文根本没有经过 Markdown 渲染器**；`renderRich` 只做了代码块/行内代码两级。`ui-renderer` 依赖与此无关（见 §0）。

## 3. 问题 3：能否嫁接（合法性 / 版本 / 主题 / 性能）

### 3.1 第三方插件能不能合法拿到并使用

**能。按 dsh 的客户端模块规则，`ui-primitives` 是共享基线模块，不是会话私有组件。**

| 依据 | 证据 |
|---|---|
| 共享基线包含 `ui-primitives` | `dsh/node_modules/@deepseek-ai/dsh-client-modules/README.md:63`："Every dynamic bundle resolves its externals against exactly the shared baseline ... the `immediately` rows of `ui-slots`, `ui-primitives`, and `ui-dockkit` answer." `dsh.client.external` 只用于基线之外的精确请求（同段） |
| 包是给插件复用的 | `dsh-client-ui-primitives/README.md:36`："browser bundles reach those exports by package name or by the `/client` subpath, which name one module-table row"；`:38`："Compose feature UI from these atoms whenever the web client needs a standard control or an agent-output renderer ... so they fit any plugin without importing the theme or the slot system"；`:43`："A plugin cannot import another plugin's component, so this package is the only place a control can be shared" |
| 组件确实导出 | `dsh-client-ui-primitives/src/client/index.ts:131-132` 导出 `MarkdownText` 与 `MarkdownLabels` 等类型；`:127-128` 导出 `MarkdownDelegateProvider` 等 |
| bot-rooms 构建已按基线处理 | `bot-rooms/tsdown.config.ts:28-35` 的 `PLATFORM_MODULES` 已包含 `@deepseek-ai/dsh-client-ui-primitives`；`:37-40` 让 `<spec>/client` 也匹配；`:78-81` 对 requested 走 `neverBundle`，不会把 ui-primitives 打进插件 bundle（现在 `lib/client.js` 里确实没有它，`grep` 计数 0） |

**不要做的事**：
- 不要 import `@deepseek-ai/dsh-client-ui-chat` 的 `AssistantMarkdown` 或 `ChatView` 来"整页嫁接"：它是 dsh 的会话专用私有组件（props 依赖 `ChatNodeOwnerProps`/slot/团队状态），且 README `:43` 明确插件不得导入其他插件的组件；会话渲染的**可共享部分**就是 `ui-primitives` 的 `MarkdownText`。
- 不需要改 `dsh.client.inject`（`ui-primitives` 不是 Cordis service，是 module table 行），也不需要加 `dsh.client.external`（它已在基线里）。

### 3.2 版本约束：0.2.2-rc.3 → <0.4.0 是否稳定

- bot-rooms 声明 `engines.dsh: ">=0.2.2-rc.3 <0.4.0"`（`bot-rooms/package.json:26-29`），现有 client devDependencies 是 `0.3.0-rc.1`（`package.json:73-79`）；当前安装的是 `dsh 0.3.0-rc.2`、`ui-primitives 0.3.0-rc.2`（`dsh/package.json:2-4`；`dsh-client-ui-primitives/package.json:2-4`）。
- 本机另一份 0.2.3-alpha.4 源码里 `MarkdownText` 的 props 与 0.3.0-rc.2 逐项一致（`/Users/<user>/Desktop/个人/deepseek-harness/packages/client/ui-primitives/src/client/markdown/MarkdownText.tsx:189-199` 对比安装版 `:189-200`），`MarkdownLabels` 形状也一致（两版的 `render.tsx:40-53`）。
- **未验证**：`0.2.2-rc.3` 这一引擎下限版本不在本机，无法实测 `MarkdownText` 的该版本存在性与 props 细节。`MarkdownText` 是随 DSH 发布的内部 API（`@deepseek-ai/dsh-client-ui-primitives` 的版本跟 DSH 同步），不是独立 semver 库。
- **建议**：实现时二选一并在 PR 里写死：(a) 把 `engines.dsh` 下限收窄到已验证的 `>=0.3.0-rc.1 <0.4.0`；或 (b) 保留现范围但加一条最低版本冒烟测试/启动检查。无论哪种，都在客户端里**不要动态 import**：静态 import 在旧版本缺导出时会直接激活失败（本方案不打算做双路径降级）。
- 新增依赖：只在 `devDependencies` 加 `@deepseek-ai/dsh-client-ui-primitives`（与其它 dsh client devDeps 同版本线，当前 `0.3.0-rc.1`），用于类型与构建；运行时由 dsh 安装目录的基线模块响应，不新增 npm 运行时依赖，也不改 `dsh.client.external`。

### 3.3 主题 / 样式是否跟着走

**MarkdownText 跟 dsh 主题走；房间的暗色气泡不跟。**

- MarkdownText 的排版、颜色全部读 `--dsw-*` 令牌：`MarkdownText.module.css:5-14`（字体 `--dsw-font-markdown-base`、文字 `--dsw-alias-label-primary`）、`:20-43` 标题字体、`:64-71` 链接、`:177-188` 行内代码、`:162-163` 边框等。它不读 `--br-*`。
- 房间壳 `.br-root` 是**硬编码暗色**：`client/styles.css:3-26` 定义 `--br-bg #151517`、`--br-text #f9fafb` 等，全仓没有 `--dsw` 引用（`grep --dsw client` 无结果），也没有 `prefers-color-scheme` 分支。也就是说：
  - 若 dsh 是暗色主题，MarkdownText 的 `--dsw-alias-label-primary` 接近浅色，视觉大体一致；
  - 若用户切到浅色主题，MarkdownText 的正文会取**浅色主题文字色**，而房间气泡仍是暗底，会对比异常；代码块/表格也会取 dsh 浅色主题的底色。
- `MarkdownText` 的根是 `div`，自身不再设 `white-space`；如果仍把它包进现有 `.br-msg__text`（`white-space: pre-wrap`），`pre-wrap` 会继承，mdast 文本节点里的空白/换行以及渲染器在块之间输出的 `'\n'`（`MarkdownText.tsx:128,146`）都会变成额外硬换行，排版会坏。**不要把 MarkdownText 放进 `.br-msg__text`**。
- 样式不会和 `.br-*` 类名冲突（primitive 用 CSS Modules 哈希类），但 `.br-root *`/`.br-root button` 等后代全局规则（`styles.css:37-42`）会作用到 MarkdownText 内部的复制/换行按钮；目前是 `box-sizing`、`font: inherit`、`cursor: pointer` 等常规规则，风险低，但需在浏览器里检查一次按钮样式。
- **建议**：房间里的 Markdown 容器单独加一个类（如 `.br-msg__md`），在它作用域内把关键 `--dsw-*` 令牌映射到 `--br-*`（至少 `--dsw-alias-label-primary`、`--dsw-alias-link`、`--dsw-alias-border-l1/l2`、`--dsw-alias-markdown-inline-code`、`--dsw-alias-label-secondary`、`--dsw-alias-label-caption`、字体令牌）；或更长期把房间配色迁到 dsh 主题令牌。若只追求"和 dsh 会话视觉一致"，则接受 Markdown 跟随 dsh 主题、气泡保持暗色，但要在浅色主题下实测文字可读性。**两种都可做，不能默认忽略**。

### 3.4 流式输出 / 性能

**房间不是 token 流**：现有 SSE 是按事件更新状态，帖子文本在落帖时已完整（`Stream.tsx:42` 的 `posts` 从 store 取；`:82-88` 的思考中只是占位，不会逐字追加 post.text）。因此 MarkdownText 用默认 `streaming=false` 即可，每个 post 只做一次结算解析。

性能判断与前提：

- `MarkdownText` 是 `memo`，props 不变时跳过（`MarkdownText.tsx:189`）；其内部对 `streaming=true` 也有增量缓存：只冻结前面块，重解析尾部（`MarkdownText.tsx:69-155`；`incremental.ts:1-14` 说明只重解析尾部，避免整段每次 chunk 重算）。
- 风险在房间壳：`Stream` 订阅整个 state（`Stream.tsx:47`），任何 store 变化都会重渲染 `Stream` 和每个 `Message`。若每次渲染都新建 `labels`/delegate 回调，`MarkdownText` 的 memo 会被打破，所有历史帖子每次事件都重新解析。
- **必须做**：在 `Stream` 顶层用 `useMemo(() => makeLabels(t), [t])` 造 **一个稳定 labels 对象**（照 `AssistantMarkdown.tsx:62-64`），把 `MarkdownDelegateProvider` 的回调用 `useCallback` 固定（或放在模块级），必要时给单条正文加 `memo`。做到这些后，新增一条帖子只解析新帖，历史帖跳过。
- 代码高亮：首个某语言的围栏会触发 Shiki 按需拉取语言分片（`ui-primitives/README.md:36`），是异步一次性成本；大量代码帖的首次展示会慢一些，之后走缓存。
- **结论：可接受（有前提）**——必须保证 labels/回调稳定 + `MarkdownText` 的 memo 生效；若不做，海量历史帖下每次状态变更都会重解析，不可接受。本阶段未实现，具体首屏耗时留待实现后用 200 帖房间实测，但架构上不需要引入额外虚拟化即可先上线。

## 4. 问题 4：方案对比与推荐

### 4.1 三个方案

| 维度 | A 复用 dsh 的 `MarkdownText` | B 引入独立 Markdown 库自己渲染 | C 增强现有 `renderRich` |
|---|---|---|---|
| 做法 | bot 回复改用 `@deepseek-ai/dsh-client-ui-primitives/client` 的 `MarkdownText` + `MarkdownDelegateProvider`；补 labels；人消息保持现状 | 加 `react-markdown`/`markdown-it` + 高亮库 + sanitizer，自己写 Markdown 组件与样式 | 在现有正则/手写解析上补标题、列表、表格、链接、数学等 |
| 与 dsh 视觉/行为一致性 | **最高**：同一个 `MarkdownText`，同一套 `--dsw-*` 令牌、GFM/数学/安全规则、代码卡片 | 低：自己的排版、代码卡片、链接规则，长期漂移 | 低：永远追不上 dsh 的 parser + 边界处理 |
| 改动量 | 小：1 个新组件 + 4 个文件；无新运行时依赖；`tsdown.config.ts` 已外部化 | 中：新增多个依赖（且 `tsdown` 会把非基线裸包内联进 `lib/client.js`，`tsdown.config.ts:78-81`；Shiki/KaTeX 会显著增大插件包），还要自建样式与安全策略 | 小到中：集中在一个函数，但语法越加越复杂 |
| 风险 | 主题令牌/暗色气泡适配；版本下限未实测；labels/回调稳定性 | 安全（XSS/协议过滤）、体积、与 dsh 不一致、维护两套渲染 | 正确性/安全边界/性能风险高；中文排版、表格、嵌套列表、转义都是坑 |
| 是否动 dsh | 否 | 否 | 否 |
| 推荐 | **是** | 否 | 否 |

### 4.2 推荐方案 A 的具体改动点（文件级）

| 文件 | 改什么 | 估计 |
|---|---|---|
| `package.json` | devDependencies 增加 `@deepseek-ai/dsh-client-ui-primitives`（与现有 `@deepseek-ai/dsh-client-*` 同版本线）；不加 `dsh.client.external`、不改 `dsh.client.inject` | 1 行 |
| `client/stream/Stream.tsx` | 1) 从 `@deepseek-ai/dsh-client-ui-primitives/client` 导入 `MarkdownText`、`MarkdownDelegateProvider`、`type MarkdownLabels`；2) 在 `Stream` 顶层（或新子组件）用 `useMemo` 生成**稳定** labels；3) bot 消息正文（`:141` 处按 `bot !== undefined` 分支）改为 `<MarkdownText text={post.text} labels={labels} />`，**人消息仍用 `renderRich`**（dsh 会话的用户消息是纯文本）；4) 用 `MarkdownDelegateProvider` 包住消息列表，至少提供稳定的 `openExternalLink: (url) => window.open(url, '_blank', 'noopener,noreferrer')`；5) 保留 `renderRich` 给人类消息/现有用途（见下），不删 `.br-code`/`.br-inline` | ~15–25 行 |
| 新建 `client/stream/RoomMarkdown.tsx`（可选） | 把 labels 生成 + MarkdownText + provider 回调收在一处，便于单测和复用；导出 `makeRoomMarkdownLabels(t)` | 60–100 行 |
| `client/locale.ts` | 新增 6 个 Markdown 文案 key（zh + en），映射到 `MarkdownLabels`：copyLabel（如「复制」）、copiedLabel（「已复制」）、toolbarLabels.codeLabel（「代码」）、wrapLabel（「自动换行」）、unwrapLabel（「取消换行」）、footnotes（「脚注」）；类型联合与两份字典同步 | ~12–16 行 |
| `client/styles.css` | 新增 `.br-msg__md` 容器类（可选）：在**不**设置 `white-space: pre-wrap` 的前提下承载 MarkdownText；按 §3.3 在该作用域映射关键 `--dsw-*` 令牌到 `--br-*`（若选择让 Markdown 跟随 dsh 主题，可不做映射，但需测浅色）。`br-code`/`br-inline` 与 `.br-msg__text` 保留给人消息 | ~10–20 行 |
| `tests/` + 真机 | 现有测试没有覆盖 `renderRich` 的 UI；补一条渲染冒烟（标题/列表/表格/代码高亮/行内代码/链接/加粗），并人工验证 6 类边界（§4.3） | 以冒烟为主 |

**不需要改的**：`tsdown.config.ts`（`ui-primitives` 已在 `PLATFORM_MODULES`，`:28-35`，`/client` 匹配 `:37-40`）；`client/index.tsx`（注释 `:34` 说 icon 是手绘以避免依赖 ui-primitives，但那是图标，不是正文，正文可以引入）；`renderRich` 的正则本身（如果人消息继续用它）。

### 4.3 回归风险点（逐项给结论）

| 位置/对象 | 是否受方案 A 影响 | 结论 |
|---|---|---|
| 引用摘录 `quoteExcerpt` | **否** | 它是对**原始** `post.text` 做 `\s+` 折叠 + 截断（`shared/domain/quote.ts:17-22`），存进 `ReplyRef` 快照（`:25-27`）；UI 里以纯文本 `<span>` 展示（`Stream.tsx:176`；`Composer.tsx:79` 的草稿引用条）。它不是渲染后的 DOM，换正文渲染器不影响；保持纯文本是对的（引用条本来就单行截断） |
| 补课文本 `catchUp` | **否** | `CatchUpChip` 用 `<pre className="br-catchup__text">` 原样显示（`Stream.tsx:212`）；它是冻结的房间历史、按设计是"引用资料，不是它自己的输出"（`:182-183`），**不应**当 Markdown 渲染；只改 bot 正文不会波及 |
| 系统消息 | **否** | `SystemPost` 用 `<span>{post.text}</span>`（`Stream.tsx:243`），不会进 MarkdownText；`RoomHeader.tsx:40` 的 toast 也是纯文本。保留原样 |
| 人发的消息 | **否（按 dsh 语义保持纯文本）** | dsh 的用户消息本来就是 pure text（`UserContent.tsx:4,47-52`；`ui-primitives/README.md:83-84`）。不要把 bot 的 Markdown 分支误用到 human 分支；如果产品以后想让人消息也渲染 Markdown，那是一次显式的产品决定，不是本次修 bug 的必需项 |
| 卡片/工单/审批/问题卡 | **否** | `Message` 在 `Stream.tsx:111-119` 对 `kind='card'` 提前分支，不经过正文 |
| 代码块样式 | 注意 | 保留的 `renderRich` 仍用 `.br-code`；bot 代码块改用 dsh 的代码卡片（含复制/换行按钮、Shiki 高亮），样式将与房间其余 UI 有差异；这是"和 dsh 一致"的代价，需在暗/浅主题都看一眼 |
| 链接点击 | 注意 | 不给 `MarkdownDelegateProvider` 时，普通链接是 `<a>` 默认行为，Electron 窗口里可能把当前页面导航走。**必须**提供 `openExternalLink`（至少 `window.open`）；`openFile` 可后置（没有它时本地链接按 dsh 规则显示为文本，见 `MarkdownText.tsx:179-182`） |
| 图片 | 注意 | `MarkdownText` 默认只允许绝对 HTTP(S) 图片（`render.tsx:103-119`）；没有 `pathImages` 时本地路径图片显示为 alt 文本，不会 load。房间没有"当前 workspace"映射，先不传 `pathImages` 是合理的最小版本；若以后要显示本地图片，需要产品定义基准目录 |
| 原始 HTML | 无风险 | dsh 渲染器不执行 HTML（`render.tsx:7-12`），不会引入 XSS |
| 版本 | 需决策 | 见 §3.2：建议下限收窄或加最低版本冒烟 |
| 性能 | 有条件可接受 | 见 §3.4：labels/回调必须稳定；`Stream` 订阅全量 state 是潜在放大器，需 memo |

### 4.4 验收/测试建议（实现阶段做，本阶段不改代码）

1. 用 markdown 样例在房间回一条消息，检查：标题、加粗/斜体、无序/有序/嵌套列表、引用、表格、链接、行内代码、带语言高亮的代码块（含复制/换行按钮）、删除线、任务列表、行内与块级数学、脚注；确认原始 HTML 不执行、不安全链接不可点。
2. 人消息仍为纯文本（换行保留、代码围栏行为不退化）；系统消息、补课、引用条与引用草稿栏保持不变。
3. dsh 浅色/深色主题各看一次房间别字的对比度（验证 §3.3 是否做 token 映射）。
4. 200 帖长房间：滚动与新增一帖时用 Performance 面板确认历史帖 MarkdownText 没有重复解析（memo 生效），首屏可接受。
5. 在引擎下限（或收窄后的下限）跑一次 lint/typecheck/构建与手测。

## 5. 明确不做 / 已知限制

- 不复制或 import `dsh-client-ui-chat` 的 `AssistantMarkdown`/`ChatView`（会话耦合 + README 禁止跨插件组件导入）。
- 不改 dsh 源码、不新增 slot、不改 `dsh.client.external`。
- 不引入独立的 Markdown/高亮依赖（B 方案）或继续扩写 `renderRich`（C 方案）。
- 本阶段只调研，不安装依赖、不改代码、不改 profile。
- 未验证项：`dsh 0.2.2-rc.3` 下限版本的 `MarkdownText` API；200 帖首屏实测；浅色主题下的实际对比度。这些是实现前/实现后各自要补的验证，不是设计阻塞。

## 6. 查过但没找到的内容

- bot-rooms 的 `node_modules/@deepseek-ai/` 下当前没有 `dsh-client-ui-primitives`（`ls` 确认）；`package.json` 的 devDependencies 也没有它。
- bot-rooms 的 docs/README 没有任何 Markdown 渲染的既有设计或契约（`grep -rn "renderRich\|MarkdownText\|markdown" docs README.md REPORT.md VERIFICATION.md DECISIONS.md` 无匹配）。
- `@deepseek-ai/dsh-client-ui-renderer` 里没有 Markdown 正文渲染器；它是 Slot 绑定与 `ctx.uiRenderer.mount`（其 README 的 Summary 与 Use this package 部分）。真正可复用的是 `ui-primitives`。
- dsh 客户端没有"任意文本渲染服务"或暴露给插件的 `renderMarkdown()` Cordis service；可复用的单位就是 `MarkdownText` 组件 + `MarkdownDelegateProvider`。
- 本机未安装/未缓存 `@deepseek-ai/dsh@0.2.2-rc.3`，无法核对引擎下限；本机可对照的旧版本只有工作区里的 `0.2.3-alpha.4` 源码。

## 7. 证据行号索引

**bot-rooms（本仓库）**
- `client/stream/Stream.tsx:24-38`（`renderRich`）、`:40-58`（Stream、全量 state 订阅、列表）、`:82-88`（思考中占位）、`:111-119`（卡片分支）、`:141`（正文入口）、`:164-179`（引用块）、`:182-216`（补课）、`:225-255`（系统消息）
- `client/styles.css:3-26`（硬编码暗色令牌）、`:37-42`（.br-root 后代全局规则）、`:189-191`（`br-msg__text`/`br-code`/`br-inline`）、`:248`（catch-up 样式）
- `client/locale.ts:27-28`（stream 文案 key）、`:147-160`（zh 值）、`:381` 起（en 值）
- `shared/domain/quote.ts:17-22`（quoteExcerpt）、`:25-27`（replyRef 快照）
- `client/panel/Composer.tsx:79`（引用草稿条纯文本）
- `package.json:26-29`（engines）、`:30-44`（dsh.client）、`:73-79`（client devDeps；无 ui-primitives）
- `tsdown.config.ts:28-35`（PLATFORM_MODULES 已含 ui-primitives）、`:37-40`（/client 匹配）、`:78-81`（neverBundle/alwaysBundle）
- `lib/client.js`（现有构建无 ui-primitives 引用）

**dsh 安装版（0.3.0-rc.2）**
- `dsh/package.json:2-4`（版本）
- `dsh/node_modules/@deepseek-ai/dsh-client-modules/README.md:63`（共享基线包含 ui-primitives）
- `dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/package.json:2-4,16-29,30-35`（版本、导出、immediately 行）
- `dsh-client-ui-primitives/README.md:12,36,38,43,80,83-84,125-129,143`（定位、复用、语法、纯文本用户消息、labels）
- `dsh-client-ui-primitives/src/client/index.ts:127-132`（`MarkdownDelegateProvider`、`MarkdownText` 导出）
- `dsh-client-ui-primitives/src/client/markdown/MarkdownText.tsx:1-11,31-61,69-155,189-218`
- `dsh-client-ui-primitives/src/client/markdown/parse.ts:20-45`
- `dsh-client-ui-primitives/src/client/markdown/render.tsx:1-17,40-53,55-72,103-119`
- `dsh-client-ui-primitives/src/client/markdown/incremental.ts:1-14,38-58`
- `dsh-client-ui-primitives/src/client/markdown/MarkdownDelegate.tsx:35-64,79-93`
- `dsh-client-ui-primitives/src/client/markdown/MarkdownText.module.css:5-14,20-50,64-71,116-132,162-188`
- `dsh-client-ui-primitives/src/client/CodeToolbar.tsx:9-17`（`CodeToolbarLabels` 字段）
- `dsh-client-ui-chat/src/client/chat/AssistantMarkdown.tsx:5,30-55,62-64,85-96`
- `dsh-client-ui-chat/src/client/chat/ChatView.tsx:290-301`
- `dsh-client-ui-chat/src/client/markdown-labels.ts:11-15`
- `dsh-client-ui-chat/src/client/chat/UserContent.tsx:4,47-52`
- `dsh-client-ui-chat/src/client/apply.ts:293-307`（openFile / openExternalLink 的实际实现）

**旧版本对照（工作区源码 0.2.3-alpha.4）**
- `/Users/<user>/Desktop/个人/deepseek-harness/packages/client/ui-primitives/src/client/markdown/MarkdownText.tsx:189-199`（props 与安装版一致）
- 同目录 `render.tsx:40-53`（`MarkdownLabels` 形状一致）

## 8. 实现记录（2026-12-26 回写，#21）

| 项 | 本文的写法 | 实际实现 | 出处 |
|---|---|---|---|
| 人消息 | §0 / §4.2 / §4.3「人消息仍用 `renderRich` / 保持现状」 | 与 007 §4.1 第 2 项一致：`renderRich` 全部移除，人消息用 `UserTextRun` + `UserMessageBubble`；本文这几处作废，代码按 007 | `client/stream/Stream.tsx` |
| 令牌映射 | §3.3「二选一」未决（只映射 Markdown 容器 vs 全局映射） | 全局映射（`client/styles.css` 约 60 处 `--dsw-*`） | `client/styles.css` |
| 导入路径 | §4.2 计划从 `/client` 子路径导入 | 从包根 `@deepseek-ai/dsh-client-ui-primitives` 导入（devDep 钉 0.3.0-rc.1） | `client/stream/RoomMarkdown.tsx`、`package.json` |
| 冒烟测试 | §4.2 计划一条渲染冒烟测试 | 此前没有；#21 补的是纯模块层（文案映射与字典一致、适配器形状、`renderRich` 已不在源码），DOM 层（代码卡 / 数学 / 外链委托）只能真机 | `tests/client-infra/markdown-labels.test.ts` |
| 版本下限 | 运行时 0.3.0-rc.2；§3.2「engines 下限是否收窄」二选一未决 | `engines.dsh` 仍 `>=0.2.2-rc.3 <0.4.0`，**未收窄**：`MarkdownText` 在下限版本是否存在没有核过，真机跑过的是 0.3.0-rc.1 及以后（`DECISIONS.md` V） | `package.json` |
