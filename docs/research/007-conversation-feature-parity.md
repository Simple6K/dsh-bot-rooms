# 调研 007 · dsh 会话窗口功能盘点与房间复用清单

> 位置：`docs/research/`（2026-12-27 自 `docs/arch/` 挪来，#25 用户决定）。编号 005–007 是它们曾占用的设计编号，挪走后设计编号也**不复用**（下一个设计从 008 起，已有 008–014）。

> 状态：**第一批已实现**（2026-12-17，ab9f8d0；G1 只做了一半）。逐项结果见 §4.1 的「结果」列（#21，2026-12-26）；渲染器决定记 `DECISIONS.md` AB。调研时运行时版本 0.3.0-rc.2。
> 路径缩写：`D/` = `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/`；`B/` = `/Users/<user>/Desktop/个人/机器人聚集地/dsh-bot-rooms/`；`P` = `D/dsh-client-ui-primitives/src/client`；`CH` = `D/dsh-client-ui-chat/src/client`；`CV` = `D/dsh-client-ui-conversation/src/client`。所有行号以 2026-12-16 的文件为准。

## 0. 一句话与摘要

| | 结论 |
|---|---|
| 📊 规模 | 盘点 **51 项**用户可见功能，覆盖 7 个指定类别 + 「滚动/导航」+「会话周边」；逐项对照见 §2 |
| 🏷️ 复用分级 | **直接复用 5** / **需适配 10** / **需自研 36**（判级口径见 §1） |
| 🔑 主线结论 | dsh 会话窗口里，**只有 `ui-primitives` 是给插件共享的组件库**；`ui-chat` / `ui-conversation` / `ui-approval` / `ui-user-questions` 等包的 `/client` 入口只导出 `apply` / `inject`、类型和服务，具体 UI 组件在包内部且绑死 Session/Conversation；第三方房间不能直接 import，只能拿 primitives 自己拼 |
| 🧱 最大数据缺口 | 房间的回合/帖子模型太窄：`Post` 只有 text/卡片/系统行（`B/shared/domain/types.ts:166-183`），`TurnOutput` 只有最终 text（`B/host/ports.ts:87-95`），`turn-finished` 只带 output/error/state（`B/shared/protocol/commands.ts:214-217`）。工具过程、思考、token 统计、交付物都缺 host 事件与持久化 |
| ✅ 建议第一批 | 只做纯前端、无 host 协议改动的：**A1 正文 Markdown（方案 A，第一项）→ A3 用户气泡 → E6 通用交互小件 → G1 审批卡视觉统一 + G3 权限图标映射**；F1 只先做 Markdown 容器的主题令牌适配（随 A1） |
| 🚧 为什么第一批不做工具展示 | 工具/过程块（B1–B5）、附件（C1–C3）、token 统计（B7）都需要先扩 host 协议/存储；直接做 UI 会造出没有数据源的假架子 |

> 先回答一个容易混淆的问题：**「停止 / 重试 / 编辑消息」在 dsh 里不是一个按钮组**。dsh 有 Stop（输入框按钮 + Esc Esc，`CV/README.md:167`）、自动重试链 + Continue generating（`CH/README.md:66`、`CV/README.md:89-93`）、**队列里未发送消息的编辑**（`CV/README.md:145`）和消息的 Fork/分支（`CH/chat/MessageIconActions.tsx:20-21,66-80`）；**已发送的持久消息没有编辑动作**（见 §5）。

## 1. 判级口径与范围

### 1.1 三个复用分级

| 分级 | 定义（本清单口径） |
|---|---|
| **直接复用** | dsh 有导出的 `ui-primitives` 组件，且房间已有可直接喂给它的数据；import 后配文案/props 即可用 |
| **需适配** | 可复用 primitives 或插件服务，但要补 `labels`/`MarkdownDelegateProvider`/主题令牌，或把房间现有数据转成组件所需形状，或接入 dsh 的可选服务 |
| **需自研** | 该功能的 UI 在 dsh 里未导出、耦合在 Session/Conversation 内部，或需要房间侧新建数据模型/服务；`ui-primitives` 只能作为零件 |

> 「复用分级」评的是**dsh 代码可复用性**，不是项目要不要做。某功能房间已经自研具备（如 @ 成员补全、审批卡、失败重试），「房间现状」列会写「已有」，但复用分级仍可能是「需自研（dsh 的同类实现不可直接用）」，这类**不再排入实现批次**。

### 1.2 关键范围事实

- **只有 `ui-primitives` 可被第三方插件直接 import**：它是共享模块基线的 `immediately` 行（`D/dsh-client-ui-modules/README.md:63`，实际包名 `dsh-client-modules`，见 `D/dsh-client-ui-primitives/README.md:36,38,43`）。其余客户端包的 `/client` 入口通常只导出 `apply` / `inject`、类型/服务：
  - `D/dsh-client-ui-chat/src/client/index.ts:3-16`：`apply`/`inject` + `export type {}` 的节点声明；
  - `D/dsh-client-ui-conversation/src/client/index.ts:27-38,108-121`：`apply`/`inject`、服务/类型；
  - `D/dsh-client-ui-approval/src/client/index.ts:16-27,79`；`D/dsh-client-ui-user-questions/src/client/index.ts:35-38,56,370`；
  - `D/dsh-client-ui-message-feedback/src/client/index.ts:31-39,60-68`；`D/dsh-client-ui-reference/src/client/index.ts:37,57,66`；`D/dsh-client-ui-context-menu/src/client/index.ts:22-24,52-54`；
  - `D/dsh-client-ui-input-trigger/src/client/index.ts:18-20,59`；`D/dsh-client-ui-commands/src/client/index.ts:23-29,58`；`D/dsh-client-ui-tool/src/client/index.ts:2-3`。
- **房间不是一个 Conversation target**：房间有自己的一套 rooms/posts/turns/commands，没有 Session Controller 绑定，也没有 dsh 的 `conversation` 视图/Slot 上下文；因此不能直接 `renderSlot('conversation.chat.flow')` 或复用 `ChatView`。
- **房间既有能力（不重复造）**：
  - 纯文本消息流、`@` 成员补全、受众提示：`B/client/panel/Composer.tsx:16-22,37-51,98-107`；
  - 引用（整条 bot 消息）与补课：`B/client/stream/Stream.tsx:131-139,164-179,182-216`；
  - 审批卡（allow/reject/总是允许）与问题卡（单选/多选/描述/拒绝）：`B/client/cards/Cards.tsx:21-59,65-127`；
  - worker 进度/取消卡：`B/client/cards/Cards.tsx:132-160`、`B/shared/protocol/commands.ts:167-175`；
  - 失败/超时系统帖 + 重试按钮：`B/client/stream/Stream.tsx:60-62,145-153,225-255`、`B/shared/protocol/commands.ts:112`；
  - 连接状态 banner/重连：`B/client/shell/Shell.tsx:122,199-215`；
  - `@` 成员与 `@` 文件/会话是两回事：后者在房间不存在（见 C5）。
- **房间 host 的数据形状**（判断数据缺口的核心）：
  - 帖子：`B/shared/domain/types.ts:166-183`（text + card + itemId + dispatchId + turnOpId + notice + replyTo；无 attachments/process/reasoning）；
  - 回合：`B/shared/domain/types.ts:191-205`（operationId/trigger/state/attempts/context/runningMs/handoff/depth；无 token/usage/process）；
  - 后端端口：`B/host/ports.ts:71-76`（BackendSink 只有 onStatus/onApproval/onQuestion/onProgress）、`:87-95`（TurnOutput 只有 text）；
  - 帖子/回合协议：`B/shared/protocol/commands.ts:58-63`（post 只有 text/replyToPostId）、`:214-217`（turn-finished 只有 output/error/state）；
  - 浏览器命令全集：`B/shared/protocol/commands.ts:177-184`（没有 turn.cancel / queue 编辑 / steer / fork / feedback 等）；
  - HTTP 路由只有 cmd/state/resource：`B/host/api/routes.ts:2,153-155`（没有上传路由）。

## 2. 逐项对照表

- 「是否导出 / 可否直接 import」：`是（P）` = `@deepseek-ai/dsh-client-ui-primitives/client` 的基线导出；`否` = 入口只导出 apply/inject、类型/服务，或组件在内部文件。
- 「房间现状」里的「缺失 / 部分 / 已有」以当前 `B/client` 为准。
- 批次：`一批` = 建议先做；`二批` = 下一步；`三批` = 有余力再做；`暂缓` = 价值/风险不匹配；`保留` = 房间已有、无需动。

| # | 类别 | 功能 | dsh 位置（包/文件:行） | 导出/可直 import | 房间现状 | 复用分级 | 数据缺口（host 层） | 批次 |
|---|---|---|---|---|---|---|---|---|
| A1 | 正文渲染 | 正文 Markdown（标题/列表/表格/引用/链接/行内代码/加粗/删除线/任务列表/脚注 + 代码围栏语言高亮/复制/换行/diff/math + KaTeX） | `CH/chat/AssistantMarkdown.tsx:5,62-64,85-96`；`P/markdown/MarkdownText.tsx:189-218`；`P/markdown/parse.ts:20-45`；`D/dsh-client-ui-primitives/README.md:80,125-129` | 是（P；`MarkdownText` 在 `P/index.ts:131-132`） | 缺失：只有 `renderRich` 的三反引号/行内 code（`B/client/stream/Stream.tsx:24-38,141`；`B/client/styles.css:189-191`）；详 006 | **需适配** | 无（post.text 已有）；补 `MarkdownLabels` 6 个文案、`MarkdownDelegateProvider`、主题令牌映射 | 一批（第一项） |
| A2 | 正文渲染 | JSON 块（只读 JSON 检查） | `P/index.ts:126`；`D/dsh-client-ui-primitives/README.md:79` | 是（P） | 缺失 | **需适配** | 房间只有文本，无结构化 JSON payload/extraBlocks（`B/shared/domain/types.ts:166-183`）；需约定 JSON 来源 | 二批 |
| A3 | 正文渲染 | 用户消息气泡 + 纯文本行内分段 | `P/index.ts:6-7,75`（UserMessageBubble / UserTextRun）；`D/dsh-client-ui-primitives/README.md:83-84` | 是（P） | 已有自写纯文本气泡（`B/client/stream/Stream.tsx:121-141`；`B/client/styles.css:186-189`） | **直接复用** | 无（文本已在） | 一批 |
| A4 | 正文渲染 | 图片灯箱（原图放大/查看） | `P/index.ts:140-141`；`D/dsh-client-ui-primitives/README.md:74` | 是（P） | 缺失：Post 无 images 字段，消息流只显示 text（`B/shared/domain/types.ts:166-183`；`B/client/stream/Stream.tsx:141`） | **需适配** | 无图片 URL/上传；`RoomMessage.images`/`CatchUpLine.images` 只是占位字段（`types.ts:135-136,210`），没有生产者；依赖 C1/C2 | 二批（随附件） |
| B1 | 过程/工具 | 工具调用行与嵌套调用树（逐工具 view、preparing/start/result） | `D/dsh-client-ui-tool/README.md:28-50`；`D/dsh-client-ui-tool/src/client/index.ts:2-3`（入口不导出 UI 组件）；`D/dsh-client-ui-chat/README.md:134-138` | 否（ui-tool 只导出 apply/inject + 类型；ToolCallTree/ToolRow 在内部） | 缺失；房间只有 worker 进度卡 steps（`B/client/cards/Cards.tsx:132-160`；`B/shared/domain/types.ts:98,111-115`） | **需自研** | 需扩展后端端口：`TurnOutput` 仅 text（`B/host/ports.ts:87-95`）；`turn-finished` 仅 output/error/state（`B/shared/protocol/commands.ts:214-217`）；需工具事件 + 持久化 + 三后端产出 | 二批 |
| B2 | 过程/工具 | 工具结果块：终端输出 / 文件读取 / diff / 搜索 / 网页抓取 | `P/index.ts:105-120`；`P/TerminalBlock.tsx:49-62`；`P/ReadBlock.tsx:31-44`；`P/DiffBlock.tsx:27-36`；`P/SearchBlock.tsx:63-75`；`P/WebBlock.tsx:23-35`；`D/dsh-client-ui-primitives/README.md:80,86` | 是（P） | 缺失：无工具结果事件/结构化 props；只有 worker 进度 steps | **需适配** | 需把工具调用事件转成 command/output/exitCode、lines/totalLines、diffs、files/paths、sources 等形状；host 没有这些数据（同 B1） | 二批 |
| B3 | 过程/工具 | 思考/推理段（折叠、预览、结束后完整显示） | `CH/chat/AssistantMarkdown.tsx:98-109`；`CH/chat/ReasoningRow.tsx:49`；`CH/chat/ReasoningContent.tsx:14,24`；`P/index.ts:38,131-132`（可用 DisclosureRow + MarkdownText 拼） | 部分：ReasoningRow/Content 不导出；P 的 DisclosureRow/MarkdownText 可直导 | 缺失；无 reasoning 数据（`B/host/ports.ts:87-95`；Turn 无字段 `B/shared/domain/types.ts:191-205`） | **需自研** | 需后端输出 reasoning 分段/流并持久化；`B/host/backends/` + `B/host/posts/` 无事件契约 | 二批 |
| B4 | 过程/工具 | 轮次过程折叠 / 工作细节模式（Compact/Standard/Detailed/Verbose） | `D/dsh-client-ui-chat/README.md:115-125`；`CH/chat/TurnProcessNodeView.tsx:10`；`CH/chat/use-process-scroll.ts:19`；`CH/index.ts:3-16`（不导出渲染器） | 否（ui-chat 内部） | 缺失；房间只有思考中占位（`B/client/stream/Stream.tsx:82-88`）与不可折叠系统帖（`:225-255`） | **需自研** | 需 turn/step/process 分组数据与显示模式设置；host 无过程事件/分组模型 | 三批 |
| B5 | 过程/工具 | 命令 / 失败 / 重试链 / 配额 / 中断 / 降级行 | `D/dsh-client-ui-chat/README.md:62-77,105-111`；`CH/chat/MessageItem.tsx:74-185`；P 的 DisclosureRow/StateDot/Toast 可借（`P/index.ts:8-9,38,79`） | 否（ui-chat 内部） | 部分：失败/超时系统帖 + 重试按钮（`B/client/stream/Stream.tsx:60-62,145-153,225-255`；`B/shared/protocol/commands.ts:112`）；无自动重试链/配额行/降级细节 | **需自研** | 房间已有 `system-post` 命令（`B/shared/protocol/commands.ts:233-234`）可扩展；自动重试链需要 backend 错误/重试事件与 Turn 字段 | 三批 |
| B6 | 过程/工具 | 会话专属行：系统提示/上下文注入/压缩摘要/继承历史分隔/子代理结果等 | `D/dsh-client-ui-chat/README.md:59-78,83-86,105-111`；例如 `CH/chat/SystemPromptRow.tsx`、`CH/chat/ContextInjectionRow.tsx`、`CH/chat/CompactionItem.tsx` | 否（内部） | 缺失/不适用；房间用补课 chip 表达自有上下文（`B/client/stream/Stream.tsx:182-216`），无 system prompt / inherited history | **需自研** | 与房间模型不匹配；需要 dsh Session log 的事件类型；建议不映射 | 暂缓 |
| B7 | 过程/工具 | token 用量 / 性能统计 / 上下文占用 | `CH/chat/TurnUsagePanel.tsx:12-31`；`CH/chat/StatsPills.tsx:53-125,251`；`CV/skeleton/ContextMeter.tsx:49-57`；`D/dsh-client-ui-chat/README.md:90-98` | 否（内部） | 缺失；房间无 usage/token 数据（`B/host/ports.ts:87-95`；`B/shared/domain/types.ts:191-205`） | **需自研** | 需从后端/会话采集 token usage 与 context 统计并持久化；当前无字段/无投影 | 暂缓 |
| B8 | 过程/工具 | 完成轮次的 changed-files / 交付卡（文件差分、review tab、present） | `D/dsh-client-ui-deliverables/README.md:11-12,28-29,41-57` | 否（插件内部） | 缺失；worker 卡只有进度，不记录 workspace changes（`B/client/cards/Cards.tsx:132-160`） | **需自研** | 需 host 采集每回合 workspace/changes 与交付事件（git/文件快照）；当前没有 | 暂缓 |
| B9 | 过程/工具 | 可折叠详情文档（长 Markdown 文档阅读） | `P/index.ts:129-130`；`D/dsh-client-ui-primitives/README.md:81` | 是（P） | 未使用；房间 BotEditor 用 textarea 展示 SOUL/MEMORY（`B/client/editor/BotEditor.tsx:116-127`） | **直接复用** | 无（静态 Markdown + labels 即可）；若用于聊天内长文需决定数据源 | 三批（非聊天） |
| C1 | 附件/引用 | 附件上传入口（文件选择 / 拖放 / 粘贴 + 上传通道）与草稿附件栏/发送后文件卡 | `D/dsh-client-ui-attachment/README.md:11-12,30-34,46-48`；`D/dsh-client-ui-attachment/src/client/ComposerAttachments.tsx:24,133`；`drop-events.ts:33`；`CV/input/file-intake.ts:21,41` | 否（ui-attachment 入口只 apply/inject，`index.ts:17-23`；P 的 DropZone 可借） | 缺失：Composer 只有 textarea（`B/client/panel/Composer.tsx:74-109`）；Post 无附件字段（`B/shared/domain/types.ts:166-183`）；HTTP 只有 cmd/state/resource（`B/host/api/routes.ts:2,153-155`） | **需自研** | 需 host 上传路由/存储 + Post 附件模型 + 把附件带入 turn body/catch-up；客户端无文件 intake | 二批 |
| C2 | 附件/引用 | 消息内图片展示 / 图片画廊 / 灯箱接线 | `D/dsh-client-ui-attachment/src/client/MessageImages.tsx:15,28`；`D/dsh-client-ui-attachment/README.md:11-12,36-44`；`P/index.ts:140-141`（ImageLightbox） | 否（MessageImages 在 ui-attachment 内部；P 的 ImageLightbox 可借） | 缺失：无图片字段/上传；Stream 只渲染 text（`B/client/stream/Stream.tsx:141`） | **需自研** | 需 Post.images/附件模型 + 上传/URL 缓存（同 C1）；`RoomMessage.images` 占位无生产者 | 二批（依赖 C1） |
| C3 | 附件/引用 | 图片原文件拖出 / 跨应用拖拽 | `P/DraggableImage.tsx:7-13`；`P/index.ts:83-84`；`D/dsh-client-ui-primitives/README.md:137` | 是（P），但需 `FileDragActions` provider | 缺失；房间没有 file-drag 集成（`B/client/index.tsx:32` 的 inject 只有 slots/layout/locale/betterSidebar） | **需适配** | 需要 `dsh-client-ui-file-drag` 或等价 fileDrag 实现；图片数据同 C1/C2 | 三批 |
| C4 | 附件/引用 | 引用芯片 / 文本分段渲染组件（ReferenceChip / UserTextRun） | `P/index.ts:75`；`D/dsh-client-ui-primitives/README.md:84` | 是（P） | 未使用（房间只有 @ 成员纯文本补全：`B/client/panel/Composer.tsx:16-22,37-51`） | **直接复用** | 仅组件可直用；数据源见 C5 | 三批（随 C5） |
| C5 | 附件/引用 | `@` 文件 / 目录 / 会话引用数据源（候选、路径校验、序列化） | `D/dsh-client-ui-reference/README.md:11-12,28-46`；`D/dsh-client-ui-reference/src/client/index.ts:57,66`；`D/dsh-client-ui-input-trigger/README.md:11-12,28` | 否（ui-reference / input-trigger 只 apply/inject、类型与服务；绑定 Session composer） | 缺失：房间只有 @成员补全（`B/client/panel/Composer.tsx:16-22,37-51,98-107`），无文件/路径引用、无存在性校验 | **需自研** | 需要房间侧引用解析（bot.workingDirs / 房间目录 + host 只读校验）；无 Session 概念，session 引用不适用 | 二批 |
| D1 | 输入/发送 | 富文本多行编辑器 / 草稿保留 / chips | `CV/README.md:107-111,143-155`；`CV/input/editor/DraftEditor.tsx:14,38`；`CV/skeleton/InputBar.tsx:48` | 否（内部） | 已有 textarea + 本地 draft state，无草稿持久化/富文本/chips（`B/client/panel/Composer.tsx:26,84-96`） | **需自研** | 前端为主；若房间草稿要跨房间/跨会话保留，需客户端或 host 存储 | 三批 |
| D2 | 输入/发送 | `@` 成员提及补全 + 「将唤醒谁」受众提示 | `D/dsh-client-ui-input-trigger/README.md:11-12,28-34`；`D/dsh-client-ui-input-trigger/src/client/index.ts:18-20,59` | 否（服务/类型，绑定 Session composer） | 已有自写且房间语义完整（`B/client/panel/Composer.tsx:16-22,37-51,98-107`） | **需自研（已有，保留）** | 无；不建议迁 dsh trigger | 保留（不排期） |
| D3 | 输入/发送 | `/` 斜杠命令菜单与命令执行 | `D/dsh-client-ui-commands/README.md:11-12,28-46`；`D/dsh-client-ui-commands/src/client/index.ts:23-29,58`；`D/dsh-client-ui-input-trigger/README.md:28` | 否（服务/内部） | 缺失：Composer 只有 Enter/Cmd+Enter 提交文本（`B/client/panel/Composer.tsx:60-68,84-96`） | **需自研** | 需房间命令表/注册与 host 命令；房间命令集目前只有 `B/shared/protocol/commands.ts:177-184` 所列 | 二批 |
| D4 | 输入/发送 | 发送 / 停止 / Queue / Steer 与键位（Enter、Cmd/Ctrl+Enter、Esc Esc） | `CV/README.md:149,155,159-167`；`CV/skeleton/InputBar.tsx:48,379-396`；`CV/queue/QueueDock.tsx:31,103,111`；`CV/input/submission-policy.ts:27-38` | 否（内部） | 部分：有 Send（`B/client/panel/Composer.tsx:60-72,92-96`）；没有 Stop、Queue/Steer 选择；房间无 turn.cancel 命令：`B/shared/protocol/commands.ts:177-184`、`B/host/turns/index.ts:102-104` 只有 cancelRoom/cancelBot | **需自研** | 需 per-turn cancel/steer/queue 语义（host turns + commands + UI）；房间已有 per-room 用户队列/每 bot FIFO，可复用队列层 | 二批 |
| D5 | 输入/发送 | 队列 Dock（未发送消息预览 / 编辑 / 删除 / Steer） | `CV/README.md:145,159-161`；`CV/queue/QueueDock.tsx:31-111`；`P/index.ts:38`（InlineEditor） | 否（内部；InlineEditor 直接可用） | 缺失：房间队列是后端限流/执行器概念，无 UI；无队列编辑/取消命令（`B/shared/protocol/commands.ts:177-184`） | **需自研** | 需 host 队列查询/编辑/删除/steer API；当前无；InlineEditor 可复用 | 二批 |
| D6 | 输入/发送 | 失败后 Continue generating / 自动重试链 / 手动重试 | `CV/README.md:89-93`；`D/dsh-client-ui-chat/README.md:66`；`CH/chat/MessageItem.tsx:74-185` | 否（内部） | 部分：房间有失败/超时系统帖 + 重试按钮（`B/client/stream/Stream.tsx:60-62,145-153`；`B/shared/protocol/commands.ts:112`）；无自动重试链 | **需自研（已有基础）** | 房间 `Turn.attempts` 已有（`B/shared/domain/types.ts:197`），可扩展自动重试；需要 backend 重试事件与页面展示 | 三批 |
| D7 | 输入/发送 | 提示词历史回溯（↑ / ↓ 召回已发送 prompt） | `CV/README.md:97` | 否（内部 input） | 缺失：Composer 只保存当前 draft（`B/client/panel/Composer.tsx:26-27`） | **需自研** | 纯客户端；可用房间已加载的 human posts 构造历史 | 三批 |
| D8 | 输入/发送 | 模型选择器（/model 弹窗与 composer model seat） | `D/dsh-client-ui-model-selection/README.md:14`（同包 `packages.md` 描述：provider-grouped 目录） | 否（插件内部） | 缺失/不适用：房间产品决策是 bot 只绑 agent、不预设模型（`B/docs/arch/001-architecture.md:236,275`） | **需自研（暂缓）** | 无 model catalog/会话模型状态；且与房间「不选模型」决策冲突 | 暂缓 |
| D9 | 输入/发送 | 权限 chip / Plan chip（composer 座位上的模式切换） | `D/dsh-client-ui-plan/README.md:28-38`；`D/dsh-client-ui-plan/src/client/PlanModeControl.tsx:11-19`；`D/dsh-client-ui-permission-presets/README.md:12,28` | 否（插件内部） | 部分：房间权限设置在 BotEditor/成员设置（`B/client/panel/PermissionFields.tsx:2-3,16`；`B/shared/protocol/enums.ts:83-92`）；无 composer chip；无 Plan 模式 | **需自研** | 权限数据已有可复用；Plan 需要 host plan 状态/事件/存储（暂无） | 三批（Plan 暂缓） |
| E1 | 交互/消息操作 | 消息操作条：复制 / 分支 Fork / 插件动作槽 | `CH/chat/MessageIconActions.tsx:13-38,45-80`；`CH/chat/TurnTailNodeView.tsx:32-43,65-75`；`CH/chat/MessageItem.tsx:279-295`；`D/dsh-client-ui-chat/README.md:110-111,144` | 否（内部组件；`useClipboardCopy` 在 P 可直导 `P/index.ts:87-88`） | 部分：bot 消息只有引用按钮（`B/client/stream/Stream.tsx:131-139`），失败有重试（`:145-153`）；无复制/分支/fork | **需自研** | Fork 需要房间/会话分支模型与 host API（无）；复制可先用 P 的 clipboard hook | 三批 |
| E2 | 交互/消息操作 | 点赞 / 点踩消息反馈（+ 反馈对话框） | `D/dsh-client-ui-message-feedback/README.md:11-12,28-34`；`D/dsh-client-ui-message-feedback/src/client/index.ts:31-39,60-68`；`MessageFeedbackActions.tsx:26` | 否（内部，绑定 feedback Remote） | 缺失 | **需自研** | 需新增 feedback 数据模型/HTTP 命令或本地文件；房间无此协议（`B/shared/protocol/commands.ts:177-184`） | 暂缓 |
| E3 | 交互/消息操作 | 朗读消息（Read aloud） | `D/dsh-client-ui-read-aloud/README.md:11-12,28`；`D/dsh-client-ui-read-aloud/src/client/ReadControl.tsx:11-29` | 否（插件内部，依赖 readAloud Remote） | 缺失 | **需自研** | 需 TTS 服务/remote；房间无 | 暂缓 |
| E4 | 交互/消息操作 | 引用预览（QuotePreview、悬停预览）与划词引用 | `P/index.ts:143-145`；`P/QuotePreview.tsx:40-47`；`D/dsh-client-ui-chat/README.md:215-219`；`CV/README.md:68-70` | 部分是：QuotePreview/formatQuoteText 可直导（P）；划词引用/消息引用插件内部 | 部分：房间有整条 bot 消息引用、引用条、引用块（`B/client/stream/Stream.tsx:131-139,164-179`；`B/client/panel/Composer.tsx:76-83`）；无划词引用/悬停预览 | **需适配** | 房间已有 excerpt 可喂 QuotePreview；划词引用需新交互/字段（ReplyRef 可扩展）；无 host 缺口 | 三批 |
| E5 | 交互/消息操作 | 右键上下文菜单（文件/链接/图片/节点） | `D/dsh-client-ui-context-menu/README.md:11-12,28-36`；`D/dsh-client-ui-context-menu/src/client/index.ts:22-24,52-54`；`D/dsh-client-ui-chat/README.md:219` | 否（服务 `contextMenus` + 类型；展示组件内部） | 缺失：房间无 contextmenu 集成（`B/client/` 没有 contextMenus 注入） | **需适配** | 需注入 `contextMenus` 服务并注册动作/目标；文件目标需要路径解析；与 Session 无关的部分可自研 | 三批 |
| E6 | 交互/消息操作 | 通用交互小件：Tooltip / Toast / HoverCard / ShortcutKeys / StateDot / TextShimmer / InspectButton / ConnectionIndicator / InlineEditor / ZoomControls | `P/index.ts:8-9,12-13,17-18,21-22,38,46-49,56-57,76-79,87-88,100-107`；`D/dsh-client-ui-primitives/README.md:48-89,143` | 是（P） | 部分：房间自写了 toast / 连接 banner / 思考中省略号（`B/client/panel/toast.tsx`；`B/client/shell/Shell.tsx:122,199-215`；`B/client/stream/Stream.tsx:82-88`）；缺 Tooltip/HoverCard/ShortcutKeys/StateDot/TextShimmer/InspectButton/ZoomControls/InlineEditor | **直接复用** | 无（组件本地 props）；连接/状态数据已在 store（`B/client/panel/Composer.tsx:31` 等） | 一批 |
| F1 | 外观 | 主题令牌 / 浅-深-系统主题 / 字体字号设置 | `D/dsh-client-ui-theme/README.md:11-12,28-42`；`D/dsh-client-ui-theme/src/client/index.ts:38-45`；`P/MarkdownText.module.css:5-14` | 否（theme 是插件 + 全局 `--dsw-*` 令牌；token 可直接读） | 部分：调研时房间硬编码暗色、无 `--dsw` 引用（**第一批已做全局 `--dsw-*` 令牌映射，约 60 处，`styles.css` `.br-root`**）；浅-深-系统主题跟随仍未做（无 `prefers-color-scheme`） | **需适配** | 无 host；需把房间 CSS 映射到 `--dsw-*` 或至少给 Markdown 容器做作用域映射 | 一批做了全量令牌映射（原计划只做 A1 的容器）；主题跟随留二批 |
| F2 | 外观 | 品牌图形 / 产品图标 | `P/index.ts:58-60,87-89,135`；`D/dsh-client-ui-primitives/README.md:87-91` | 是（P） | 部分：房间自写头像/图标与少量符号，无品牌图形 | **直接复用** | 无 | 三批 |
| F3 | 外观 | 响应式 / 移动端焦点与布局策略 | `CV/README.md:79,83,95`；`P/index.ts:51`（isMobileDevice/focus helpers）；`D/dsh-client-ui-primitives/README.md:32,143` | 否（ui-responsive 通过 slot 标准 props 提供；只有 helper 可直导） | 缺失：房间固定三栏（`B/client/styles.css:44-49`），无 `@media` 规则（grep 无） | **需自研** | 无 host；前端 CSS/交互改造 | 暂缓 |
| F4 | 外观 | 已发送用户文本的密钥遮罩（key/token/password） | `D/dsh-client-ui-secret-mask/README.md:11-12,28-50`；`D/dsh-client-ui-secret-mask/src/client/index.ts:17-27`；`SecretText.tsx:48` | 否（插件内部，user-text 规则） | 缺失 | **需自研** | 前端识别/显示即可；扫描规则不导出，需要自写或请 dsh 暴露 | 暂缓 |
| G1 | 审批/权限 | 工具审批卡 / 审批面板（allow / reject / 记忆选择、关联工具详情） | `D/dsh-client-ui-approval/README.md:9-11,21-25`；`ApprovalPanel.tsx:9`；`ApprovalCard.tsx:14`；`index.ts:16-27,79` | 否（内部） | 已有自写审批卡：allow/reject/总是允许（`B/client/cards/Cards.tsx:21-59`）；worker 审批嵌进度卡（`:150-160`） | **需适配** | 审批数据已有（Card.approval：callId/toolName/reason，`B/shared/domain/types.ts:95-98`）；借 P 的 Button/PermissionIcon/Tooltip/Checkbox 统一视觉，可增加键盘/警告（G2） | 一批 |
| G2 | 审批/权限 | 审批键位（Enter/Esc）、警告提示、记住选择等交互细节 | `D/dsh-client-ui-approval/README.md:21-25` | 否（内部） | 部分：有「总是允许」checkbox（`B/client/cards/Cards.tsx:55`）；无 Enter/Esc 审批键位、无 warning 卡 | **需自研** | 审批 resolver/allowlist 已有（`B/shared/protocol/commands.ts:162-166`；`B/host/approval`）；warning 文案需产品提供 | 二批 |
| G3 | 审批/权限 | 权限模式图标（只读/工作区写/完全访问/自动审查） | `P/index.ts:61-66`；`D/dsh-client-ui-primitives/README.md:88` | 是（P） | 未使用；房间权限模式是 Claude Code 风格 `default/acceptEdits/plan/dontAsk/auto/bypassPermissions`（`B/shared/protocol/enums.ts:83-92`），与 dsh 的权限模式语义不同 | **需适配** | 图标可直导，但需先做语义映射（或仅作装饰）；属于产品/映射决定，无 host 数据缺口 | 一批（映射后） |
| G4 | 审批/权限 | 权限预设（会话级 Read Only / Workspace Write / Full access、`/permission` 选择） | `D/dsh-client-ui-permission-presets/README.md:12,28` | 否（插件内部） | 部分：房间有 room/bot 三级权限设置与 allow rules（`B/client/panel/PermissionFields.tsx:2-3,16`；`B/shared/protocol/commands.ts:92-101`），无 `/permission` / composer 选择器 | **需自研** | 权限语义不同：room 的 AgentPermissionSettings vs dsh sandbox presets；需要映射/产品决定；无 host 新数据 | 暂缓 |
| G5 | 审批/权限 | 提问卡 / 问答流程（选项、推荐、多选、详情、跳过、自定义、倒计时、已答回看） | `D/dsh-client-ui-user-questions/README.md:11-12,28-48`；`QuestionComposer.tsx:47,249`；`index.ts:35-38,56,370` | 否（内部，绑定 userQuestions Remote） | 已有基础：房间问题卡支持单选/多选/描述/head/提交/拒绝（`B/client/cards/Cards.tsx:65-127`；`B/shared/domain/types.ts:100-109`）；无倒计时/自定义答案/跳过/已答卡回看 | **需自研（已有基础）** | 房间问题数据已有（`Question`、`question-answer`：`B/shared/protocol/commands.ts:245-247`）；扩展字段/交互即可，需 host 存新字段（如倒计时非必须） | 三批 |
| G6 | 审批/权限 | Plan 审阅卡 / Plan 模式（/plan、计划预览、Approve/Request changes） | `D/dsh-client-ui-plan/README.md:11-12,28-46`；`PlanModeControl.tsx:11-19`；`D/dsh-client-ui-user-questions/src/client/PlanReviewPanel.tsx:9,29`；`PlanCard.tsx:43` | 否（内部） | 缺失：房间无 plan 模式/计划卡 | **需自研** | 需 host plan 模式状态/事件/存储；房间无 plan 概念；建议暂缓 | 暂缓 |
| H1 | 会话周边 | 子代理目录 / 父子会话导航 / 续跑 | `D/dsh-client-ui-subagent/README.md:11-12,28` | 否（插件内部） | 房间有 worker/dispatch 进度卡与工单（`B/client/cards/Cards.tsx:132-160`），无子代理树/父子导航 | **需自研** | 需要 subagent 树/会话数据；房间 dispatch 语义不同 | 暂缓 |
| H2 | 会话周边 | 目标（Goal）栏：编辑/暂停/恢复/清除 | `D/dsh-client-ui-goal/README.md:11-12,28` | 否（插件内部） | 房间用工单（ItemsTab）表达待办（`B/client/tabs/ItemsTab.tsx:1-10`），无目标模型 | **需自研** | 需 goal 状态/命令；与房间工单概念重叠，需产品定 | 暂缓 |
| H3 | 会话周边 | 后台任务（Jobs）面板：进度、可展开输出、已结束列表 | `D/dsh-client-ui-jobs/README.md:11-12,28` | 否（插件内部） | 房间有 worker 进度卡/取消（`B/client/cards/Cards.tsx:132-160`；`B/shared/protocol/commands.ts:172-175`），无后台任务 registry/输出面板 | **需自研** | 需要 host 后台任务存储/输出流；当前 dispatch 记录较简单 | 暂缓 |
| H4 | 会话周边 | 团队任务板（Agent Teams 共享任务 DAG） | `D/dsh-client-ui-agent-team/README.md:11-12,28` | 否（插件内部） | 缺失；房间工单/worker 卡不等同 agent team board | **需自研** | 需要 team 任务 DAG/成员关系数据；host 无 | 暂缓 |
| H5 | 会话周边 | Trajectory 轨迹视图 / 时间线 / 记录检查器 | `D/dsh-client-ui-trajectory/README.md:11-12,28` | 否（插件内部） | 缺失；房间只有消息流与简单 turn 状态 | **需自研** | 需要 Session event ledger/工具/时间数据；房间 posts 不含这些 | 暂缓 |
| I1 | 滚动/导航 | 自动跟随、回到底部按钮、滚动锚点/阅读位置 | `D/dsh-client-ui-chat/README.md:160-181,185-207`；`CH/chat/use-chat-scroll.ts:12,50`；`use-scroll-follow.ts:5-22,179`；`use-chat-reading.ts:11-27,269`；`use-chat-navigation.ts:12-31,300` | 否（ui-chat 内部） | 部分：房间只在新帖时 `scrollIntoView`（`B/client/stream/Stream.tsx:53-58`），无「回到底部」按钮/读者手势判定/锚点保持 | **需自研（已有基础）** | 无 host；纯前端滚动状态机 | 二批 |
| I2 | 滚动/导航 | 加载更早历史（自动预取、按钮状态、保持阅读位置） | `D/dsh-client-ui-chat/README.md:163-165,207`；`CH/chat/use-chat-navigation.ts:12-31,300`；`use-chat-viewport.ts`（文件） | 否（内部） | 部分：房间有「加载更早的消息」按钮（`B/client/stream/Stream.tsx:64-68,73`）与 `store.loadOlder`；无自动预取/位置补偿 | **需自研（已有基础）** | 房间已有分页/seq API；主要是前端增强 | 三批 |
| I3 | 滚动/导航 | Turns 导航 / 轮次轨道（turn rail、当前轮预览与跳转） | `D/dsh-client-ui-chat/README.md:192-194,242-243`；`CH/chat/TurnNavigator.tsx:22,300`；`turn-rail-items.ts` | 否（内部） | 缺失；房间无轮次轨道；`Post.turnOpId`/`turns` 已有少量关联（`B/shared/domain/types.ts:178`、`B/client/store`） | **需自研** | 需要完整 turn/step 位置或 turn outline；房间可从 posts/turns 推导，但缺口在历史完整性与数据来源 | 暂缓 |

**合计：51 项。直接复用 5；需适配 10；需自研 36。**

## 3. 分类计数与解读

| 类别 | 项数 | 直接复用 | 需适配 | 需自研 |
|---|---|---|---|---|
| 正文渲染 | 4 | 1 | 3 | 0 |
| 过程/工具 | 9 | 1 | 1 | 7 |
| 附件/引用 | 5 | 1 | 1 | 3 |
| 输入/发送 | 9 | 0 | 0 | 9 |
| 交互/消息操作 | 6 | 1 | 2 | 3 |
| 外观 | 4 | 1 | 1 | 2 |
| 审批/权限 | 6 | 0 | 2 | 4 |
| 会话周边 | 5 | 0 | 0 | 5 |
| 滚动/导航 | 3 | 0 | 0 | 3 |
| **合计** | **51** | **5** | **10** | **36** |

**解读**：

1. **可快速拿到的只有「展示类」**：正文渲染（Markdown/代码/数学/JSON）、通用交互小件、用户气泡、品牌图标、权限图标。其中只有 A1/A2/A4/C3/E4/E5/F1/G1/G3 需要适配（provider/主题/数据形状/语义映射）。真正无脑 import 的是 A3、B9、C4、E6、F2 五个。
2. **「会话功能」的大头在输入与状态机**：停止、队列、Steer、编辑队列、提示词历史、模型/权限/Plan、审批键位、问答高级交互等 36 项自研里，大部分是**依赖 Session Controller 的状态与命令**，房间已经有自己的 turns/commands/SSE，不能直接嫁接。应按房间自己的模型重写，primitives 只做皮。
3. **最大的结构性缺口是 host 数据契约**：过程块/工具/推理/用量/交付物（B1-B8）与附件（C1-C2）都需要先改 `shared/domain/types.ts`、`shared/protocol/commands.ts`、`host/ports.ts`、`host/posts/`、`host/turns/`、`host/backends/`、`host/api/routes.ts`。没有这些，先做 UI 只能得到永远空的占位。
4. **不要用 dsh 的 ChatView 整窗**：`ui-chat` 的组件绑定 Session 的 conversation slots/store，房间不是 Session target；复制外壳代码会引入整套 Session 依赖。

## 4. 建议批次

### 4.1 第一批（现在就能做，纯前端，建议先做）

| 顺序 | 项 | 涉及文件 | 预计规模 | 结果（2026-12-17） |
|---|---|---|---|---|
| 1 | **A1 正文 Markdown（方案 A）**：`MarkdownText` + `MarkdownDelegateProvider` + labels；含代码高亮/数学/代码卡片按钮；F1 先只做 Markdown 容器的 `--dsw-*` 令牌映射 | `B/client/stream/Stream.tsx`、新建 `B/client/stream/RoomMarkdown.tsx`、`B/client/locale.ts`、`B/client/styles.css`、`B/package.json`（仅新增 devDependency） | 约 150–250 行（与 006 一致） | ✅；F1 的全量 `--dsw-*` 映射随一批做完（原计划只做 Markdown 容器），见 006 §8 |
| 2 | **A3 用户消息气泡 + 纯文本分段**：用 `UserMessageBubble`/`UserTextRun` 替换自写气泡样式，保持 dsh 会话的「用户纯文本、bot Markdown」语义 | `B/client/stream/Stream.tsx`、`B/client/styles.css` | 20–40 行 | ✅ `UserTextRun` + `UserMessageBubble`，`renderRich` 移除 |
| 3 | **E6 通用交互小件**：先接 `Tooltip`/`Toast`/`ConnectionIndicator`/`StateDot`/`TextShimmer`/`HoverCard`；连接 banner 已有状态可替换；`InlineEditor` 留给后续队列 | `B/client/panel/toast.tsx`、`B/client/shell/Shell.tsx`、`B/client/stream/Stream.tsx`、`B/client/styles.css` | 100–150 行 | ✅ `Tooltip` / `Toast` / `ConnectionIndicator` / `StateDot` / `TextShimmer` / `HoverCard` 都在用 |
| 4 | **G1 审批卡视觉统一 + G3 权限图标映射**：用 P 的 Button/Tooltip/PermissionIcon 统一审批卡的按钮与图标；权限图标先做语义映射或仅作图标使用 | `B/client/cards/Cards.tsx`、`B/client/styles.css`、`B/client/panel/PermissionFields.tsx`（若用于设置行） | 40–80 行 | 半：G3 ✅（primitives 的 `Permission*Regular` 图标 + 语义映射 `permissionIconKindOf`，6f66b97）；G1 只把卡片按钮换成 primitives `Button`，审批卡整体视觉统一未做 |

第一批合计约 **310–520 行**，**不改 host/协议、不改 dsh**。F1 的全量主题改造不在第一批（见下）——**实际结果**：令牌映射随一批做完了，主题跟随（浅 / 深 / 跟随系统）仍未做。

### 4.2 第二批（价值高，但需先补数据/协议）

| 项 | 前置 | 涉及文件（房间侧） | 预计规模 |
|---|---|---|---|
| **B1/B2 工具调用 + 过程块**、**B3 推理段**、**B5 失败/重试行** | 先扩 `TurnOutput`/`BackendSink`/`posts`/`turn-finished` 的结构化事件；三后端（dsh-agent、cli-acp、claude-stream-json）都产出；再拼 P 的块渲染器 | `B/host/ports.ts`、`B/shared/domain/types.ts`、`B/shared/protocol/commands.ts`、`B/shared/protocol/dto.ts`、`B/host/turns/index.ts`、`B/host/posts/index.ts`、`B/host/backends/*`、`B/client/stream/Stream.tsx` | 大（预计 1000+ 行，需单独设计 008） |
| **C1/C2/A4 附件与图片** | 先加 host 上传路由 + 存储 + `Post` 附件字段 + turn body/catch-up 携带；客户端接 DropZone/Composer/MessageImages | `B/host/api/routes.ts`、`B/host/app/index.ts`、`B/host/storage/`、`B/shared/domain/types.ts`、`B/client/panel/Composer.tsx`、`B/client/stream/Stream.tsx` | 大（预计 800+ 行） |
| **D3 斜杠命令、D4 Stop/Queue/Steer、D5 QueueDock、C5 @ 文件引用** | 房间命令表 + 队列查询/编辑/cancel/steer 命令 + 引用解析（可在 host 侧校验路径） | `B/shared/protocol/commands.ts`、`B/host/api/service.ts`、`B/host/turns/index.ts`、`B/client/panel/Composer.tsx`、`B/client/locale.ts`、新队列组件 | 中到大（500–900 行） |
| **G2 审批键位/警告、I1 自动跟随/回到底部** | 无 host 依赖（审批已有 resolver；滚动是前端） | `B/client/cards/Cards.tsx`、`B/client/stream/Stream.tsx`、`B/client/styles.css` | 100–200 行 |
| **E4 QuotePreview、E5 右键菜单** | 接 `contextMenus` 服务；QuotePreview 用现有 excerpt；需注册动作 | `B/client/stream/Stream.tsx`、`B/client/panel/Composer.tsx`、`B/client/index.tsx`（inject 扩展） | 100–200 行 |

### 4.3 第三批 / 暂缓

- **三批（有余力再做）**：B4 过程折叠、B5 细节、B9 详情文档、C3 原图拖出、C4 引用芯片（依赖 C5 数据）、D1 富文本编辑器、D6 自动重试增强、D7 提示词历史、D9 权限 chip（Plan 部分暂缓）、E1 消息操作条/复制/分支、E2 反馈、E3 朗读、F2 品牌图标、G5 问答高级交互、I2 加载更早位置保持。
- **暂缓（价值/风险不匹配，或与房间产品模型冲突）**：B6 会话专属行、B7 token/统计、B8 交付卡、D8 模型选择器（房间明确不预设模型：`B/docs/arch/001-architecture.md:236,275`）、F3 移动端、F4 密钥遮罩、G4 权限预设、G6 Plan、H1 子代理、H2 目标、H3 后台任务、H4 团队任务板、H5 Trajectory、I3 Turn 导航。

## 5. 易误解点（回答 ccb 的「停止/重试/编辑」等）

- 清空点之前触发的回合**不可重试**（设计 004 F13，2026-12-16）：失败帖上没有「重试」/「重试交接」按钮，主机对 `turn.retry` / `handoff.retry` 答 `invalidRequest`；#2（2026-12-25）之后系统通知帖按 `triggerSeq` 判，与主机同口径。

| 说法 | 事实与证据 |
|---|---|
| 「编辑消息」 | dsh **已发送的持久消息没有编辑动作**：消息动作条只有复制与 Fork/分支（`CH/chat/MessageIconActions.tsx:1-2,60-80`；`CH/chat/TurnTailNodeView.tsx:32-43,65-75`）。可编辑的是**尚未发送的队列消息**（`CV/README.md:145` 的 QueueDock + InlineEditor）和输入草稿。房间若要「编辑已发送消息」，是自研新语义（会改 posts 的 append-only 不变式，`B/shared/domain/types.ts:165` 的「After it is written only card may change」）。 |
| 「停止」 | dsh 有 Stop 按钮 + 双击 Esc（`CV/README.md:161,167`）；房间只有 worker dispatch 可取消（`B/shared/protocol/commands.ts:167-175`），**没有 per-turn cancel**（`B/host/turns/index.ts:102-104` 只有 cancelRoom/cancelBot）。 |
| 「重试」 | dsh 有自动重试链（`CH/README.md:66`、`CH/chat/MessageItem.tsx:74-185`）和 Continue generating（`CV/README.md:89-93`）；房间目前只有失败回合的手动重试按钮（`B/client/stream/Stream.tsx:145-153`；`B/shared/protocol/commands.ts:112`）。 |
| 「@ 提及」 | 房间的 @ 是**成员**与唤醒受众（`B/client/panel/Composer.tsx:16-22,37-51`），不是 dsh 的 @file/@session（C5，缺失）。两者不要混。 |
| 「用户消息也渲染 Markdown」 | dsh 用户消息是 `UserMessageBubble` 纯文本（`D/dsh-client-ui-chat/src/client/chat/UserContent.tsx:4,47-52`；`D/dsh-client-ui-primitives/README.md:83-84`）；只有助手正文走 MarkdownText。房间如果连人消息也渲染 Markdown，是偏离 dsh 的选择（006 §4.3 已标注）。 |
| 「审批图标可以直接用」 | `PermissionIcon*` 是 dsh 的权限模式图标（只读/工作区写/全访问/自动审查），房间权限模式是 Claude Code 风格（`B/shared/protocol/enums.ts:83-92`）；直接套用会语义错位，需映射或仅作装饰（G3）。 |
| 「ui-renderer 有 Markdown」 | 没有；Markdown 在 `ui-primitives`（见 006 §1）。 |

## 6. 未验证 / 已知限制

- 未在本机验证每项的浏览器实际渲染（只读源码/README/类型）；本阶段按指示不改代码、不装依赖。
- `D/dsh-client-ui-primitives/README.md:12` 等 README 描述与 0.3.0-rc.2 源码在本次阅读范围内一致；`ui-chat` / `ui-conversation` 的 Slot 设计细节以 0.3.0-rc.2 为准，旧版本（引擎下限 0.2.2-rc.3）未验证。
- 没有为房间估算每个二批项的工作量到人日；表内规模是文件级粗估。
- 「会话周边」5 项不是聊天流本体，但属于会话窗口的周边面板；若人类只要聊天流，可忽略 H 类，总数按 46 计（直接 5 / 需适配 10 / 需自研 31）。*（注：H 类之前已计入 51；此句仅说明可拆分口径。）*

## 7. 证据索引（按用途）

- DSH 版本与基线：`D/dsh/package.json:2-4`；`D/dsh-client-modules/README.md:63`；`D/dsh-client-ui-primitives/README.md:12,36,38,43,80,83-84,125-129,143`；`P/index.ts:1-150`（导出清单）。
- 正文渲染：`CH/chat/AssistantMarkdown.tsx:5,62-64,85-109`；`CH/chat/UserContent.tsx:4,47-52`；`CH/chat/MessageIconActions.tsx:13-38,45-80`；`CH/chat/TurnTailNodeView.tsx:32-43,65-75`；`CH/chat/ReasoningRow.tsx:49`；`CH/chat/ReasoningContent.tsx:14,24`；`CH/chat/TurnUsagePanel.tsx:12-31`；`CH/chat/StatsPills.tsx:53-125,251`；`CH/chat/use-chat-scroll.ts:12,50`；`CH/chat/use-chat-reading.ts:11-27,269`；`CH/chat/use-chat-navigation.ts:12-31,300`；`CH/chat/use-scroll-follow.ts:5-22,179`；`CH/chat/TurnNavigator.tsx:22,300`。
- 系统行/折叠/渲染契约：`D/dsh-client-ui-chat/README.md:59-77,105-125,129-144,160-219,242-243`；`CH/chat/MessageItem.tsx:74-185,279-295,333-352,369-398`；`CH/chat/TurnProcessNodeView.tsx:10`；`CH/chat/TurnProcessNodeView` 源文件与 `use-process-scroll.ts:19`。
- 输入/发送：`D/dsh-client-ui-conversation/README.md:79,89-111,143-167,175-225`；`CV/queue/QueueDock.tsx:31-111`；`CV/skeleton/InputBar.tsx:48,379-396`；`CV/input/editor/DraftEditor.tsx:14,38`；`CV/input/file-intake.ts:21,41`；`CV/input/submission-policy.ts:27-38`；`CV/skeleton/ContextMeter.tsx:49-57`；`CV/skeleton/TodoPanel.tsx:16,65,103,106,112`；`D/dsh-client-ui-input-trigger/README.md:11-12,28-34`；`D/dsh-client-ui-commands/README.md:11-12,28-46`；`D/dsh-client-ui-reference/README.md:11-12,28-46`。
- 附件/审批/问答/交互：`D/dsh-client-ui-attachment/README.md:11-12,30-48`；`D/dsh-client-ui-attachment/src/client/ComposerAttachments.tsx:24,133`；`MessageImages.tsx:15,28`；`drop-events.ts:33`；`D/dsh-client-ui-approval/README.md:9-11,21-25`；`D/dsh-client-ui-approval/src/client/ApprovalPanel.tsx:9`；`ApprovalCard.tsx:14`；`D/dsh-client-ui-user-questions/README.md:11-12,28-48`；`D/dsh-client-ui-user-questions/src/client/QuestionComposer.tsx:47,249`；`D/dsh-client-ui-plan/README.md:11-12,28-46`；`D/dsh-client-ui-context-menu/README.md:11-12,28-36`；`D/dsh-client-ui-secret-mask/README.md:11-12,28-50`；`D/dsh-client-ui-message-feedback/README.md:11-12,28-34`；`D/dsh-client-ui-read-aloud/README.md:11-12,28`；`D/dsh-client-ui-theme/README.md:11-12,28-42`。
- 会话周边：`D/dsh-client-ui-subagent/README.md:11-12`；`D/dsh-client-ui-goal/README.md:11-12`；`D/dsh-client-ui-jobs/README.md:11-12`；`D/dsh-client-ui-agent-team/README.md:11-12`；`D/dsh-client-ui-trajectory/README.md:11-12`。
- 房间现状：`B/client/stream/Stream.tsx:24-38,53-73,82-88,121-153,164-179,182-216,225-255`；`B/client/styles.css:3-26,44-49,183-191,248,287`；`B/client/panel/Composer.tsx:16-22,26-27,37-51,60-72,74-109`；`B/client/panel/PermissionFields.tsx:2-3,16`；`B/client/cards/Cards.tsx:21-59,65-127,132-160`；`B/client/editor/BotEditor.tsx:116-127`；`B/client/shell/Shell.tsx:122,199-215`；`B/client/tabs/ItemsTab.tsx:1-10`；`B/server/...`（无）；`B/host/api/routes.ts:2,153-155`；`B/host/ports.ts:71-76,87-95`；`B/host/turns/index.ts:102-104`；`B/shared/domain/types.ts:83-183,191-205`；`B/shared/protocol/commands.ts:58-63,92-113,162-184,214-217,233-247`；`B/shared/protocol/enums.ts:83-92`；`B/docs/arch/001-architecture.md:236,275`。
