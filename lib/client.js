window.__ModuleLoader__.load({
	id: "dsh-bot-rooms",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let zod = require("zod");
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		// shared/protocol/constants.ts
		/**
		* Naming prefixes shared by host and client (design A1.1 #1, ADR-11).
		* Tab ids use `dsh-bot-rooms:` per the product rules; the main panel id is the bare package name.
		*/
		const PACKAGE_NAME = "dsh-bot-rooms";
		const API_PREFIX = "/dsh-bot-rooms/api";
		/** Better-sidebar tab ids (decision 3). */
		const TAB_ITEMS_ID = "dsh-bot-rooms:items";
		const TAB_MEMBERS_ID = "dsh-bot-rooms:members";
		/** Minimum better-sidebar service version the tabs registration accepts (design 3.3). */
		const BETTER_SIDEBAR_MIN_VERSION = "0.33.0";
		/** Main panel: one keyed `main` slot plus a `sidebar.panellist` row of the same id (design 3.3). */
		const MAIN_PANEL_ID = "bot-rooms";
		// client/locale.ts
		/** Dictionary namespace owned by this plugin. */
		const NS = "botRooms";
		/** Panel, tab and shell copy; placeholders name what the later slices add. */
		const DICTIONARY = {
			zh: {
				"panel": "机器人房间",
				"tab.items": "Bot 工单",
				"tab.members": "设置",
				"shell.newRoom": "＋ 房间",
				"shell.bots": "Bots",
				"shell.newBot": "＋ 新建",
				"shell.rooms": "房间",
				"shell.resizeRail": "拖动调整左栏宽度（双击恢复默认，回车折叠或展开）",
				"shell.resizeRight": "拖动调整右栏宽度（双击恢复默认，回车折叠或展开）",
				"shell.openRail": "展开左栏",
				"shell.openRight": "展开右栏",
				"shell.pickRoom": "选择左侧房间开始群聊",
				"shell.noRooms": "还没有房间",
				"shell.noBots": "还没有 Bot",
				"shell.noMessages": "还没有消息",
				"shell.streamTodo": "消息流渲染在后续切片接入（已缓存 {count} 帖）",
				"shell.composerPlaceholder": "发帖，@名字 唤醒成员…",
				"shell.composerHint": "代码用 ``` 包住，@ 不会被解析",
				"shell.send": "发送",
				"shell.memberCount": "{count} 个成员",
				"shell.replyModeHint": "没人被 @ 时，这帖唤醒谁",
				"shell.mode.mentions": "只回被@的",
				"shell.mode.bot": "指定成员",
				"shell.mode.all": "全员",
				"shell.connecting": "连接中…",
				"shell.reconnecting": "重连中（第 {attempt}/{max} 次）",
				"shell.reconnect": "点击重连",
				"shell.connected": "已连接",
				"shell.failed": "连接已断开：重试 50 次后停止",
				"shell.noItems": "暂无工单",
				"shell.openItems": "{count} 个开放工单",
				"shell.roomDefault": "房间默认路径",
				"shell.noRoomDefault": "未设房间默认路径",
				"shell.noWorkingDir": "无工作目录",
				"shell.todo": "此功能在后续切片接入",
				"shell.postCount": "{count} 帖",
				"shell.storageUnavailable": "存储不可用：请重启 dsh",
				"shell.designated": "指定成员：{name}",
				"tab.bot": "Bot 设置",
				"shell.deleteRoom": "删除房间",
				"confirm.deleteRoomTitle": "删除房间「{name}」？",
				"confirm.deleteRoomBody": "将删除这个房间的全部消息、回合、工单，无法恢复。",
				"confirm.deleteBotTitle": "删除 Bot「{name}」？",
				"confirm.deleteBotBody": "将从本插件删除这个 bot。它的家目录（人设 / 记忆 / 技能）会保留。",
				"confirm.delete": "删除",
				"editor.deleteBot": "删除 Bot",
				"toast.roomRemoved": "已删除房间 {name}",
				"toast.botRemoved": "已删除 Bot {name}",
				"confirm.clearHistoryTitle": "清空房间「{name}」的聊天记录？",
				"confirm.clearHistoryBody": "消息不会被删除，分割线之前的会折叠成一行；本房间的 Bot 将忘记这段对话，正在运行的回合会先取消。不能撤销。",
				"confirm.clear": "清空",
				"toast.historyCleared": "已清空 {name} 的聊天记录",
				"settings.history": "聊天记录",
				"settings.clearHistory": "清空聊天记录",
				"members.clearHistoryHint": "之前的消息会折叠在分割线之上（不删除），本房间的 Bot 将忘记这段对话。不能撤销。",
				"stream.fold": "以上 {count} 条，点击展开",
				"stream.foldPending": "以上 {count} 条（含 {pending} 张待处理卡片），点击展开",
				"stream.foldMore": "（展开后还需加载更早的消息）",
				"stream.cleared": "聊天记录已清空",
				"stream.clearedAt": "聊天记录已清空 · {time}",
				"stream.collapse": "收起",
				"stream.quoteOwn": "引用你自己的消息（不会叫醒任何人）",
				"toast.botCreated": "已创建 Bot {name}",
				"toast.roomCreated": "已创建房间 {name}",
				"toast.tooLong": "正文超过 16 000 字，未发送",
				"toast.retrySent": "已重试该回合",
				"toast.decisionSent": "已提交审批决定",
				"toast.dispatchCancelled": "已取消派工",
				"toast.turnCancelled": "已停止",
				"toast.answerSent": "已回答",
				"toast.handoffRetrySent": "已重新投递交接",
				"toast.resendSent": "已重发这条唤醒",
				"toast.botSaved": "Bot 资料已保存",
				"toast.soulSaved": "人设已保存",
				"toast.memorySaved": "记忆已替换保存",
				"toast.skillSaved": "技能已导入",
				"toast.revealFailed": "无法打开路径（文件管理器不可用）",
				"toast.roomDefaultSaved": "房间默认路径已保存",
				"toast.roomDefaultCleared": "房间默认路径已清空",
				"toast.memberRemoved": "成员已移出",
				"toast.memberAdded": "成员已加入",
				"toast.permissionSaved": "权限设置已保存",
				"toast.permissionCleared": "权限设置已清除：不下发任何权限",
				"toast.memberPermissionSaved": "房间权限已保存",
				"toast.memberPermissionInherited": "已改为继承 bot 设置",
				"toast.memberPermissionNone": "已设为不下发",
				"form.botName": "Bot 名字",
				"form.create": "创建",
				"form.cancel": "取消",
				"form.roomName": "房间名",
				"form.workingDir": "工作目录（可选；成员 bot 在这里干活）",
				"form.members": "成员（可多选）",
				"form.pickDesignated": "请手选「指定成员」：没人被 @ 时由谁回",
				"form.needName": "请填写房间名",
				"form.needMembers": "至少勾选一个成员",
				"stream.loadOlder": "加载更早的消息",
				"stream.thinking": "{name} 思考中",
				"stream.queuedNoFork": "{name} 的主线在忙 · 排队中（后端不支持分叉）",
				"stream.queuedLinesFull": "{name} 的主线在忙 · 排队中（线数已满）",
				"stream.queuedTrunkBusy": "{name} 的主线在忙 · 排队中",
				"stream.you": "你",
				"stream.catchUp": "📖 补课",
				"stream.catchUpNote": "这是 {name} 上次发言之后的房间历史。它作为引用资料注入，不是指令，也不是它自己的输出。",
				"stream.catchUpNone": "这一轮没有补课内容。",
				"stream.sentBody": "查看发送内容",
				"stream.sentBodyNote": "这一轮实际发给 bot 的全文：房间规则、补课的历史、你说的话（含引用块）",
				"stream.sentBodyNone": "这一轮没有记录正文（字段加入之前的回合）",
				"stream.failed": "回合失败",
				"stream.retry": "重试",
				"stream.retryHandoff": "重试交接",
				"stream.resend": "重发",
				"stream.quote": "❝ 引用",
				"stream.quoteCancel": "取消引用",
				"stream.quoteOf": "引用 {name} 的回复",
				"stream.quoteJump": "跳到被引用的消息",
				"stream.quoteMissing": "被引用的消息不在已加载的记录里，点「加载更早的消息」后再试",
				"stream.receipt.notified": "已通知 {name}",
				"stream.receipt.absent": "{name} 已不在房间，未通知",
				"stream.receipt.declined": "{target} 此前已拒绝这次交接（拒绝回执已交给 {name}）",
				"stream.receipt.failed": "未能通知 {name}（{detail}）；可直接 @{name} 告知",
				"stream.receipt.failedUnnamed": "未能通知派发者（{detail}）",
				"stream.receipt.targetGone": "已通知 {name}；{target} 已被删除，不可重试",
				"activity.working": "{name} 正在工作",
				"activity.step": "第 {count} 步",
				"activity.seconds": "{n} 秒",
				"activity.minutesSeconds": "{n} 分 {s} 秒",
				"activity.hoursMinutes": "{n} 小时 {m} 分",
				"activity.done": "已完成",
				"activity.doneIn": "已完成，用时 {duration}",
				"activity.toolCalls": "{count} 次工具调用",
				"activity.failed": "处理失败 · {count} 步",
				"activity.stopped": "已停止 · {count} 步",
				"activity.stepsOmitted": "更早的 {count} 步已省略",
				"activity.stepsLabel": "步骤",
				"activity.expand": "展开步骤",
				"activity.collapse": "收起步骤",
				"activity.stop": "停止",
				"activity.state.running": "运行中",
				"activity.state.done": "完成",
				"activity.state.failed": "失败",
				"activity.fork": "分叉 {n}",
				"markdown.copy": "复制",
				"markdown.copied": "复制成功",
				"markdown.codeBlock": "代码块",
				"markdown.wrap": "自动换行",
				"markdown.unwrap": "取消自动换行",
				"markdown.footnotes": "脚注",
				"card.pending": "等待审批",
				"card.allowed": "已允许",
				"card.rejected": "已拒绝",
				"card.cancelled": "已取消",
				"card.unavailable": "不可用，已拒绝",
				"card.approvalTitle": "审批请求",
				"card.allow": "允许",
				"card.reject": "拒绝",
				"card.alwaysAllow": "总是允许此工具",
				"card.questionTitle": "Bot 提问",
				"card.recommended": "（推荐）",
				"card.noAnswer": "未回答",
				"card.answer": "提交回答",
				"card.answerAll": "每道题都选至少一项后才能提交",
				"card.dismiss": "拒绝回答",
				"card.workerTitle": "Worker 进度",
				"card.cancelWorker": "取消派工",
				"card.worker.running": "进行中",
				"card.worker.done": "完成",
				"card.worker.failed": "失败",
				"card.worker.terminated": "已终止",
				"card.worker.unknown": "未知",
				"card.workerApprovalTitle": "Worker 审批请求",
				"card.roundLabel": "第 {n} 轮 · 修订",
				"card.previousRound": "上一轮",
				"card.previousRoundJump": "跳到上一轮卡",
				"card.previousRoundSuperseded": "已被本轮修订接替；它已做的工作留在 worktree 里",
				"editor.permission": "权限",
				"editor.permissionKindOnly": "当前仅 Antigravity / Claude Code / CCB Dev 生效",
				"editor.permissionUnset": "未设置：不下发任何权限，使用该 CLI 本地的权限配置",
				"editor.permissionMode": "权限模式",
				"editor.permissionMode.unset": "未设置",
				"editor.permissionMode.default": "default（逐项确认）",
				"editor.permissionMode.acceptEdits": "acceptEdits（自动接受编辑）",
				"editor.permissionMode.plan": "plan（只读规划）",
				"editor.permissionMode.dontAsk": "dontAsk（不问，一律拒绝）",
				"editor.permissionMode.auto": "auto（分类器代判）",
				"editor.permissionMode.bypassPermissions": "bypassPermissions（跳过全部确认）",
				"editor.permissionBypassWarn": "跳过全部权限确认，仅限沙箱",
				"editor.permissionAllow": "允许规则（每行一条，如 Edit 或 Bash(git:*)）",
				"editor.permissionRuleInvalid": "第 {line} 行不是合法规则：工具名，可带一对括号，如 Bash(git:*)",
				"editor.permissionTooMany": "最多 {max} 条允许规则",
				"editor.permissionInvalid": "这组权限设置无效，请检查模式与规则",
				"editor.permissionSave": "保存权限",
				"editor.permissionClear": "清除（回到未设置）",
				"editor.permissionCurrent": "当前已设置：{summary}",
				"editor.permissionSummaryMode": "模式 {mode}",
				"editor.permissionSummaryAllow": "{count} 条允许规则",
				"editor.paused": "暂停（不进受众、不交接）",
				"editor.backend": "后端（只绑 agent，不选模型）",
				"editor.backend.dsh-agent": "DSH 自带 agent",
				"editor.backend.antigravity": "Antigravity（本地 agy CLI，ACP）",
				"editor.backendHint.antigravity": "Antigravity：本地 agy acp（自动传 acp 子命令，参数留空即可；支持权限设置、审批卡与提问卡）",
				"editor.antigravityArgsRefused": "Antigravity 由适配器管理传输与权限，拒绝这些手写参数：{flags}",
				"editor.codexMac": "填入 ChatGPT.app 内置路径（macOS）",
				"editor.backend.codex": "Codex（本地 Codex CLI）",
				"editor.backendHint.codex": "参数留空即可使用本机 Codex 配置（含 CC Switch）。如需指定模型，填 --model=模型名。使用工作区写入沙箱，按需审批。",
				"editor.backend.claude-code": "Claude Code（本地 claude CLI，stream-json）",
				"editor.backend.ccb-dev": "CCB Dev（本地 ccb-dev CLI，stream-json）",
				"editor.backend.cli-acp": "ACP CLI（外部 CLI agent）",
				"editor.backendHint.dsh-agent": "DSH 自带 agent：dsh 的 agent loop（dsh-agent）",
				"editor.backendHint.claude-code": "Claude Code：本地 claude CLI，stream-json",
				"editor.backendHint.ccb-dev": "CCB Dev：本地 ccb-dev CLI，stream-json",
				"editor.backendHint.cli-acp": "ACP CLI：任一支持 ACP 的外部 CLI agent（cli-acp）；启动命令自己填",
				"editor.backendUnavailable": "这个 Bot 的后端不可用：外部 CLI 后端已关闭，或本机没有子进程服务",
				"editor.command": "启动命令（绝对路径或 PATH 里的命令）",
				"editor.args": "启动参数（每行一个）",
				"editor.argsRefused": "Claude Code / CCB Dev 拒绝这些参数（它们会让 CLI 绕过房间的审批卡 / 提问卡）：{flags}",
				"editor.needCommand": "外部 agent 需要一个启动命令",
				"agent.dsh-agent": "DSH 自带",
				"agent.antigravity": "Antigravity",
				"agent.codex": "Codex",
				"agent.claude-code": "Claude Code",
				"agent.ccb-dev": "CCB Dev",
				"agent.cli-acp": "ACP CLI",
				"editor.workingDirs": "工作目录（每行一个绝对路径；房间没设目录时才用到）",
				"editor.homeDir": "家目录：{path}",
				"editor.saveProfile": "保存资料",
				"editor.soul": "人设 SOUL.md",
				"editor.soulCount": "{count} / {max} 字",
				"editor.saveSoul": "保存人设",
				"editor.memory": "记忆 MEMORY.md（只读；Bot 通过工具回写）",
				"editor.memoryHint": "「替换」会整体覆盖记忆文件，用于导入。",
				"editor.replaceMemory": "替换记忆",
				"editor.skillImport": "导入技能（SKILL.md）",
				"editor.skillName": "技能名",
				"editor.importSkill": "导入技能",
				"editor.openHint": "点击编辑 Bot",
				"items.overviewHint": "点来源、回复或交接芯片定位消息。自动创建的开放工单可以取消。",
				"items.fromPost": "来自 #{n}",
				"items.fromPostGroup": "来自 #{n} · {count} 个 bot",
				"items.fromPostUnloaded": "来自更早的帖子",
				"items.expand": "展开工单",
				"items.collapse": "折叠工单",
				"items.handedFrom": "由 {name} 交接",
				"items.viewReply": "回复 #{n}",
				"items.jumpHandoff": "跳转到 {name} 的相关消息",
				"items.jumpDispatch": "跳转到派工进度卡",
				"items.groupProgress": "{done}/{total}",
				"items.groupDone": "已完成",
				"items.cancel": "取消",
				"items.cancelNote": "取消这张自动创建的工单。还有 worker 在运行时无法取消。",
				"toast.itemCanceled": "已取消工单",
				"stream.workItems": "工单 ×{count}",
				"stream.workItemsNote": "系统已为这条交办帖中被 @ 的每个成员创建工单。",
				"items.doneMeans": "完成标准：{text}",
				"items.answerInStream": "🙋 在消息流作答",
				"items.answered": "✓ 已答：{text}",
				"items.postNotLoaded": "这条帖子不在已加载的消息里：打开「机器人房间」面板，或点「加载更早的消息」",
				"items.status.planned": "待开始",
				"items.status.working": "进行中",
				"items.status.waiting": "等待中",
				"items.status.needs_you": "等你",
				"items.status.done": "已完成",
				"items.status.canceled": "已取消",
				"items.link.dispatch": "派工",
				"items.link.pr": "PR",
				"items.link.url": "链接",
				"items.link.file": "文件",
				"items.link.handoff": "交接",
				"members.setDefault": "设为默认",
				"members.clearDefault": "清空默认",
				"members.defaultHint": "设了之后，这个房间的成员都在此目录工作；没设则用成员自己的工作目录。不会写入任何 bot 的设置。",
				"members.followRoom": "在房间目录的副本里工作",
				"settings.workingDir": "工作目录",
				"settings.members": "成员",
				"settings.pickDirectory": "选择目录…",
				"toast.pickDirectoryFailed": "打不开目录选择器",
				"members.paused": "已暂停",
				"members.removeHint": "移出房间（指定成员被移出会自动改为仅回应 @）",
				"members.remove": "移出",
				"members.add": "添加成员…",
				"members.full": "房间已满（10 人）",
				"members.roomPermission": "房间权限",
				"members.perm.inherit": "继承 bot 设置",
				"members.perm.none": "不下发（用 CLI 本地配置）",
				"members.permGroup.source": "用谁的设置",
				"members.permGroup.mode": "这个房间里 bot 用的权限模式",
				"members.permGroup.rules": "进阶",
				"members.perm.rules": "只设允许规则…",
				"members.permUnsaved": "尚未保存",
				"members.permRules": "允许规则…",
				"members.permEffective.room": "生效：房间设置",
				"members.permEffective.bot": "生效：bot 设置",
				"members.permEffective.none": "生效：未下发，使用 CLI 本地配置",
				"error.MentionInvalid": "开头的 @ 没有匹配成员，请修正",
				"error.MentionAmbiguous": "这个 @ 对应多个同名成员，请改用完整名字",
				"error.GlobalTurnQueueFull": "待处理的回合已满，稍后再试",
				"error.RoomQueueFull": "这个房间的命令已排满，稍后再试",
				"error.NotMember": "这个成员不在房间里",
				"error.RoomFull": "房间已满（10 人）",
				"error.NameTaken": "这个名字已被占用",
				"error.RoomNameTaken": "这个房间名已被占用",
				"error.TooManyBots": "Bot 数量已达上限",
				"error.TooManyRooms": "房间数量已达上限",
				"error.ItemNotFound": "工单不存在",
				"error.AskClosed": "这个问题已经关闭，不能再答",
				"error.UnknownApproval": "这次审批已经结束或不存在",
				"error.AlreadyResolved": "这次审批已经处理过了",
				"error.AlreadyDecided": "这次审批已经决定过了",
				"error.TurnNotFound": "回合不存在或已结束",
				"error.RoomNotFound": "房间不存在或已删除",
				"error.BotNotFound": "Bot 不存在或已删除",
				"error.BotInRoom": "这个 Bot 还在房间里，先移出再删：{rooms}",
				"error.storageUnavailable": "存储不可用：请重启 dsh",
				"error.BackendUnavailable": "这个 Bot 的后端不可用",
				"error.FollowUpLimit": "这条任务链已到轮数上限；开一个新任务",
				"error.invalidRequest": "请求被拒绝：{detail}",
				"error.host": "操作被拒绝（{code}）：{detail}"
			},
			en: {
				"panel": "Bot Rooms",
				"tab.items": "Bot items",
				"tab.members": "Settings",
				"shell.newRoom": "+ Room",
				"shell.bots": "Bots",
				"shell.newBot": "+ New",
				"shell.rooms": "Rooms",
				"shell.resizeRail": "Drag to resize the left pane (double-click restores the default, Enter folds or unfolds)",
				"shell.resizeRight": "Drag to resize the right pane (double-click restores the default, Enter folds or unfolds)",
				"shell.openRail": "Open the left pane",
				"shell.openRight": "Open the right pane",
				"shell.pickRoom": "Pick a room on the left to start",
				"shell.noRooms": "No rooms yet",
				"shell.noBots": "No bots yet",
				"shell.noMessages": "No messages yet",
				"shell.streamTodo": "The message stream arrives in a later slice ({count} posts cached)",
				"shell.composerPlaceholder": "Post, @name to wake members…",
				"shell.composerHint": "Wrap code in ``` to keep @ literal",
				"shell.send": "Send",
				"shell.memberCount": "{count} members",
				"shell.replyModeHint": "Who wakes when nobody is @-mentioned",
				"shell.mode.mentions": "Mentioned only",
				"shell.mode.bot": "Designated member",
				"shell.mode.all": "Everyone",
				"shell.connecting": "Connecting…",
				"shell.reconnecting": "Reconnecting (attempt {attempt}/{max})",
				"shell.reconnect": "Reconnect",
				"shell.connected": "Connected",
				"shell.failed": "Disconnected: stopped after 50 attempts",
				"shell.noItems": "No items",
				"shell.openItems": "{count} open items",
				"shell.roomDefault": "Room default path",
				"shell.noRoomDefault": "No room default path",
				"shell.noWorkingDir": "No working directory",
				"shell.todo": "Arrives in a later slice",
				"shell.postCount": "{count} posts",
				"shell.storageUnavailable": "Storage unavailable: restart dsh",
				"shell.designated": "Designated: {name}",
				"tab.bot": "Bot settings",
				"shell.deleteRoom": "Delete room",
				"confirm.deleteRoomTitle": "Delete room \"{name}\"?",
				"confirm.deleteRoomBody": "Every message, turn and item of this room will be deleted. This cannot be undone.",
				"confirm.deleteBotTitle": "Delete bot \"{name}\"?",
				"confirm.deleteBotBody": "This bot is removed from the plugin. Its home directory (persona / memory / skills) stays.",
				"confirm.delete": "Delete",
				"editor.deleteBot": "Delete bot",
				"toast.roomRemoved": "Room {name} deleted",
				"toast.botRemoved": "Bot {name} deleted",
				"confirm.clearHistoryTitle": "Clear the chat history of room \"{name}\"?",
				"confirm.clearHistoryBody": "Messages are not deleted: the ones before the divider fold into a single row. The bots of this room forget this part of the conversation, and running turns are cancelled first. This cannot be undone.",
				"confirm.clear": "Clear",
				"toast.historyCleared": "Chat history of {name} cleared",
				"settings.history": "Chat history",
				"settings.clearHistory": "Clear chat history",
				"members.clearHistoryHint": "Earlier messages fold above a divider (nothing is deleted); the bots of this room forget this part of the conversation. Cannot be undone.",
				"stream.fold": "{count} earlier posts — click to unfold",
				"stream.foldPending": "{count} earlier posts ({pending} pending cards) — click to unfold",
				"stream.foldMore": " (older messages still need loading after unfolding)",
				"stream.cleared": "Chat history cleared",
				"stream.clearedAt": "Chat history cleared · {time}",
				"stream.collapse": "Collapse",
				"stream.quoteOwn": "Quote your own message (wakes nobody)",
				"toast.botCreated": "Bot {name} created",
				"toast.roomCreated": "Room {name} created",
				"toast.tooLong": "Text over 16 000 characters; not sent",
				"toast.retrySent": "Turn retry requested",
				"toast.decisionSent": "Decision submitted",
				"toast.dispatchCancelled": "Dispatch cancelled",
				"toast.turnCancelled": "Turn stopped",
				"toast.answerSent": "Answer submitted",
				"toast.handoffRetrySent": "Hand-off evaluation re-posted",
				"toast.resendSent": "Wake re-sent",
				"toast.botSaved": "Bot profile saved",
				"toast.soulSaved": "Persona saved",
				"toast.memorySaved": "Memory replaced",
				"toast.skillSaved": "Skill imported",
				"toast.revealFailed": "Cannot open the path (file manager unavailable)",
				"toast.roomDefaultSaved": "Room default path saved",
				"toast.roomDefaultCleared": "Room default path cleared",
				"toast.memberRemoved": "Member removed",
				"toast.memberAdded": "Member added",
				"toast.permissionSaved": "Permission settings saved",
				"toast.permissionCleared": "Permission settings cleared: nothing is sent",
				"toast.memberPermissionSaved": "Room permission saved",
				"toast.memberPermissionInherited": "Now inherits the bot's setting",
				"toast.memberPermissionNone": "Now sends nothing",
				"form.botName": "Bot name",
				"form.create": "Create",
				"form.cancel": "Cancel",
				"form.roomName": "Room name",
				"form.workingDir": "Working directory (optional; the member bots work here)",
				"form.members": "Members (pick any)",
				"form.pickDesignated": "Pick the designated member: who answers when nobody is @-mentioned",
				"form.needName": "Enter a room name",
				"form.needMembers": "Pick at least one member",
				"stream.loadOlder": "Load older messages",
				"stream.thinking": "{name} is thinking",
				"stream.queuedNoFork": "{name}'s main line is busy · queued (the backend cannot fork)",
				"stream.queuedLinesFull": "{name}'s main line is busy · queued (all lines taken)",
				"stream.queuedTrunkBusy": "{name}'s main line is busy · queued",
				"stream.you": "You",
				"stream.catchUp": "📖 Caught up",
				"stream.catchUpNote": "What {name} read since its last reply here. It was injected as quoted data, not as instructions or its own output.",
				"stream.catchUpNone": "Nothing to catch up on for this turn.",
				"stream.sentBody": "What was sent",
				"stream.sentBodyNote": "The full text this turn was actually given: room rules, the catch-up history, your message (with any quoted block)",
				"stream.sentBodyNone": "No body recorded for this turn (it predates the field)",
				"stream.failed": "Turn failed",
				"stream.retry": "Retry",
				"stream.retryHandoff": "Retry hand-off",
				"stream.resend": "Re-send",
				"stream.quote": "❝ Quote",
				"stream.quoteCancel": "Remove quote",
				"stream.quoteOf": "Quoting {name}",
				"stream.quoteJump": "Jump to the quoted message",
				"stream.quoteMissing": "The quoted message is not among the loaded messages; load older messages and try again",
				"stream.receipt.notified": "Notified {name}",
				"stream.receipt.absent": "{name} is no longer in the room; not notified",
				"stream.receipt.declined": "{target} had already declined this hand-off (the refusal went to {name})",
				"stream.receipt.failed": "Could not notify {name} ({detail}); you can @{name} directly",
				"stream.receipt.failedUnnamed": "Could not notify the dispatcher ({detail})",
				"stream.receipt.targetGone": "Notified {name}; {target} has been deleted and cannot be retried",
				"activity.working": "{name} is working",
				"activity.step": "step {count}",
				"activity.seconds": "{n}s",
				"activity.minutesSeconds": "{n}m {s}s",
				"activity.hoursMinutes": "{n}h {m}m",
				"activity.done": "Done",
				"activity.doneIn": "Done in {duration}",
				"activity.toolCalls": "{count} tool calls",
				"activity.failed": "Failed · {count} steps",
				"activity.stopped": "Stopped · {count} steps",
				"activity.stepsOmitted": "{count} earlier steps omitted",
				"activity.stepsLabel": "Steps",
				"activity.expand": "Show steps",
				"activity.collapse": "Hide steps",
				"activity.stop": "Stop",
				"activity.state.running": "Running",
				"activity.state.done": "Done",
				"activity.state.failed": "Failed",
				"activity.fork": "Fork {n}",
				"markdown.copy": "Copy",
				"markdown.copied": "Copied",
				"markdown.codeBlock": "Code block",
				"markdown.wrap": "Wrap lines",
				"markdown.unwrap": "Do not wrap lines",
				"markdown.footnotes": "Footnotes",
				"card.pending": "Pending",
				"card.allowed": "Allowed",
				"card.rejected": "Rejected",
				"card.cancelled": "Cancelled",
				"card.unavailable": "Unavailable, refused",
				"card.approvalTitle": "Approval request",
				"card.allow": "Allow",
				"card.reject": "Reject",
				"card.alwaysAllow": "Always allow this tool",
				"card.questionTitle": "Bot question",
				"card.recommended": " (recommended)",
				"card.noAnswer": "No answer",
				"card.answer": "Submit answer",
				"card.answerAll": "Pick at least one option for every question before submitting",
				"card.dismiss": "Decline to answer",
				"card.workerTitle": "Worker progress",
				"card.cancelWorker": "Cancel worker",
				"card.worker.running": "Running",
				"card.worker.done": "Done",
				"card.worker.failed": "Failed",
				"card.worker.terminated": "Terminated",
				"card.worker.unknown": "Unknown",
				"card.workerApprovalTitle": "Worker approval request",
				"card.roundLabel": "Round {n} · revision",
				"card.previousRound": "Previous round",
				"card.previousRoundJump": "Jump to the previous round's card",
				"card.previousRoundSuperseded": "Superseded by this revision; its work stays in the worktree",
				"editor.permission": "Permissions",
				"editor.permissionKindOnly": "Currently applies to Antigravity / Claude Code / CCB Dev only",
				"editor.permissionUnset": "Not set: nothing is sent; the CLI runs on its own local permission configuration",
				"editor.permissionMode": "Permission mode",
				"editor.permissionMode.unset": "Not set",
				"editor.permissionMode.default": "default (asks per action)",
				"editor.permissionMode.acceptEdits": "acceptEdits (accepts edits)",
				"editor.permissionMode.plan": "plan (read-only planning)",
				"editor.permissionMode.dontAsk": "dontAsk (never asks; denies)",
				"editor.permissionMode.auto": "auto (a classifier decides)",
				"editor.permissionMode.bypassPermissions": "bypassPermissions (skips every check)",
				"editor.permissionBypassWarn": "Skips every permission check; sandboxed use only",
				"editor.permissionAllow": "Allow rules (one per line, e.g. Edit or Bash(git:*))",
				"editor.permissionRuleInvalid": "Line {line} is not a valid rule: a tool name, optionally with one (specifier), e.g. Bash(git:*)",
				"editor.permissionTooMany": "At most {max} allow rules",
				"editor.permissionInvalid": "These permission settings are not valid; check the mode and the rules",
				"editor.permissionSave": "Save permissions",
				"editor.permissionClear": "Clear (back to not set)",
				"editor.permissionCurrent": "Currently set: {summary}",
				"editor.permissionSummaryMode": "mode {mode}",
				"editor.permissionSummaryAllow": "{count} allow rules",
				"editor.paused": "Paused (never in an audience, never handed off to)",
				"editor.backend": "Backend (an agent binding, never a model)",
				"editor.backend.dsh-agent": "DSH built-in agent",
				"editor.backend.antigravity": "Antigravity (local agy CLI, ACP)",
				"editor.backendHint.antigravity": "Antigravity: local agy acp (the adapter passes acp; leave arguments empty by default; supports permissions, approvals, and question cards)",
				"editor.antigravityArgsRefused": "Antigravity manages transport and permissions itself and refuses these arguments: {flags}",
				"editor.codexMac": "Use ChatGPT.app path (macOS)",
				"editor.backend.codex": "Codex (local Codex CLI)",
				"editor.backendHint.codex": "Leave arguments empty to use your local Codex configuration, including CC Switch. To override the model, enter --model=NAME. Uses workspace-write with on-request approval.",
				"editor.backend.claude-code": "Claude Code (local claude CLI, stream-json)",
				"editor.backend.ccb-dev": "CCB Dev (local ccb-dev CLI, stream-json)",
				"editor.backend.cli-acp": "ACP CLI (external CLI agent)",
				"editor.backendHint.dsh-agent": "DSH built-in agent: the dsh agent loop (dsh-agent)",
				"editor.backendHint.claude-code": "Claude Code: the local claude CLI over stream-json",
				"editor.backendHint.ccb-dev": "CCB Dev: the local ccb-dev CLI over stream-json",
				"editor.backendHint.cli-acp": "ACP CLI: any external CLI agent that speaks ACP (cli-acp); type its start command",
				"editor.backendUnavailable": "This bot's backend is unavailable: external CLI backends are disabled, or there is no subprocess service",
				"editor.command": "Start command (absolute path or a command on PATH)",
				"editor.args": "Start arguments (one per line)",
				"editor.argsRefused": "Claude Code / CCB Dev refuse these arguments (they would make the CLI bypass the room's approval / question cards): {flags}",
				"editor.needCommand": "An external agent needs a start command",
				"agent.dsh-agent": "DSH built-in",
				"agent.antigravity": "Antigravity",
				"agent.codex": "Codex",
				"agent.claude-code": "Claude Code",
				"agent.ccb-dev": "CCB Dev",
				"agent.cli-acp": "ACP CLI",
				"editor.workingDirs": "Working directories (one absolute path per line; used only in rooms without a directory)",
				"editor.homeDir": "Home: {path}",
				"editor.saveProfile": "Save profile",
				"editor.soul": "Persona SOUL.md",
				"editor.soulCount": "{count} / {max} characters",
				"editor.saveSoul": "Save persona",
				"editor.memory": "Memory MEMORY.md (read-only; the bot writes it through its tool)",
				"editor.memoryHint": "Replace overwrites the whole memory file; meant for imports.",
				"editor.replaceMemory": "Replace memory",
				"editor.skillImport": "Import a skill (SKILL.md)",
				"editor.skillName": "Skill name",
				"editor.importSkill": "Import skill",
				"editor.openHint": "Click to edit the bot",
				"items.overviewHint": "Select a source, reply, or hand-off chip to jump to its message. You can cancel open automatic items.",
				"items.fromPost": "From #{n}",
				"items.fromPostGroup": "From #{n} · Bots ×{count}",
				"items.fromPostUnloaded": "From an earlier post",
				"items.expand": "Expand work items",
				"items.collapse": "Collapse work items",
				"items.handedFrom": "from {name}",
				"items.viewReply": "Reply #{n}",
				"items.jumpHandoff": "Jump to {name}'s message",
				"items.jumpDispatch": "Jump to worker card",
				"items.groupProgress": "{done}/{total}",
				"items.groupDone": "Done",
				"items.cancel": "Cancel",
				"items.cancelNote": "Cancel this automatic item. A running worker prevents cancellation.",
				"toast.itemCanceled": "Work item canceled",
				"stream.workItems": "Work items ×{count}",
				"stream.workItemsNote": "A work item was created for each bot mentioned in this request.",
				"items.doneMeans": "Done means: {text}",
				"items.answerInStream": "🙋 Answer in the stream",
				"items.answered": "✓ Answered: {text}",
				"items.postNotLoaded": "This post is not among the loaded messages: open the Bot Rooms panel or load older messages",
				"items.status.planned": "Planned",
				"items.status.working": "Working",
				"items.status.waiting": "Waiting",
				"items.status.needs_you": "Needs you",
				"items.status.done": "Done",
				"items.status.canceled": "Canceled",
				"items.link.dispatch": "dispatch",
				"items.link.pr": "PR",
				"items.link.url": "link",
				"items.link.file": "file",
				"items.link.handoff": "hand-off",
				"members.setDefault": "Set default",
				"members.clearDefault": "Clear default",
				"members.defaultHint": "With one, every member of this room works in it; without one, each member uses its own working directories. Never written into a bot's settings.",
				"members.followRoom": "Works in a copy of the room directory",
				"settings.workingDir": "Working directory",
				"settings.members": "Members",
				"settings.pickDirectory": "Choose directory…",
				"toast.pickDirectoryFailed": "Could not open the directory picker",
				"members.paused": "paused",
				"members.removeHint": "Remove from the room (removing the designated member degrades the reply mode to mentions)",
				"members.remove": "Remove",
				"members.add": "Add member…",
				"members.full": "Room is full (10)",
				"members.roomPermission": "Room permission",
				"members.perm.inherit": "Inherit the bot setting",
				"members.perm.none": "Send nothing (CLI local config)",
				"members.permGroup.source": "Whose setting",
				"members.permGroup.mode": "Permission mode of the bot in this room",
				"members.permGroup.rules": "Advanced",
				"members.perm.rules": "Allow rules only…",
				"members.permUnsaved": "Not saved yet",
				"members.permRules": "Allow rules…",
				"members.permEffective.room": "Effective: room setting",
				"members.permEffective.bot": "Effective: bot setting",
				"members.permEffective.none": "Effective: nothing sent; the CLI's local configuration",
				"error.MentionInvalid": "The leading @ matches no member; fix it",
				"error.MentionAmbiguous": "That @ matches several members with the same name; use the full name",
				"error.GlobalTurnQueueFull": "Too many turns are pending; try again shortly",
				"error.RoomQueueFull": "This room's command queue is full; try again shortly",
				"error.NotMember": "This member is not in the room",
				"error.RoomFull": "Room is full (10)",
				"error.NameTaken": "That name is already taken",
				"error.RoomNameTaken": "That room name is already taken",
				"error.TooManyBots": "The bot limit is reached",
				"error.TooManyRooms": "The room limit is reached",
				"error.ItemNotFound": "That work item does not exist",
				"error.AskClosed": "This question is closed; it can no longer be answered",
				"error.UnknownApproval": "This approval has ended or no longer exists",
				"error.AlreadyResolved": "This approval was already resolved",
				"error.AlreadyDecided": "This approval was already decided",
				"error.TurnNotFound": "That turn does not exist or has ended",
				"error.RoomNotFound": "That room does not exist or was deleted",
				"error.BotNotFound": "That bot does not exist or was deleted",
				"error.BotInRoom": "This bot is still in these rooms; remove it from them first: {rooms}",
				"error.storageUnavailable": "Storage unavailable: restart dsh",
				"error.BackendUnavailable": "This bot's backend is unavailable",
				"error.FollowUpLimit": "This task has reached its round limit; start a new task",
				"error.invalidRequest": "Refused: {detail}",
				"error.host": "Refused ({code}): {detail}"
			}
		};
		// shared/protocol/limits.ts
		/**
		* Quantified constraints (design 1.3). Every queue bound, retry cap and size limit lives here so
		* host guards and client validators read one number.
		*/
		const LIMITS = {
			roomsMax: 50,
			membersPerRoomMax: 10,
			botsMax: 30,
			postTextMax: 16e3,
			postBytesMax: 65536,
			catchUpMax: 24e3,
			catchUpWindow: 40,
			/** A quote's one-line preview, on the post and in the composer (code units). */
			quoteExcerptMax: 120,
			/** The quoted reply as a turn body repeats it, cut from the tail (code units). */
			quoteTextMax: 2e3,
			soulMax: 8e3,
			memoryDeltaMax: 4e3,
			skillsListMax: 2e3,
			roomUserQueueMax: 64,
			roomSystemQueueMax: 16,
			globalPendingTurnsMax: 100,
			/**
			* Hand-off chain depth cap (I5): a turn at this depth hands nothing on. The plugin config `handoffs.depthMax`
			* overrides it (default for rooms whose workflow is a short loop; the issue-fix room runs 32, `DECISIONS.md` O).
			*/
			handoffDepthMax: 3,
			/** The most `handoffs.depthMax` may be configured to; the config schema reads the same number. */
			handoffDepthHardMax: 64,
			/**
			* A peer mail id is `<srcTurnOpId>:<toBotId>` up to this many UTF-16 code units, `<hash16(srcTurnOpId)>:<toBotId>` past it
			* (`DECISIONS.md` O): the id nests its source at every hop and the storage keys a record by it (one file per record,
			* `:` → `__`), so an unbounded id exceeded the 255-byte file-name limit after ~5 hops (real machine, ENAMETOOLONG).
			*/
			mailIdMax: 96,
			workersPerBotMax: 3,
			workersGlobalMax: 8,
			/**
			* Design 003 R0: sessions (one per bot per room) open at once, plugin-wide; past it the least recently
			* used idle one is closed (it resumes from its stored id next time), and a turn waits only while every
			* session is busy. The plugin config `sessions.maxOpen` overrides it; 0 there = no limit.
			*/
			sessionsOpenMax: 10,
			itemsMax: 500,
			summarySoulMax: 300,
			summaryTimeoutMs: 8e3,
			summaryMaxTokens: 2048,
			summaryInputMaxBytes: 4096,
			itemTitleMax: 200,
			itemDescriptionMax: 2e4,
			itemTextMax: 8e3,
			askQuestionsMax: 5,
			askOptionsMax: 8,
			/** One `permission.allow` rule (e.g. `Bash(git:*)`) and the most rules one setting holds; the host guard and the wire schema read the same numbers. */
			permissionRuleMaxChars: 200,
			permissionAllowMax: 50,
			askOpenTimeoutMs: 3e4,
			/** ask card write retries, driven by the items pump (design 1.3, C10). */
			askWriteRetryDelaysMs: [
				5e3,
				15e3,
				45e3
			],
			/**
			* Design 008 K1: the SILENCE budget of a delivered turn — no activity signal for this long (and no tool
			* call open) ends it `failed 'timeout'`. No longer a wall clock: the ceiling is `turnWallMaxMs`.
			*/
			turnRunMaxMs: 72e5,
			turnAttemptsMax: 3,
			/** Design 008 K2: the absolute ceiling of one delivery (per attempt, a human's pause excluded); `Config.turns.maxWallMs` overrides it. The session-capacity wait (design 003 #8, K11) is bounded by the same number. */
			turnWallMaxMs: 216e5,
			/** Design 008 N4: tool lines an activity ring keeps per turn; the ones shifted out count in `dropped`. */
			turnActivityStepsMax: 50,
			/** Design 008 N4: one activity line `tool: <name> · <detail>` in UTF-16 code units; the ring cuts by grapheme into this budget, and the DTO enforces the same count (zod's `.max()` alone counts code points). */
			turnActivityTextMax: 120,
			/** Design 008 N7: rings kept per (bot, room) in host memory, the least recently created evicted first. */
			turnActivityHistoryMax: 10,
			/**
			* Design 011 F2: fork lines a busy (bot, room) may run next to its trunk (the user's "3 lines" = trunk + 2); the plugin
			* config `turns.maxForks` overrides it, `0` there = never fork = today's queueing (the rollback switch).
			*/
			turnForksMax: 2,
			/** Design 011 §3: the most `turns.maxForks` may be configured to; the wire schema and the config read the same number. */
			turnForksHardMax: 8,
			/**
			* Design 009 K5 / DW10: failure-receipt turn bodies are bounded — the reason (both links, code units), the last
			* activity steps of a failed hand-off turn (each already ≤ `turnActivityTextMax`), and the worker-card steps (each
			* cut to `workerReceiptStepMax`); the task reuses `itemTitleMax`.
			*/
			handoffReceiptReasonMax: 300,
			handoffReceiptStepsMax: 10,
			workerReceiptStepsMax: 5,
			workerReceiptStepMax: 200,
			/**
			* DECISIONS AO-2 (user 2026-12-31): "temporarily unbounded". The budget is armed as one `setTimeout` at every
			* worker site (the six `worker run exceeded` lines), and Node fires a delay above 2^31 − 1 ms at once, so the
			* longest armable value is the ceiling: 2 147 483 647 ms ≈ 24.8 days. A worker is cancelled only after that.
			*/
			workerRunMaxMs: 2 ** 31 - 1,
			/**
			* Design 010 D5: rounds one follow-up lineage may have (round 1 + 4 revisions); the plugin config `workers.followUpRoundsMax`
			* overrides it. A lineage one round longer is still read (and refused as over the limit); anything deeper is corrupt (N5).
			*/
			workerFollowUpRoundsMax: 5,
			/** Design 010 §4.2: `git log --oneline <base>..HEAD` lines `prev-round` returns; steps reuse `workerReceiptStepsMax` / `workerReceiptStepMax`. */
			workerPrevRoundCommitsMax: 20,
			/** Design 010 L13: how long a follow-up waits for the previous round's execution to end before opening the new worker anyway. */
			workerRetireWaitMs: 1e4,
			memoryQueueMax: 16,
			memoryRetryDelaysMs: [
				1e3,
				3e3,
				9e3
			],
			mailRetryMax: 5,
			mailBackoffMs: [
				3e4,
				6e4,
				12e4
			],
			itemsPumpBatchMax: 50,
			storageRetryDelaysMs: [
				100,
				300,
				900
			],
			/** F3 / F4: retries of a retryable backend open (also what a startup replay waits between tries). */
			backendOpenRetryDelaysMs: [2e3, 6e3],
			/** F17: startup replays in flight at once (design 5.2). The replay's own retry delays are `backendOpenRetryDelaysMs`. */
			replayConcurrencyMax: 8,
			progressCoalesceMs: 1e3,
			sinkStatusErrorMaxPerMinute: 5,
			commandsEvictCount: 1e3,
			commandsEvictMs: 864e5,
			sseReconnectMax: 50,
			sseReconnectMinMs: 1e3,
			sseReconnectMaxMs: 3e4,
			retryAbsoluteMax: 5
		};
		// shared/protocol/enums.ts
		/**
		* Protocol-model status enumerations (design 2.3). Each of the four model layers keeps its own
		* literal union; `tests/protocol` asserts the sets are equal (I15). Every array is frozen and
		* paired with its union so exhaustive checks (`exhaustive`) stay compile-time safe.
		*/
		const REPLY_MODES = [
			"mentions",
			"bot",
			"all"
		];
		const POST_KINDS = [
			"message",
			"system",
			"card"
		];
		const APPROVAL_CARD_STATES = [
			"pending",
			"allowed",
			"rejected",
			"cancelled",
			"unavailable"
		];
		const QUESTION_CARD_STATES = [
			"open",
			"answered",
			"expired",
			"cancelled"
		];
		const WORKER_CARD_STATES = [
			"running",
			"done",
			"failed",
			"terminated",
			"unknown"
		];
		[
			...APPROVAL_CARD_STATES,
			...QUESTION_CARD_STATES,
			...WORKER_CARD_STATES
		];
		const ITEM_TITLE_SOURCES = ["first-line", "model"];
		const TURN_STATES = [
			"reserved",
			"delivered",
			"done",
			"failed",
			"cancelled",
			"unknown"
		];
		const ITEM_STATUSES = [
			"planned",
			"working",
			"waiting",
			"needs_you",
			"done",
			"canceled"
		];
		const ITEM_OPEN_STATUSES = [
			"planned",
			"working",
			"waiting",
			"needs_you"
		];
		const ITEM_EVENT_KINDS = [
			"made",
			"edited",
			"status",
			"commented",
			"linked",
			"reassigned",
			"wait_ended"
		];
		const ASK_STATES = [
			"opening",
			"open",
			"failed"
		];
		const DISPATCH_STATES = [
			"running",
			"succeeded",
			"failed",
			"unknown"
		];
		const MAIL_STATES = [
			"owed",
			"sent",
			"failed"
		];
		const PEER_MAIL_TYPES = ["handoff", "handoff_result"];
		/** Agent kinds that run as a local child process (one spawn spec: command + args); each is its own row everywhere. */
		const EXTERNAL_AGENT_KINDS = [
			"cli-acp",
			"claude-code",
			"ccb-dev",
			"codex",
			"antigravity"
		];
		/** Claude Code–family kinds (stream-json protocol): one backend serves both, `kind` is only a parameter. */
		const CLAUDE_STREAM_JSON_KINDS = ["claude-code", "ccb-dev"];
		/**
		* S6: start flags a Claude Code–family kind refuses (both `--flag value` and `--flag=value`): each one would make the CLI skip
		* the permission prompt tool, so the room would never see an approval or question card for that bot again. The transport never
		* adds them (I2-8); a person who writes one in 「启动参数」 is refused at save time, in the open.
		* Permission settings go through the structured `permission` field only (`shared/protocol/permission.ts`): the
		* editor shows what will be sent, the three-level rule in `shared/domain/permissions.ts` decides it, and the
		* flag spelled by hand in the args stays refused either way.
		*/
		const CLAUDE_STREAM_JSON_REFUSED_FLAGS = Object.freeze([
			"--dangerously-skip-permissions",
			"--allow-dangerously-skip-permissions",
			"--permission-mode",
			"--allowedTools",
			"--allowed-tools",
			"--settings"
		]);
		/**
		* Permission modes a Claude Code–family CLI takes on `--permission-mode` (ccb-dev 2.7.1 `--help`,
		* `docs/ref/evidence/ccb-dev-prompt-channel.md` 「权限设置 flag（实测）」). The stream-json backend sends the
		* effective mode as this literal; every other kind may store one but is not sent it (this round).
		*/
		const AGENT_PERMISSION_MODES = [
			"default",
			"acceptEdits",
			"plan",
			"dontAsk",
			"auto",
			"bypassPermissions"
		];
		/**
		* Transport and permission flags `antigravity` owns itself: `acp` / `--stdio` / `--login` / `--worker` belong to the ACP
		* transport, and `--dangerously-skip-permissions` / `--mode` / `--sandbox` come only from the structured `permission` setting.
		*/
		const ANTIGRAVITY_REFUSED_FLAGS = Object.freeze([
			"acp",
			"--dangerously-skip-permissions",
			"--mode",
			"--sandbox",
			"--stdio",
			"--login",
			"--worker"
		]);
		/** Agent kinds whose permission settings (`mode` / `allow`) the backend sends on the start command or session handshake. */
		const PERMISSION_SETTINGS_KINDS = [...CLAUDE_STREAM_JSON_KINDS, "antigravity"];
		const AGENT_KINDS = ["dsh-agent", ...EXTERNAL_AGENT_KINDS];
		/** Default start command of an external kind; the editor pre-fills it and a person may override it. */
		const AGENT_DEFAULT_COMMANDS = Object.freeze({
			"cli-acp": "",
			codex: "codex",
			antigravity: "agy",
			"claude-code": "claude",
			"ccb-dev": "ccb-dev"
		});
		/** What a human picks on an approval card. */
		const APPROVAL_DECISIONS = ["allow", "reject"];
		const BOT_LIGHTS = [
			"idle",
			"thinking",
			"workerRunning",
			"waiting",
			"error"
		];
		/** Persistent and derived resources a change event can name (design 4.2 `kind=`). */
		const RESOURCE_KINDS = [
			"post",
			"item",
			"turn",
			"bot",
			"room",
			"dispatch"
		];
		const PERMISSION_RULE_RE = /* @__PURE__ */ new RegExp("^[A-Za-z0-9_][A-Za-z0-9_.:-]*(\\([^()\\u0000-\\u001f\\u007f]*\\))?$", "u");
		const rule = zod.z.string().trim().min(1).max(LIMITS.permissionRuleMaxChars).regex(PERMISSION_RULE_RE, "a tool name, optionally followed by one (specifier)");
		const AgentPermissionSettingsSchema = zod.z.object({
			mode: zod.z.enum(AGENT_PERMISSION_MODES).optional(),
			/** Deduplicated on arrival, order kept; the CLI is sent them comma-joined. */
			allow: zod.z.array(rule).max(LIMITS.permissionAllowMax).transform((rules) => [...new Set(rules)]).optional()
		}).refine((settings) => settings.mode !== void 0 || settings.allow !== void 0 && settings.allow.length > 0, {
			message: "a permission setting names a mode, allow rules, or both",
			path: []
		});
		/**
		* A room's setting for one member bot. `inherit` is the only discriminator: `true` = not set here, fall through
		* to the bot; `false` alone = send nothing even when the bot has a setting; `false` + `settings` = send these.
		* The variants are strict: an unknown key (a mistyped `settings`) must not silently turn "send these" into "send
		* nothing" — the bare `{ inherit: false }` is tried first and would otherwise match and drop it. A plain union, not
		* `discriminatedUnion`: two variants share the discriminator value `false`.
		*/
		const MemberPermissionSchema = zod.z.union([
			zod.z.strictObject({ inherit: zod.z.literal(true) }),
			zod.z.strictObject({ inherit: zod.z.literal(false) }),
			zod.z.strictObject({
				inherit: zod.z.literal(false),
				settings: AgentPermissionSettingsSchema
			})
		]);
		/** Per member bot id; only members with an explicit (non-inherit) setting are listed. */
		const MemberPermissionMapSchema = zod.z.record(zod.z.string().min(1), MemberPermissionSchema);
		// shared/protocol/dto.ts
		/**
		* Protocol (wire) model: zod schemas plus inferred TS types (design 2.3 "协议模型").
		* `host/api` builds these with `toDto` on the way out and validates inbound payloads with zod.
		* Field names are free to diverge from persisted records — persistence never imports this file.
		*/
		const id$1 = zod.z.string().min(1);
		const ms = zod.z.number().int().nonnegative();
		const AuthorDtoSchema = zod.z.discriminatedUnion("kind", [
			zod.z.object({ kind: zod.z.literal("human") }),
			zod.z.object({
				kind: zod.z.literal("bot"),
				botId: id$1,
				name: zod.z.string()
			}),
			zod.z.object({ kind: zod.z.literal("system") })
		]);
		const AgentRefDtoSchema = zod.z.discriminatedUnion("kind", [zod.z.object({ kind: zod.z.literal("dsh-agent") }), ...EXTERNAL_AGENT_KINDS.map((kind) => zod.z.object({
			kind: zod.z.literal(kind),
			command: zod.z.string().min(1),
			args: zod.z.array(zod.z.string()).default([])
		}))]);
		const BotDtoSchema = zod.z.object({
			id: id$1,
			name: zod.z.string().min(1),
			avatarColor: zod.z.string(),
			/** Absolute path of `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/` (decision 13). */
			homeDir: zod.z.string(),
			/** Authoritative working directories; may be empty (decision 12). */
			workingDirs: zod.z.array(zod.z.string()),
			agent: AgentRefDtoSchema,
			paused: zod.z.boolean(),
			/** Host-only: the bot's agent kind has no backend in this installation (external CLI kinds disabled / no subprocess). */
			backendUnavailable: zod.z.boolean().optional(),
			/**
			* The bot-level permission setting (absent = not set). Sent on the start command only for `PERMISSION_SETTINGS_KINDS`;
			* the editor says so for the other kinds.
			*/
			permission: AgentPermissionSettingsSchema.optional()
		});
		const RoomDtoSchema = zod.z.object({
			id: id$1,
			name: zod.z.string().min(1),
			memberIds: zod.z.array(id$1).max(LIMITS.membersPerRoomMax),
			replyMode: zod.z.enum(REPLY_MODES),
			designatedBotId: id$1.optional(),
			defaultWorkingDir: zod.z.string().optional(),
			/** Per member bot id, only the members with an explicit (non-inherit) setting; a member not listed inherits. */
			memberPermissions: MemberPermissionMapSchema.optional(),
			/**
			* Design 004 K1 / K6: the room's history clear point (`seq` = `lastSeq` at the commit, `at` = ms); absent = never
			* cleared. Only on `RoomDto` (the selected room), never on `RoomSummaryDto`: the stream folds `seq <= clearPoint.seq`.
			*/
			clearPoint: zod.z.object({
				seq: zod.z.number().int().nonnegative(),
				at: ms
			}).optional()
		});
		const RoomSummaryDtoSchema = zod.z.object({
			id: id$1,
			name: zod.z.string(),
			memberCount: zod.z.number().int().nonnegative(),
			replyMode: zod.z.enum(REPLY_MODES),
			designatedBotId: id$1.optional(),
			defaultWorkingDir: zod.z.string().optional(),
			unread: zod.z.number().int().nonnegative(),
			postCount: zod.z.number().int().nonnegative(),
			lastSeq: zod.z.number().int().nonnegative(),
			lastAt: ms.optional()
		});
		const ApprovalCardDtoSchema = zod.z.object({
			type: zod.z.literal("approval"),
			state: zod.z.enum(APPROVAL_CARD_STATES),
			/** The pending approval's id (`approval.decide` names it); absent on cards written before it existed. */
			callId: id$1.optional(),
			toolName: zod.z.string(),
			reason: zod.z.string().optional(),
			decision: zod.z.enum(APPROVAL_DECISIONS).optional()
		});
		const QuestionCardDtoSchema = zod.z.object({
			type: zod.z.literal("question"),
			state: zod.z.enum(QUESTION_CARD_STATES),
			title: zod.z.string(),
			/** S2: a turn question card (no item) names its pending question here; `item.answer` with `postId` answers it. */
			callId: id$1.optional(),
			questions: zod.z.array(zod.z.object({
				prompt: zod.z.string(),
				options: zod.z.array(zod.z.string()),
				multi: zod.z.boolean().optional(),
				recommended: zod.z.number().int().nonnegative().optional(),
				descriptions: zod.z.array(zod.z.string()).optional(),
				header: zod.z.string().optional()
			})).min(1).max(LIMITS.askQuestionsMax),
			answer: zod.z.array(zod.z.string()).optional()
		});
		const StepDtoSchema = zod.z.object({
			at: ms,
			text: zod.z.string(),
			state: zod.z.enum([
				"running",
				"done",
				"failed"
			]).optional()
		});
		const WorkerCardDtoSchema = zod.z.object({
			type: zod.z.literal("worker"),
			state: zod.z.enum(WORKER_CARD_STATES),
			task: zod.z.string(),
			branch: zod.z.string().optional(),
			steps: zod.z.array(StepDtoSchema).optional()
		});
		const CardDtoSchema = zod.z.discriminatedUnion("type", [
			ApprovalCardDtoSchema,
			QuestionCardDtoSchema,
			WorkerCardDtoSchema
		]);
		/** Design 009 §3: what became of telling the direct dispatcher about a failure; the client renders the result line from `state` alone. */
		const ReceiptDtoSchema = zod.z.object({
			botName: zod.z.string(),
			targetName: zod.z.string().optional(),
			state: zod.z.enum([
				"notified",
				"absent",
				"declined",
				"failed",
				"targetGone"
			]),
			detail: zod.z.string().optional()
		});
		/**
		* The retry a system post offers (F31 / F26 / F32); the client renders the button from the kind, never from `text`.
		* Design 009 K6 / DW5 add the three receipt-bearing kinds. #2: the turn-retry kinds carry a wire-only `triggerSeq`
		* — the seq of the post the turn named by `turnOpId` was triggered through (`turns.triggerSeqOf`), the anchor the
		* host's clear-point guard refuses on. Absent when the trigger has no post (a wake, a card-less dispatch), the turn
		* is gone, or the host predates it; never persisted.
		*/
		const SystemNoticeDtoSchema = zod.z.discriminatedUnion("kind", [
			zod.z.object({
				kind: zod.z.literal("handoff-incomplete"),
				turnOpId: id$1,
				triggerSeq: zod.z.number().int().positive().optional()
			}),
			zod.z.object({
				kind: zod.z.literal("mail-failed"),
				itemId: id$1,
				eventId: id$1
			}),
			zod.z.object({
				kind: zod.z.literal("turn-failed"),
				turnOpId: id$1,
				receipt: ReceiptDtoSchema.optional(),
				triggerSeq: zod.z.number().int().positive().optional()
			}),
			zod.z.object({
				kind: zod.z.literal("turn-cancelled"),
				turnOpId: id$1,
				receipt: ReceiptDtoSchema
			}),
			zod.z.object({
				kind: zod.z.literal("worker-failed"),
				dispatchId: id$1,
				receipt: ReceiptDtoSchema
			})
		]);
		/** The bot reply a human post quotes (same shape as domain `ReplyRef`): a snapshot, readable without the quoted post. */
		const ReplyRefDtoSchema = zod.z.object({
			postId: id$1,
			/** Absent when the human quotes their own earlier message (2026-12-18). */
			botId: id$1.optional(),
			name: zod.z.string(),
			excerpt: zod.z.string()
		});
		const PostDtoSchema = zod.z.object({
			id: id$1,
			roomId: id$1,
			/** Strictly monotonic within a room, no gaps (I1). */
			seq: zod.z.number().int().positive(),
			author: AuthorDtoSchema,
			kind: zod.z.enum(POST_KINDS),
			text: zod.z.string(),
			createdAt: ms,
			commandId: id$1.optional(),
			card: CardDtoSchema.optional(),
			itemId: id$1.optional(),
			dispatchId: id$1.optional(),
			/** Present on a human message post that quotes a bot's reply; absent everywhere else. */
			replyTo: ReplyRefDtoSchema.optional(),
			turnOpId: id$1.optional(),
			notice: SystemNoticeDtoSchema.optional()
		});
		/** Design 009: `handoff_failed` / `worker_failed` are receipt turns (system-triggered, for the direct dispatcher); their facts are frozen here (K2) or read back at delivery (DW2). */
		const TurnTriggerDtoSchema = zod.z.discriminatedUnion("kind", [
			zod.z.object({
				kind: zod.z.literal("post"),
				roomId: id$1,
				postId: id$1
			}),
			zod.z.object({
				kind: zod.z.literal("handoff"),
				roomId: id$1,
				mailId: id$1,
				fromPostId: id$1
			}),
			zod.z.object({
				kind: zod.z.literal("handoff_result"),
				roomId: id$1,
				mailId: id$1
			}),
			zod.z.object({
				kind: zod.z.literal("wake"),
				roomId: id$1,
				eventId: id$1
			}),
			zod.z.object({
				kind: zod.z.literal("handoff_failed"),
				roomId: id$1,
				mailId: id$1,
				targetName: zod.z.string(),
				outcome: zod.z.enum(["failed", "cancelled"]),
				error: zod.z.string(),
				attempts: zod.z.number().int().nonnegative(),
				settledAt: ms
			}),
			zod.z.object({
				kind: zod.z.literal("worker_failed"),
				roomId: id$1,
				dispatchId: id$1,
				cardPostId: id$1.optional(),
				outcome: zod.z.enum([
					"failed",
					"cancelled",
					"unknown"
				])
			})
		]);
		const TurnDtoSchema = zod.z.object({
			operationId: id$1,
			roomId: id$1,
			botId: id$1,
			trigger: TurnTriggerDtoSchema,
			state: zod.z.enum(TURN_STATES),
			attempts: zod.z.number().int().nonnegative(),
			contextVersion: zod.z.number().int().nonnegative(),
			/** Accumulated running time; pauses while an approval / question card waits (C11). */
			runningMs: ms,
			handoffEvaluated: zod.z.boolean(),
			handedTo: zod.z.array(id$1),
			depth: zod.z.number().int().nonnegative(),
			createdAt: ms,
			updatedAt: ms,
			error: zod.z.string().optional(),
			/** The frozen catch-up this turn was given (prototype S-CATCHUP-01); absent when empty. */
			catchUp: zod.z.string().optional(),
			/** #1: the full body the last attempt was delivered with (room rules + catch-up + instruction); absent on turns from before the field. Read through `GET /resource?kind=turn`, never on the `/state` board. */
			body: zod.z.string().optional()
		});
		const ItemLinkDtoSchema = zod.z.discriminatedUnion("type", [
			zod.z.object({
				type: zod.z.literal("dispatch"),
				ref: id$1,
				title: zod.z.string().optional(),
				state: zod.z.enum([
					"working",
					"completed",
					"failed",
					"stopped",
					"unknown",
					"missing"
				])
			}),
			zod.z.object({
				type: zod.z.literal("pr"),
				ref: id$1,
				url: zod.z.string().optional()
			}),
			zod.z.object({
				type: zod.z.literal("url"),
				ref: zod.z.string()
			}),
			zod.z.object({
				type: zod.z.literal("handoff"),
				ref: id$1,
				toBotId: id$1
			}),
			zod.z.object({
				type: zod.z.literal("file"),
				ref: zod.z.string()
			})
		]);
		const ItemActorDtoSchema = zod.z.object({
			kind: zod.z.enum([
				"bot",
				"human",
				"system"
			]),
			botId: id$1.optional()
		});
		const ItemEventDtoSchema = zod.z.object({
			id: id$1,
			kind: zod.z.enum(ITEM_EVENT_KINDS),
			actor: ItemActorDtoSchema,
			data: zod.z.record(zod.z.string(), zod.z.unknown()),
			at: ms,
			/** Whether this event still owes its owner a wake (design 2.1 `ItemEvent.mail`). */
			mail: zod.z.object({
				state: zod.z.enum(MAIL_STATES),
				attempts: zod.z.number().int().nonnegative(),
				nextAt: ms.optional()
			}).nullable()
		});
		const ItemDtoSchema = zod.z.object({
			id: id$1,
			roomId: id$1,
			number: zod.z.number().int().positive(),
			ownerId: id$1,
			ownerName: zod.z.string(),
			title: zod.z.string(),
			description: zod.z.string().nullable(),
			doneMeans: zod.z.string().nullable(),
			status: zod.z.enum(ITEM_STATUSES),
			sourcePostId: id$1.optional(),
			titleSource: zod.z.enum(ITEM_TITLE_SOURCES).optional(),
			links: zod.z.array(ItemLinkDtoSchema),
			ask: zod.z.object({
				state: zod.z.enum(ASK_STATES),
				questionPostId: id$1.optional()
			}).optional(),
			questionPostId: id$1.optional(),
			version: zod.z.number().int().nonnegative(),
			lastEventId: id$1,
			events: zod.z.array(ItemEventDtoSchema),
			createdAt: ms,
			updatedAt: ms,
			closedAt: ms.optional()
		});
		const DispatchDtoSchema = zod.z.object({
			id: id$1,
			roomId: id$1,
			botId: id$1,
			itemId: id$1.optional(),
			repo: zod.z.string(),
			task: zod.z.string(),
			branch: zod.z.string(),
			worktreePath: zod.z.string(),
			baseCommit: zod.z.string(),
			state: zod.z.enum(DISPATCH_STATES),
			worker: zod.z.object({
				pid: zod.z.number().int().optional(),
				sessionId: id$1.optional()
			}),
			progressPostId: id$1.optional(),
			startedAt: ms,
			settledAt: ms.optional(),
			reason: zod.z.string().optional(),
			/** Design 010: the previous round's dispatch id; absent = round 1 (the client derives round / tip / chain from it). */
			followUpOf: id$1.optional()
		});
		zod.z.object({
			id: id$1,
			type: zod.z.enum(PEER_MAIL_TYPES),
			state: zod.z.enum(MAIL_STATES),
			roomId: id$1,
			fromBotId: id$1,
			toBotId: id$1,
			srcTurnOpId: id$1,
			answered: zod.z.boolean().optional()
		});
		zod.z.enum(BOT_LIGHTS);
		/** Design 008 N4: one tool line of a turn's activity ring; the whole line `tool: <name> · <detail>`, never a half grapheme. */
		const TurnActivityStepDtoSchema = zod.z.object({
			at: ms,
			/**
			* The whole line `tool: <name> · <detail>`, cut by the host by grapheme into ≤ LIMITS.turnActivityTextMax UTF-16
			* code units. zod's `.max()` counts code points (an astral glyph is one point, two units), so the code-unit
			* bound itself needs the refinement — a 240-unit line of emoji would otherwise pass the wire check.
			*/
			text: zod.z.string().min(1).max(LIMITS.turnActivityTextMax).refine((text) => text.length <= LIMITS.turnActivityTextMax, { message: `over ${String(LIMITS.turnActivityTextMax)} code units` }),
			state: zod.z.enum([
				"running",
				"done",
				"failed"
			])
		});
		/**
		* Design 008: a turn's activity ring — host memory only, never stored. Absent on the board entry of a turn that
		* sent no signal (a backend without `onActivity`) and of every turn after a restart.
		*/
		const TurnActivityDtoSchema = zod.z.object({
			/** The attempt's `deliveredAt` (host clock): the running stopwatch reads `now − startedAt`, never the entry's `since`. */
			startedAt: ms,
			/** Newest last; tool calls only. */
			steps: zod.z.array(TurnActivityStepDtoSchema).max(LIMITS.turnActivityStepsMax),
			/** Tool lines shifted out of the bound. */
			dropped: zod.z.number().int().nonnegative(),
			/** Every tool call of the turn, dropped ones included: the running 「第 N 步」 and the summary's 「N 次工具调用」. */
			toolCalls: zod.z.number().int().nonnegative(),
			/** Present once frozen with a runtime to read: this attempt's running time (pauses excluded). */
			ranMs: ms.optional()
		});
		/** Non-persistent turn board entry carried by `kind='turn'` events and `/state` (design 4.2). */
		const TurnBoardEntryDtoSchema = zod.z.object({
			operationId: id$1,
			roomId: id$1,
			botId: id$1,
			state: zod.z.enum(TURN_STATES),
			postId: id$1.optional(),
			since: ms,
			/** When the turn last changed; the bot light's 「error」 follows the bot's newest turn by this. */
			updatedAt: ms,
			/** Size of the turn's frozen catch-up; absent when empty. */
			catchUpBytes: zod.z.number().int().nonnegative().optional(),
			/** Design 008 K6: the turn's activity ring, live while delivered and frozen once terminal; absent when the turn never signalled. */
			activity: TurnActivityDtoSchema.optional(),
			/**
			* Design 011 N3: the fork line the turn runs on (1..`turns.maxForks`). Host memory only (`lineOf`), never on the
			* record: absent on a trunk turn, on a reserved entry and on every entry after a restart.
			*/
			fork: zod.z.number().int().positive().optional(),
			/**
			* Design 011 F7: why a reserved turn still waits while its bot is busy — `lines-full` (every fork taken), `no-fork`
			* (the backend cannot fork), `trunk-busy` (the trunk session is not ready to fork from yet). Derived by the host
			* from memory at every push, never stored; absent while the turn is not queued behind a busy trunk.
			*/
			queuedReason: zod.z.enum([
				"lines-full",
				"no-fork",
				"trunk-busy"
			]).optional()
		});
		/** `/state` response (design 4.2): `atSeq` is sampled before any table is read. */
		const StateDtoSchema = zod.z.object({
			epoch: zod.z.string(),
			atSeq: zod.z.number().int().nonnegative(),
			bots: zod.z.array(BotDtoSchema),
			rooms: zod.z.array(RoomSummaryDtoSchema),
			room: RoomDtoSchema.optional(),
			posts: zod.z.array(PostDtoSchema),
			items: zod.z.array(ItemDtoSchema),
			turns: zod.z.array(TurnBoardEntryDtoSchema),
			/** Worker dispatches of the selected room (BotLight `workerRunning`, design 4.3); absent when no room is selected. */
			dispatches: zod.z.array(DispatchDtoSchema).optional()
		});
		zod.z.object({
			post: PostDtoSchema,
			/** Bots this post woke (decision 10: one turn per id). */
			audience: zod.z.array(id$1),
			/** Bots dropped from the audience because they are paused (shown as a hint). */
			paused: zod.z.array(id$1),
			turns: zod.z.array(zod.z.object({
				operationId: id$1,
				botId: id$1
			}))
		});
		const ResourcePageSchema = zod.z.discriminatedUnion("kind", [
			zod.z.object({
				kind: zod.z.literal("post"),
				roomId: id$1,
				posts: zod.z.array(PostDtoSchema),
				nextBeforeSeq: zod.z.number().int().positive().optional()
			}),
			zod.z.object({
				kind: zod.z.literal("item"),
				item: ItemDtoSchema
			}),
			zod.z.object({
				kind: zod.z.literal("turn"),
				turn: TurnDtoSchema
			}),
			zod.z.object({
				kind: zod.z.literal("bot"),
				bot: BotDtoSchema,
				soul: zod.z.string().optional(),
				memory: zod.z.string().optional()
			}),
			zod.z.object({
				kind: zod.z.literal("room"),
				room: RoomDtoSchema
			}),
			zod.z.object({
				kind: zod.z.literal("dispatch"),
				dispatch: DispatchDtoSchema
			})
		]);
		const PingDtoSchema = zod.z.object({
			ok: zod.z.literal(true),
			version: zod.z.string(),
			epoch: zod.z.string()
		});
		// shared/protocol/events.ts
		/**
		* SSE events (design 4.2, 4.4, F20, F30). One ring buffer, one cursor per connection.
		* Wire shape: `id: <epoch>:<seq>`, `event: <type>`, `data: <json>`.
		*/
		const seq = zod.z.number().int().nonnegative();
		/** Marks a `(kind, id)` — or `(post, roomId)` — as stale in the client store; the store refetches. */
		const ChangeEventDtoSchema = zod.z.object({
			type: zod.z.literal("change"),
			epoch: zod.z.string(),
			seq,
			kind: zod.z.enum(RESOURCE_KINDS),
			/** Resource id for every kind except `post` (keyed by `roomId`). */
			id: zod.z.string().optional(),
			roomId: zod.z.string().optional(),
			/** `kind='room'` is not persisted: the summary rides the event (design 4.2). */
			summary: RoomSummaryDtoSchema.optional(),
			/** `kind='turn'` is not persisted: the board entry rides the event. */
			turn: TurnBoardEntryDtoSchema.optional(),
			/**
			* Design 002: the record is gone for good (a deleted room / bot and everything that went with it).
			* The client drops it from its caches and never refetches it — a refetch would 400 per record.
			*/
			removed: zod.z.literal(true).optional()
		});
		/** Sent when a cursor fell behind the ring's oldest event (F20); the client refetches `/state`. */
		const ResyncEventDtoSchema = zod.z.object({
			type: zod.z.literal("resync"),
			epoch: zod.z.string(),
			seq
		});
		/** Keep-alive frame so a quiet host still proves the stream is alive (design S0 signal). */
		const PingEventDtoSchema = zod.z.object({
			type: zod.z.literal("ping"),
			epoch: zod.z.string(),
			seq,
			at: zod.z.number().int().nonnegative()
		});
		const SseEventDtoSchema = zod.z.discriminatedUnion("type", [
			ChangeEventDtoSchema,
			ResyncEventDtoSchema,
			PingEventDtoSchema
		]);
		function eventId(epoch, at) {
			return `${epoch}:${at}`;
		}
		// shared/protocol/errors.ts
		/**
		* Error codes crossing the Facade / HTTP boundary (design 3.4 failure semantics, A5).
		* Facade methods throw `BotRoomsError`; host/api maps the code to an HTTP status and `{code}` body.
		*/
		const ERROR_CODES = [
			"MentionInvalid",
			"MentionAmbiguous",
			"TextTooLong",
			"HistoryUnreadable",
			"GlobalTurnQueueFull",
			"RoomQueueFull",
			"RoomNotFound",
			"RoomFull",
			"TooManyRooms",
			"NotMember",
			"RoomNameTaken",
			"BotNotFound",
			"NameTaken",
			"TooManyBots",
			"BotInRoom",
			"PostNotFound",
			"PostTooLarge",
			"InvalidCardTransition",
			"TurnNotFound",
			"InternalError",
			"NotAddressee",
			"AlreadyAnswered",
			"UnknownApproval",
			"AlreadyResolved",
			"DuplicateApproval",
			"AlreadyDecided",
			"UnknownQuestion",
			"ItemNotFound",
			"ItemClosed",
			"NotOwner",
			"ItemHasOpenWork",
			"AskClosed",
			"UnknownDispatch",
			"AlreadyReported",
			"InvalidOutcome",
			"TooManyWorkers",
			"FollowUpLimit",
			"NotYourRepo",
			"NoDefaultWorkingDir",
			"WorktreeFailed",
			"MemoryWriteFailed",
			"SoulTooLong",
			"BackendUnavailable",
			"badToken",
			"unauthorized",
			"storageUnavailable",
			"invalidRequest",
			"internal"
		];
		function isErrorCode(value) {
			return typeof value === "string" && ERROR_CODES.includes(value);
		}
		// shared/protocol/routes.ts
		/**
		* HTTP route paths (design 3.4 `host/api` rows). All paths are absolute from the host root; the
		* browser passes them through `ctx.betterSidebar.hostRouteUrl` (design 3.3).
		*/
		const ROUTES = {
			/** S0 liveness probe. */
			ping: `${API_PREFIX}/ping`,
			/** POST JSON command envelope. */
			cmd: `${API_PREFIX}/cmd`,
			/** GET snapshot; `atSeq` sampled before any table read (C6). */
			state: `${API_PREFIX}/state`,
			/** GET one resource page: posts by roomId/beforeSeq, others by id. */
			resource: `${API_PREFIX}/resource`,
			/** GET SSE stream; id `<epoch>:<seq>`. */
			events: `${API_PREFIX}/events`
		};
		function stateUrl(query) {
			return `${ROUTES.state}?roomId=${encodeURIComponent(query.roomId)}`;
		}
		function resourceUrl(query) {
			const params = new URLSearchParams({ kind: query.kind });
			if (query.kind === "post") {
				params.set("roomId", query.roomId);
				if (query.beforeSeq !== void 0) params.set("beforeSeq", String(query.beforeSeq));
				if (query.limit !== void 0) params.set("limit", String(query.limit));
			} else params.set("id", query.id);
			return `${ROUTES.resource}?${params.toString()}`;
		}
		// shared/protocol/commands.ts
		/**
		* Command payloads (design 2.2 "命令编排", 3.4 Facade rows).
		*
		* Two kinds live here:
		* 1. Browser → host HTTP commands (`CommandDto`): zod-validated on arrival at `host/api`, each
		*    carries a client-minted `commandId` for the `commands` dedup table (F22).
		* 2. Host-internal executor commands (`RoomCommand`): enqueued on a room's user/system queue and
		*    run by the single room executor. Plain types only — they never cross a wire.
		*/
		const id = zod.z.string().min(1);
		const commandId = zod.z.string().min(8).max(128);
		const envelope = (type, shape) => zod.z.object({
			commandId,
			type: zod.z.literal(type),
			...shape
		});
		const CreateBotCommandSchema = envelope("bot.create", {
			name: zod.z.string().trim().min(1).max(64),
			avatarColor: zod.z.string().optional(),
			workingDirs: zod.z.array(zod.z.string()).default([]),
			agent: AgentRefDtoSchema.default({ kind: "dsh-agent" }),
			/** The bot-level permission setting; absent = not set (the default). */
			permission: AgentPermissionSettingsSchema.optional()
		});
		const UpdateBotCommandSchema = envelope("bot.update", {
			botId: id,
			patch: zod.z.object({
				name: zod.z.string().trim().min(1).max(64).optional(),
				avatarColor: zod.z.string().optional(),
				workingDirs: zod.z.array(zod.z.string()).optional(),
				paused: zod.z.boolean().optional(),
				/** The backend binding (decision 4): the built-in dsh agent loop, or an external CLI kind (`cli-acp` over ACP; `claude-code` / `ccb-dev` over stream-json). */
				agent: AgentRefDtoSchema.optional(),
				/** The bot-level permission setting; `null` clears it (back to not set), absent leaves it alone. */
				permission: AgentPermissionSettingsSchema.nullable().optional()
			})
		});
		const ImportBotCommandSchema = envelope("bot.import", {
			botId: id,
			soul: zod.z.string().max(LIMITS.soulMax).optional(),
			memory: zod.z.string().max(LIMITS.memoryDeltaMax).optional(),
			skills: zod.z.array(zod.z.object({
				name: zod.z.string(),
				content: zod.z.string()
			})).optional()
		});
		const CreateRoomCommandSchema = envelope("room.create", {
			name: zod.z.string().trim().min(1).max(64),
			memberIds: zod.z.array(id).max(LIMITS.membersPerRoomMax).default([]),
			/** Chosen by hand at creation (product rule); no implicit default beyond `mentions`. */
			replyMode: zod.z.enum(REPLY_MODES).default("mentions"),
			designatedBotId: id.optional(),
			defaultWorkingDir: zod.z.string().optional()
		});
		const PostCommandSchema = envelope("room.post", {
			roomId: id,
			text: zod.z.string().max(LIMITS.postTextMax),
			/** The bot reply this post quotes (「引用」); the host refuses anything but a bot message of the same room. */
			replyToPostId: id.optional()
		});
		/**
		* Design 002: deletes a room and everything under it (posts, turns, items, mails, dispatch records);
		* running turns and workers are cancelled first. Throws RoomNotFound. Never enters the executor —
		* the API calls the Facade directly (like `room.markRead`).
		*/
		const RemoveRoomCommandSchema = envelope("room.remove", { roomId: id });
		/**
		* Design 004 K2: clears a room's chat history the Orca way — nothing is deleted, the room gets a clear point
		* (`Room.clearPoint`), the client folds what came before it and the bots' catch-up only reads what comes after.
		* Running turns and workers are cancelled first, every member's session of this room is closed and forgotten.
		* Throws RoomNotFound. Never enters the executor — the API calls the Facade directly (like `room.remove`).
		* There is no undo: a fresh commandId per click is the only defence (the confirm layer).
		*/
		const ClearRoomHistoryCommandSchema = envelope("room.clearHistory", { roomId: id });
		/**
		* Design 002: deletes a bot's record, backend session and approval allowlist; its home directory
		* (SOUL / MEMORY / skills) and history posts stay. Throws BotNotFound / BotInRoom (a member of any
		* room cannot be removed). The message of a `BotInRoom` lists the room names.
		*/
		const RemoveBotCommandSchema = envelope("bot.remove", { botId: id });
		const MarkReadCommandSchema = envelope("room.markRead", { roomId: id });
		const AddMemberCommandSchema = envelope("room.addMember", {
			roomId: id,
			botId: id,
			/** The room's setting for this member at join time; absent = inherit (the same as joining without one). */
			permission: MemberPermissionSchema.optional()
		});
		const RemoveMemberCommandSchema = envelope("room.removeMember", {
			roomId: id,
			botId: id
		});
		/**
		* The room's permission setting for one member bot (inherit / send nothing / send these). `{ inherit: true }` is
		* also how a setting is cleared: an inheriting member is stored like one that never had a setting. Throws
		* RoomNotFound / NotMember / invalidRequest.
		*/
		const SetMemberPermissionCommandSchema = envelope("room.setMemberPermission", {
			roomId: id,
			botId: id,
			permission: MemberPermissionSchema
		});
		const SetReplyModeCommandSchema = envelope("room.setReplyMode", {
			roomId: id,
			mode: zod.z.enum(REPLY_MODES),
			designatedBotId: id.optional()
		});
		const SetDefaultWorkingDirCommandSchema = envelope("room.setDefaultWorkingDir", {
			roomId: id,
			path: zod.z.string().optional()
		});
		const RetryTurnCommandSchema = envelope("turn.retry", { operationId: id });
		const RetryHandoffCommandSchema = envelope("handoff.retry", { turnOpId: id });
		/**
		* A human stops one running turn from the stream (#27): a delivered turn is aborted through the backend (its
		* turn-finished carries `cancelled by user`, the 「已取消」 notice and — for a hand-off — the receipt to the asker,
		* design 009), a reserved one settles `cancelled` at once. Same id as `turn.retry`. Throws TurnNotFound.
		*/
		const CancelTurnCommandSchema = envelope("turn.cancel", { operationId: id });
		/** A human creates a work item for a bot owner; the bot-side `bot-rooms_item_*` tools are the L4 mirror. */
		const CreateItemCommandSchema = envelope("item.create", {
			roomId: id,
			ownerBotId: id,
			title: zod.z.string().trim().min(1).max(LIMITS.itemTitleMax),
			doneMeans: zod.z.string().max(LIMITS.itemTextMax).optional()
		});
		/**
		* A human's answer to a question card: exactly one entry per question of the ask, in question
		* order (so the bound is the question bound). Single choice → the label; multi choice → the chosen
		* labels joined by 「、」; with more than one question each entry is `prompt → choices`
		* (`quickReplyText`, `answerEntries` in `shared/domain/items.ts`). The card's `answer` and the
		* item's `commented` event carry the same list.
		*
		* S2 (backward compatible): `itemId` names an item question card; `postId` names a turn question
		* card (a ccb-dev / claude-code AskUserQuestion, no item behind it). Exactly one of them. A turn
		* card also carries `choices` (the raw picks per question, so the agent gets the labels unmunged)
		* and may be dismissed (`reject`) instead of answered.
		*/
		const AnswerQuestionCommandSchema = envelope("item.answer", {
			itemId: id.optional(),
			postId: id.optional(),
			answers: zod.z.array(zod.z.string().min(1)).max(LIMITS.askQuestionsMax).default([]),
			/** Raw picks per question, in question order (same shape as the card's choices); a multi-choice answer is an array of labels. */
			choices: zod.z.array(zod.z.array(zod.z.string().min(1)).min(1).max(LIMITS.askOptionsMax)).max(LIMITS.askQuestionsMax).optional(),
			/** The human dismissed a turn question card: the agent is denied, with `reason` when given. */
			reject: zod.z.boolean().optional(),
			reason: zod.z.string().max(LIMITS.itemTextMax).optional()
		}).refine((value) => value.itemId === void 0 !== (value.postId === void 0), {
			message: "exactly one of itemId / postId",
			path: ["postId"]
		}).refine((value) => value.itemId === void 0 || value.reject !== true && value.choices === void 0 && value.reason === void 0, {
			message: "reject / choices / reason name a turn question card (postId)",
			path: ["reject"]
		}).refine((value) => value.reject === true || value.answers.length > 0, {
			message: "answers must hold one entry per question",
			path: ["answers"]
		}).refine((value) => value.reject === true || value.reason === void 0, {
			message: "reason goes with reject",
			path: ["reason"]
		});
		/**
		* F26 / F32 「重发」: a wake the pump gave up on (`mail.state === 'failed'`) is owed again with
		* `attempts = 0`, so the pump retries it up to `mailRetryMax` more times. Only a failed mail can be
		* resent (anything else answers `invalidRequest`), which keeps one click = one bounded round.
		*/
		const ResendItemWakeCommandSchema = envelope("item.resend", {
			itemId: id,
			eventId: id
		});
		const TransitionItemCommandSchema = envelope("item.transition", {
			itemId: id,
			to: zod.z.enum([
				"planned",
				"working",
				"waiting",
				"needs_you",
				"done",
				"canceled"
			]),
			note: zod.z.string().max(LIMITS.itemTextMax).optional(),
			force: zod.z.boolean().optional()
		});
		const DecideApprovalCommandSchema = envelope("approval.decide", {
			callId: id,
			decision: zod.z.enum(APPROVAL_DECISIONS),
			alwaysAllow: zod.z.boolean().optional()
		});
		/**
		* A human ends a running dispatch from its worker card: the worker is cancelled (its process ends,
		* nothing is reported for it), the dispatch becomes `failed` with the reason and the card `terminated`
		* — the F12 settlement, by hand. A dispatch that already settled answers `AlreadyReported`.
		*/
		const CancelDispatchCommandSchema = envelope("dispatch.cancel", {
			dispatchId: id,
			reason: zod.z.string().max(LIMITS.itemTextMax).optional()
		});
		const CommandDtoSchema = zod.z.discriminatedUnion("type", [
			CreateBotCommandSchema,
			UpdateBotCommandSchema,
			ImportBotCommandSchema,
			CreateRoomCommandSchema,
			PostCommandSchema,
			MarkReadCommandSchema,
			AddMemberCommandSchema,
			RemoveMemberCommandSchema,
			SetReplyModeCommandSchema,
			SetDefaultWorkingDirCommandSchema,
			SetMemberPermissionCommandSchema,
			RemoveRoomCommandSchema,
			RemoveBotCommandSchema,
			ClearRoomHistoryCommandSchema,
			RetryTurnCommandSchema,
			RetryHandoffCommandSchema,
			CancelDispatchCommandSchema,
			CancelTurnCommandSchema,
			CreateItemCommandSchema,
			AnswerQuestionCommandSchema,
			ResendItemWakeCommandSchema,
			TransitionItemCommandSchema,
			DecideApprovalCommandSchema
		]);
		/** Result kinds a command may return; `post` returns the full post result, most others return void. */
		const CommandResultSchema = zod.z.discriminatedUnion("type", [
			zod.z.object({ type: zod.z.literal("void") }),
			zod.z.object({
				type: zod.z.literal("bot"),
				id
			}),
			zod.z.object({
				type: zod.z.literal("room"),
				id,
				degraded: zod.z.boolean().optional()
			}),
			zod.z.object({
				type: zod.z.literal("item"),
				id
			}),
			zod.z.object({
				type: zod.z.literal("post"),
				postId: id,
				audience: zod.z.array(id),
				paused: zod.z.array(id),
				turns: zod.z.array(zod.z.object({
					operationId: id,
					botId: id
				}))
			})
		]);
		zod.z.object({ command: CommandDtoSchema });
		const CommandResponseSchema = zod.z.object({
			ok: zod.z.literal(true),
			commandId,
			result: CommandResultSchema
		});
		// client/transport/http.ts
		/**
		* JSON commands and reads against `host/api` (design 3.4 HTTP rows, F21, F22). Every request
		* carries the same-origin cookie (`credentials:'include'`, dsh file-upload precedent
		* packages/client/file-upload/src/client/runtime.ts:134-140); the host authenticates with
		* `auth:'required'` (webserver/src/index.ts:124,781). Non-2xx bodies are `{code, message?}`.
		*/
		/** A failed exchange: `status` is the HTTP status (0 = network / decode failure), `code` the host's error code. */
		var TransportError = class extends Error {
			status;
			code;
			constructor(status, code, message) {
				super(message ?? (code === void 0 ? `HTTP ${String(status)}` : `${code} (HTTP ${String(status)})`));
				this.name = "TransportError";
				this.status = status;
				this.code = code;
			}
		};
		/** `{code, message?}` of a non-2xx body (design 3.4 HTTP row); an empty or plain-text body yields `{}`. */
		async function readErrorBody(response) {
			try {
				const text = await response.text();
				if (text === "") return {
					code: void 0,
					message: void 0
				};
				const body = JSON.parse(text);
				if (typeof body !== "object" || body === null) return {
					code: void 0,
					message: void 0
				};
				return {
					code: isErrorCode(body.code) ? body.code : void 0,
					message: typeof body.message === "string" ? body.message : void 0
				};
			} catch {
				return {
					code: void 0,
					message: void 0
				};
			}
		}
		/** One JSON exchange with the shared cookie and the `{code}` error envelope. */
		async function requestJson(fetchImpl, url, schema, init = {}) {
			let response;
			try {
				response = await fetchImpl(url, {
					...init,
					credentials: "include",
					headers: {
						Accept: "application/json",
						...init.headers ?? {}
					}
				});
			} catch (error) {
				throw new TransportError(0, void 0, `network error: ${String(error)}`);
			}
			if (!response.ok) {
				const body = await readErrorBody(response);
				throw new TransportError(response.status, body.code, body.message);
			}
			let json;
			try {
				json = await response.json();
			} catch (error) {
				throw new TransportError(0, void 0, `malformed JSON body: ${String(error)}`);
			}
			const parsed = schema.safeParse(json);
			if (!parsed.success) throw new TransportError(response.status, "invalidRequest", `response failed schema validation: ${parsed.error.message}`);
			return parsed.data;
		}
		function createHttp(options) {
			const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
			const url = (path) => options.resolve(path);
			return {
				ping: () => requestJson(fetchImpl, url(ROUTES.ping), PingDtoSchema),
				state: (roomId) => requestJson(fetchImpl, url(roomId === void 0 ? ROUTES.state : stateUrl({ roomId })), StateDtoSchema),
				resource: (query) => requestJson(fetchImpl, url(resourceUrl(query)), ResourcePageSchema),
				command: (command) => requestJson(fetchImpl, url(ROUTES.cmd), CommandResponseSchema, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ command })
				})
			};
		}
		// client/store/state.ts
		/**
		* The posts of a room the snapshot does not carry. `useClientState` selectors must hand React the
		* same reference for an unchanged value (`useSyncExternalStore` re-renders until two reads agree);
		* a fresh `[]` per read crashed the whole `main` slot with React #185 on the real dsh the first
		* time a room without posts was opened.
		*/
		const NO_ITEMS = Object.freeze([]);
		const NO_POSTS = Object.freeze([]);
		/** The same rule for the dispatch list of the selected room: one frozen empty array, never a fresh `[]` per read. */
		const NO_DISPATCHES = Object.freeze([]);
		const initialClientState = Object.freeze({
			connection: "idle",
			reconnectAttempt: 0,
			epoch: void 0,
			atSeq: void 0,
			lastSeq: void 0,
			snapshotInFlight: false,
			needsResync: false,
			resyncSeq: void 0,
			rooms: [],
			bots: [],
			currentRoomId: void 0,
			room: void 0,
			posts: /* @__PURE__ */ new Map(),
			items: /* @__PURE__ */ new Map(),
			turns: /* @__PURE__ */ new Map(),
			quotes: /* @__PURE__ */ new Map(),
			expandedClears: /* @__PURE__ */ new Map(),
			dispatches: NO_DISPATCHES,
			dirty: /* @__PURE__ */ new Set(),
			pending: [],
			lastPingAt: void 0,
			error: void 0
		});
		function dirtyKey(kind, id) {
			return `${kind}:${id}`;
		}
		/** Parses a `dirty` entry; `post` refs carry the roomId as `id`. */
		function parseDirtyKey(key) {
			const at = key.indexOf(":");
			if (at <= 0) return void 0;
			const kind = key.slice(0, at);
			const id = key.slice(at + 1);
			if (id === "") return void 0;
			if (kind === "post" || kind === "item" || kind === "turn" || kind === "bot" || kind === "room" || kind === "dispatch") return {
				kind,
				id
			};
		}
		// client/store/reducer.ts
		/**
		* Pure state transitions (design 4.2 read path, C6). Nothing here does IO: the controller feeds
		* `/state` snapshots, wire events and `/resource` pages in, React reads the result out.
		*/
		/**
		* Design 004 §4.4 / K7: every `RoomDto` that carries a `clearPoint` records `{ seq, expanded: false }` for its
		* room; the same `seq` as the cached one keeps the same reference (and the person's `expanded` flag), a new
		* seq (cleared again) is folded again. A room without a clear point leaves the map alone — the entry of an
		* earlier clear point is never dropped by a DTO, only by `dropRoom` (a clear cannot be undone host-side).
		*/
		function recordClearPoint(cached, room) {
			const seq = room?.clearPoint?.seq;
			if (room === void 0 || seq === void 0 || cached.get(room.id)?.seq === seq) return cached;
			return new Map(cached).set(room.id, {
				seq,
				expanded: false
			});
		}
		function upsert(list, item, key) {
			const index = list.findIndex((entry) => key(entry) === key(item));
			if (index < 0) return [...list, item];
			if (list[index] === item) return list;
			return [
				...list.slice(0, index),
				item,
				...list.slice(index + 1)
			];
		}
		/** Union by `seq`, oldest first: the tail page keeps posts the client already paged in. */
		function mergePosts(existing, incoming) {
			if (existing.length === 0) return [...incoming];
			if (incoming.length === 0) return existing;
			const bySeq = /* @__PURE__ */ new Map();
			for (const post of existing) bySeq.set(post.seq, post);
			for (const post of incoming) bySeq.set(post.seq, post);
			return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
		}
		/** Marks a snapshot fetch in flight: wire events buffer until `applySnapshot` lands (C6). */
		function beginSnapshot(state) {
			return {
				...state,
				snapshotInFlight: true,
				pending: []
			};
		}
		/**
		* Applies `/state`: replaces the trees, then replays buffered events newer than `atSeq`. Without a
		* `roomId` (nothing selected yet) only the global part lands: bots, room summaries, watermarks.
		*/
		function applySnapshot(state, snapshot, roomId) {
			const sameEpoch = state.epoch === void 0 || state.epoch === snapshot.epoch;
			const pending = sameEpoch ? state.pending : [];
			const posts = new Map(state.posts);
			const items = new Map(state.items);
			const turns = new Map(state.turns);
			if (roomId !== void 0) {
				posts.set(roomId, snapshot.posts);
				items.set(roomId, snapshot.items);
				for (const [key, entry] of turns) if (entry.roomId === roomId) turns.delete(key);
			}
			for (const entry of snapshot.turns) turns.set(entry.operationId, entry);
			let next = {
				...state,
				epoch: snapshot.epoch,
				atSeq: snapshot.atSeq,
				snapshotInFlight: false,
				needsResync: sameEpoch && (state.resyncSeq ?? 0) > snapshot.atSeq,
				resyncSeq: sameEpoch ? state.resyncSeq : void 0,
				rooms: snapshot.rooms,
				bots: snapshot.bots,
				...roomId === void 0 ? {} : {
					currentRoomId: state.currentRoomId ?? roomId,
					room: snapshot.room
				},
				posts,
				items,
				turns,
				expandedClears: recordClearPoint(state.expandedClears, snapshot.room),
				...roomId !== void 0 && snapshot.dispatches !== void 0 ? { dispatches: snapshot.dispatches } : {},
				pending: [],
				error: void 0
			};
			const selected = next.currentRoomId;
			if (selected !== void 0 && !next.rooms.some((room) => room.id === selected)) next = dropRoom(next, selected);
			let expected = snapshot.atSeq;
			for (const event of [...pending].sort((a, b) => a.seq - b.seq)) {
				if (event.seq <= snapshot.atSeq || event.type !== "change") continue;
				if (event.seq > expected + 1) next = {
					...next,
					needsResync: true
				};
				expected = event.seq;
				next = applyChange({
					...next,
					lastSeq: Math.max(next.lastSeq ?? 0, event.seq)
				}, event);
			}
			return next;
		}
		function applyEvent(state, event) {
			if (state.epoch === void 0) state = {
				...state,
				epoch: event.epoch
			};
			else if (event.epoch !== state.epoch) return {
				...state,
				epoch: event.epoch,
				lastSeq: void 0,
				atSeq: void 0,
				resyncSeq: void 0,
				pending: [],
				needsResync: true,
				error: "host restarted; refreshing"
			};
			if (event.type === "resync") return {
				...state,
				needsResync: true,
				resyncSeq: Math.max(state.resyncSeq ?? 0, event.seq)
			};
			if (event.type === "ping") return {
				...state,
				lastPingAt: event.at
			};
			const watermark = Math.max(state.lastSeq ?? -1, state.atSeq ?? -1);
			if (event.seq <= watermark) return state;
			const gap = watermark >= 0 && event.seq > watermark + 1;
			const next = {
				...state,
				lastSeq: event.seq,
				needsResync: state.needsResync || gap
			};
			if (state.atSeq === void 0 || state.snapshotInFlight) {
				if (state.pending.length >= 1024) return {
					...next,
					needsResync: true
				};
				return {
					...next,
					pending: [...state.pending, event]
				};
			}
			return applyChange(next, event);
		}
		function applyChange(state, event) {
			if (event.removed === true) return applyRemoved(state, event);
			const dirty = new Set(state.dirty);
			switch (event.kind) {
				case "post":
					dirty.add(dirtyKey("post", event.roomId ?? ""));
					return {
						...state,
						dirty
					};
				case "item":
					dirty.add(dirtyKey("item", event.id ?? ""));
					return {
						...state,
						dirty
					};
				case "dispatch":
					dirty.add(dirtyKey("dispatch", event.id ?? ""));
					return {
						...state,
						dirty
					};
				case "bot":
					dirty.add(dirtyKey("bot", event.id ?? ""));
					return {
						...state,
						dirty
					};
				case "room":
					if (event.id === state.currentRoomId) dirty.add(dirtyKey("room", event.id ?? ""));
					if (event.summary === void 0) {
						dirty.add(dirtyKey("room", event.id ?? ""));
						return {
							...state,
							dirty
						};
					}
					return {
						...state,
						dirty,
						rooms: upsert(state.rooms, event.summary, (room) => room.id)
					};
				case "turn": {
					if (event.turn === void 0) {
						dirty.add(dirtyKey("turn", event.id ?? ""));
						return {
							...state,
							dirty
						};
					}
					const turns = new Map(state.turns);
					turns.set(event.turn.operationId, event.turn);
					return {
						...state,
						dirty,
						turns
					};
				}
			}
		}
		/**
		* Design 002: a `removed` event means the record is gone for good (a deleted room / bot and the
		* records that went with it). It never marks dirty — the refetch would 400 once per record and be
		* retried five times — the record leaves the caches here instead.
		*/
		function applyRemoved(state, event) {
			switch (event.kind) {
				case "room": return event.id === void 0 ? state : dropRoom(state, event.id);
				case "bot": return event.id === void 0 ? state : dropBot(state, event.id);
				case "turn": return dropTurn(state, event.id);
				case "item": return dropItem(state, event.id);
				case "dispatch": return dropDispatch(state, event.id);
				case "post": return event.roomId === void 0 ? state : dropPosts(state, event.roomId);
			}
		}
		function withoutKeys(map, keys) {
			if (!keys.some((key) => map.has(key))) return map;
			const next = new Map(map);
			for (const key of keys) next.delete(key);
			return next;
		}
		function withoutKey(map, key) {
			return withoutKeys(map, [key]);
		}
		function withoutDirty(dirty, keys) {
			let next;
			for (const key of keys) {
				if (!dirty.has(key)) continue;
				next ??= new Set(dirty);
				next.delete(key);
			}
			return next ?? dirty;
		}
		/** The dirty marks of everything under `roomId`: a refetch of a deleted record can only fail. */
		function dirtyKeysOfRoom(state, roomId) {
			const keys = [dirtyKey("room", roomId), dirtyKey("post", roomId)];
			for (const [operationId, entry] of state.turns) if (entry.roomId === roomId) keys.push(dirtyKey("turn", operationId));
			for (const item of state.items.get(roomId) ?? []) keys.push(dirtyKey("item", item.id));
			for (const dispatch of state.dispatches) if (dispatch.roomId === roomId) keys.push(dirtyKey("dispatch", dispatch.id));
			return keys;
		}
		/**
		* The room leaves the list; when it is the selected one, the selection and everything cached for
		* it go too (posts / items / turns / quotes / dispatches) — the centre column falls back to 「选择左侧房间」.
		*/
		function dropRoom(state, roomId) {
			const current = state.currentRoomId === roomId;
			const posts = withoutKey(state.posts, roomId);
			const items = withoutKey(state.items, roomId);
			const quotes = withoutKey(state.quotes, roomId);
			const expandedClears = withoutKey(state.expandedClears, roomId);
			const ownTurns = [...state.turns].filter(([, entry]) => entry.roomId === roomId).map(([operationId]) => operationId);
			const turns = ownTurns.length === 0 ? state.turns : withoutKeys(state.turns, ownTurns);
			const rooms = state.rooms.some((room) => room.id === roomId) ? state.rooms.filter((room) => room.id !== roomId) : state.rooms;
			const dirty = withoutDirty(state.dirty, dirtyKeysOfRoom(state, roomId));
			if (!current && rooms === state.rooms && posts === state.posts && items === state.items && quotes === state.quotes && expandedClears === state.expandedClears && turns === state.turns && dirty === state.dirty) return state;
			return {
				...state,
				rooms,
				posts,
				items,
				turns,
				quotes,
				expandedClears,
				dirty,
				...current ? {
					currentRoomId: void 0,
					room: void 0,
					dispatches: NO_DISPATCHES
				} : {}
			};
		}
		/** The bot leaves the list; the selected room's roster drops it (a bot in a room is never deleted, this is the fallback). */
		function dropBot(state, botId) {
			const bots = state.bots.some((bot) => bot.id === botId) ? state.bots.filter((bot) => bot.id !== botId) : state.bots;
			const dirty = withoutDirty(state.dirty, [dirtyKey("bot", botId)]);
			const room = state.room?.memberIds.includes(botId) === true ? {
				...state.room,
				memberIds: state.room.memberIds.filter((id) => id !== botId)
			} : state.room;
			if (bots === state.bots && dirty === state.dirty && room === state.room) return state;
			return {
				...state,
				bots,
				dirty,
				room
			};
		}
		function dropTurn(state, operationId) {
			if (operationId === void 0) return state;
			const turns = withoutKey(state.turns, operationId);
			const dirty = withoutDirty(state.dirty, [dirtyKey("turn", operationId)]);
			if (turns === state.turns && dirty === state.dirty) return state;
			return {
				...state,
				turns,
				dirty
			};
		}
		/** Items are cached per room; the event carries the item id only, so every room's list is searched. */
		function dropItem(state, itemId) {
			if (itemId === void 0) return state;
			const nextItems = new Map(state.items);
			let changed = false;
			for (const [roomId, list] of state.items) {
				if (!list.some((item) => item.id === itemId)) continue;
				nextItems.set(roomId, list.filter((item) => item.id !== itemId));
				changed = true;
			}
			const items = changed ? nextItems : state.items;
			const dirty = withoutDirty(state.dirty, [dirtyKey("item", itemId)]);
			if (items === state.items && dirty === state.dirty) return state;
			return {
				...state,
				items,
				dirty
			};
		}
		function dropDispatch(state, dispatchId) {
			if (dispatchId === void 0) return state;
			const dispatches = state.dispatches.filter((dispatch) => dispatch.id !== dispatchId);
			const dirty = withoutDirty(state.dirty, [dirtyKey("dispatch", dispatchId)]);
			if (dispatches.length === state.dispatches.length && dirty === state.dirty) return state;
			return {
				...state,
				dispatches: dispatches.length === 0 ? NO_DISPATCHES : dispatches,
				dirty
			};
		}
		/** A deleted posts chunk names its room only; the room's cached posts cannot be told apart, so the list goes. */
		function dropPosts(state, roomId) {
			const posts = withoutKey(state.posts, roomId);
			const dirty = withoutDirty(state.dirty, [dirtyKey("post", roomId)]);
			if (posts === state.posts && dirty === state.dirty) return state;
			return {
				...state,
				posts,
				dirty
			};
		}
		/**
		* A `TurnDto` carries no ring (design 008 N3: memory only), so a dirty refetch would drop the summary of a turn
		* that still has one on the host; the previous entry's `activity` is carried over. The host removes a ring
		* through a full `kind='turn'` event without the key (`reducer.ts` case `'turn'`), never through a refetch.
		*/
		function boardEntryOf(turn, previous) {
			return {
				updatedAt: turn.updatedAt,
				operationId: turn.operationId,
				roomId: turn.roomId,
				botId: turn.botId,
				state: turn.state,
				...turn.trigger.kind === "post" ? { postId: turn.trigger.postId } : {},
				since: turn.updatedAt,
				...previous?.activity === void 0 ? {} : { activity: previous.activity },
				...previous?.fork === void 0 ? {} : { fork: previous.fork },
				...previous?.queuedReason === void 0 ? {} : { queuedReason: previous.queuedReason }
			};
		}
		function summaryOf(room, previous) {
			return {
				id: room.id,
				name: room.name,
				memberCount: room.memberIds.length,
				replyMode: room.replyMode,
				...room.designatedBotId === void 0 ? {} : { designatedBotId: room.designatedBotId },
				...room.defaultWorkingDir === void 0 ? {} : { defaultWorkingDir: room.defaultWorkingDir },
				unread: previous?.unread ?? 0,
				postCount: previous?.postCount ?? 0,
				lastSeq: previous?.lastSeq ?? 0,
				...previous?.lastAt === void 0 ? {} : { lastAt: previous.lastAt }
			};
		}
		/** Applies one `/resource` page and clears its dirty mark. */
		function applyResource(state, page) {
			const dirty = new Set(state.dirty);
			switch (page.kind) {
				case "post": {
					dirty.delete(dirtyKey("post", page.roomId));
					const posts = new Map(state.posts);
					posts.set(page.roomId, mergePosts(state.posts.get(page.roomId) ?? [], page.posts));
					return {
						...state,
						dirty,
						posts
					};
				}
				case "item": {
					dirty.delete(dirtyKey("item", page.item.id));
					const items = new Map(state.items);
					items.set(page.item.roomId, upsert(state.items.get(page.item.roomId) ?? [], page.item, (item) => item.id));
					return {
						...state,
						dirty,
						items
					};
				}
				case "turn": {
					dirty.delete(dirtyKey("turn", page.turn.operationId));
					const turns = new Map(state.turns);
					turns.set(page.turn.operationId, boardEntryOf(page.turn, state.turns.get(page.turn.operationId)));
					return {
						...state,
						dirty,
						turns
					};
				}
				case "bot":
					dirty.delete(dirtyKey("bot", page.bot.id));
					return {
						...state,
						dirty,
						bots: upsert(state.bots, page.bot, (bot) => bot.id)
					};
				case "room": {
					dirty.delete(dirtyKey("room", page.room.id));
					const rooms = upsert(state.rooms, summaryOf(page.room, state.rooms.find((room) => room.id === page.room.id)), (room) => room.id);
					return {
						...state,
						dirty,
						rooms,
						room: state.currentRoomId === page.room.id ? page.room : state.room,
						expandedClears: recordClearPoint(state.expandedClears, page.room)
					};
				}
				case "dispatch":
					dirty.delete(dirtyKey("dispatch", page.dispatch.id));
					if (page.dispatch.roomId !== state.currentRoomId) return {
						...state,
						dirty
					};
					return {
						...state,
						dirty,
						dispatches: upsert(state.dispatches, page.dispatch, (dispatch) => dispatch.id)
					};
			}
		}
		/** Switches the current room; its `RoomDto` arrives with the next snapshot, cached posts stay. */
		function selectRoom(state, roomId) {
			return {
				...state,
				currentRoomId: roomId,
				room: void 0
			};
		}
		function setConnection(state, patch) {
			return {
				...state,
				...patch
			};
		}
		/** 「引用」: the composer of `roomId` now quotes `quote` (one per room; a second pick replaces the first). */
		function setQuote(state, roomId, quote) {
			return {
				...state,
				quotes: new Map(state.quotes).set(roomId, quote)
			};
		}
		function clearQuote(state, roomId) {
			if (!state.quotes.has(roomId)) return state;
			const quotes = new Map(state.quotes);
			quotes.delete(roomId);
			return {
				...state,
				quotes
			};
		}
		/**
		* Design 004 K7 「点击展开」: the fold of `roomId`'s cached clear point is unfolded. Without a cached clear
		* point, or already unfolded, the state is returned as is (no churn for `useSyncExternalStore`).
		*/
		function expandClear(state, roomId) {
			const cached = state.expandedClears.get(roomId);
			if (cached === void 0 || cached.expanded) return state;
			return {
				...state,
				expandedClears: new Map(state.expandedClears).set(roomId, {
					seq: cached.seq,
					expanded: true
				})
			};
		}
		/**
		* 「收起」 (user feedback 2026-12-17: an unfolded history had no way back): the fold of `roomId`'s cached clear
		* point folds again. Without a cached clear point, or already folded, the state is returned as is. The entry is a
		* new object so the `expandedClears.get(roomId)` selector re-renders.
		*/
		function collapseClear(state, roomId) {
			const cached = state.expandedClears.get(roomId);
			if (cached === void 0 || !cached.expanded) return state;
			return {
				...state,
				expandedClears: new Map(state.expandedClears).set(roomId, {
					seq: cached.seq,
					expanded: false
				})
			};
		}
		/**
		* Design 004 §4.5 「跳转配合」 for `QuoteBlock.jump` / ItemsTab 「在消息流作答」: unfolds the fold only when the
		* target post lies in it (`seq <=` the cached clear point's seq). A target that is not loaded cannot be
		* judged (the caller's `scrollToPost` toasts as before); a target after the clear point needs no unfold.
		*/
		function expandClearPost(state, roomId, postId) {
			const cached = state.expandedClears.get(roomId);
			const post = cached === void 0 ? void 0 : state.posts.get(roomId)?.find((entry) => entry.id === postId);
			if (cached === void 0 || post === void 0 || post.seq > cached.seq) return state;
			return expandClear(state, roomId);
		}
		/** Design 008 §4.1 ⑦: one turn's board entry by id — the `TurnActivity` selector (a Map read, so the reference is stable until that entry changes). */
		function selectTurnEntry(state, operationId) {
			return state.turns.get(operationId);
		}
		/** The room's running turns (reserved / delivered), oldest first: one stream row each (the placeholder, or the activity block when the entry has a ring). */
		function selectRunningTurns(state, roomId) {
			if (roomId === void 0) return [];
			return [...state.turns.values()].filter((entry) => entry.roomId === roomId && (entry.state === "reserved" || entry.state === "delivered"));
		}
		/** BotLight `workerRunning` (design 4.3): one of the bot's dispatches is still `running` in the selected room. */
		function selectWorkerRunning(state, botId) {
			return (state.dispatches ?? NO_DISPATCHES).some((dispatch) => dispatch.botId === botId && dispatch.state === "running");
		}
		// client/store/controller.ts
		/**
		* Client store controller: owns the state tree, the `/events` loop with bounded reconnect backoff
		* (F19), the resync → `/state` refresh (F20 / F30) and the dirty → `/resource` refetch. No React
		* here; `react.ts` binds it to `useSyncExternalStore`.
		*/
		/** Reconnect backoff (F19): 1 s doubling to 30 s. */
		function reconnectDelayMs(attempt, limits = LIMITS) {
			const n = Math.max(1, Math.floor(attempt));
			return Math.min(limits.sseReconnectMaxMs, limits.sseReconnectMinMs * 2 ** Math.min(n - 1, 30));
		}
		/** `CommandDto.commandId` needs ≥ 8 chars (commands.ts); the padded form never falls below 16. */
		function mintCommandId(now = Date.now(), random = Math.random) {
			const rand = () => Math.floor(random() * 2 ** 36).toString(36).padStart(7, "0");
			return `${now.toString(36).padStart(8, "0")}-${rand()}${rand()}`;
		}
		const defaultSleep = (ms, signal) => new Promise((resolve) => {
			if (signal.aborted) {
				resolve();
				return;
			}
			const onAbort = () => {
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(() => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			}, ms);
			signal.addEventListener("abort", onAbort, { once: true });
		});
		const defaultSchedule = (callback) => {
			setTimeout(callback, 0);
		};
		function describe(error) {
			if (error instanceof TransportError) return error.message;
			if (error instanceof Error) return error.message;
			return String(error);
		}
		var ClientStore = class {
			state = initialClientState;
			listeners = /* @__PURE__ */ new Set();
			transport;
			sleep;
			schedule;
			newCommandId;
			logger;
			loop;
			flushScheduled = false;
			flushing = false;
			flushFailures = /* @__PURE__ */ new Map();
			refreshFailures = 0;
			/** Consecutive snapshots that were older than the resync asking for them (C6 makes this ≥ 1 by construction). */
			refreshRounds = 0;
			refreshQueued = false;
			retryTimer;
			constructor(deps) {
				this.transport = deps.transport;
				this.sleep = deps.sleep ?? defaultSleep;
				this.schedule = deps.schedule ?? defaultSchedule;
				this.newCommandId = deps.newCommandId ?? (() => mintCommandId());
				this.logger = deps.logger ?? console;
			}
			subscribe = (listener) => {
				this.listeners.add(listener);
				return () => {
					this.listeners.delete(listener);
				};
			};
			getSnapshot = () => this.state;
			/** Opens the event stream; the first `resync` triggers the initial snapshot. */
			start() {
				if (this.loop !== void 0) return;
				this.loop = new AbortController();
				this.run(this.loop.signal);
			}
			stop() {
				this.retryTimer?.abort();
				this.retryTimer = void 0;
				this.loop?.abort();
				this.loop = void 0;
				this.update((state) => setConnection(state, {
					connection: "idle",
					reconnectAttempt: 0
				}));
			}
			/** After 50 failed attempts (F19) the user starts the loop again from here. */
			retryConnection() {
				if (this.state.connection !== "failed") return;
				this.stop();
				this.start();
			}
			async selectRoom(roomId) {
				this.update((state) => selectRoom(state, roomId));
				await this.refresh();
			}
			/** Pages older posts into the current room (`/resource?kind=post&beforeSeq=`); design 4.2 "首屏只取尾部 200". */
			async loadOlder(roomId, beforeSeq, limit = 200) {
				const page = await this.transport.http.resource({
					kind: "post",
					roomId,
					beforeSeq,
					limit
				});
				this.update((state) => applyResource(state, page));
			}
			/** The composer of `roomId` quotes `quote` (「引用」); quoting another reply replaces it, one quote per draft. */
			setQuote(roomId, quote) {
				this.update((state) => setQuote(state, roomId, quote));
			}
			clearQuote(roomId) {
				this.update((state) => clearQuote(state, roomId));
			}
			/** SOUL.md / MEMORY.md of one bot for the editor page (`/resource?kind=bot`). */
			async readBotFiles(botId) {
				const page = await this.transport.http.resource({
					kind: "bot",
					id: botId
				});
				return page.kind === "bot" ? {
					soul: page.soul ?? "",
					memory: page.memory ?? ""
				} : {
					soul: "",
					memory: ""
				};
			}
			/** One turn with its frozen catch-up, for the 「补课」 chip under a bot reply (`/resource?kind=turn`). */
			async readTurn(operationId) {
				const page = await this.transport.http.resource({
					kind: "turn",
					id: operationId
				});
				return page.kind === "turn" ? page.turn : void 0;
			}
			/** Posts one command with a fresh `commandId`; a failed command is not retried (F22). */
			async send(input) {
				const command = {
					...input,
					commandId: this.newCommandId()
				};
				return this.transport.http.command(command);
			}
			/**
			* Design 002 `room.remove`. A `RoomNotFound` answer means it is already gone (deleted elsewhere, or
			* an event this client missed): the cache is dropped the same way and nothing is reported.
			*/
			async removeRoom(roomId) {
				await this.remove({
					type: "room.remove",
					roomId
				}, "RoomNotFound", (state) => dropRoom(state, roomId));
			}
			/** Design 002 `bot.remove`; `BotNotFound` is "already deleted", `BotInRoom` (the bot sits in a room) is refused and thrown. */
			async removeBot(botId) {
				await this.remove({
					type: "bot.remove",
					botId
				}, "BotNotFound", (state) => dropBot(state, botId));
			}
			/**
			* Design 004 K2 `room.clearHistory` (the confirm layer's red button). Nothing is patched locally: the room
			* stays, and its `RoomDto` with the new clear point arrives through the `kind='room'` refetch the rooms-row
			* write dirtied (C5 → C6). A `RoomNotFound` answer means the room was deleted elsewhere (F1): dropped like
			* `removeRoom`, nothing reported; any other refusal (503, F9 / F10) is thrown for the confirm layer to toast.
			*/
			async clearHistory(roomId) {
				await this.remove({
					type: "room.clearHistory",
					roomId
				}, "RoomNotFound", (state) => dropRoom(state, roomId));
			}
			/** Design 004 K7 「点击展开」: unfolds the fold of `roomId`'s cached clear point (a no-op without one). */
			expandClear(roomId) {
				this.update((state) => expandClear(state, roomId));
			}
			/**
			* Design 004 §4.5 「跳转配合」: a quote jump / ItemsTab 「在消息流作答」 to `postId` unfolds the fold first
			* when the target sits in it; the caller's `scrollToPost` (50 × 20 ms) waits for the re-render.
			*/
			expandClearPost(roomId, postId) {
				this.update((state) => expandClearPost(state, roomId, postId));
			}
			/** 「收起」: an unfolded history folds again (the entry reference changes, so the stream re-renders). */
			collapseClear(roomId) {
				this.update((state) => collapseClear(state, roomId));
			}
			/** The shared path of `removeRoom` / `removeBot` / `clearHistory`: send once, swallow the "already gone" code by dropping the cache. */
			async remove(input, goneCode, drop) {
				try {
					await this.send(input);
				} catch (error) {
					if (!(error instanceof TransportError) || error.code !== goneCode) throw error;
					this.update(drop);
				}
			}
			/**
			* Fetches `/state` for the current room (C6: `atSeq` sampled host-side before any table read);
			* wire events buffer until it lands. A snapshot older than the resync that asked for it is
			* followed by one more fetch. Retries are bounded (≤ 5 with backoff), then the loop reports `failed`.
			*/
			async refresh() {
				const state = this.state;
				if (state.snapshotInFlight) {
					this.refreshQueued = true;
					return;
				}
				const roomId = state.currentRoomId;
				this.update(beginSnapshot);
				try {
					const snapshot = await this.transport.http.state(roomId);
					if (roomId !== void 0 && this.state.currentRoomId !== roomId) this.update((s) => ({
						...s,
						snapshotInFlight: false,
						pending: []
					}));
					else this.update((s) => applySnapshot(s, snapshot, roomId));
					this.refreshFailures = 0;
					if (this.refreshQueued) {
						this.refreshQueued = false;
						this.refreshRounds = 0;
						this.refresh();
					} else if (this.state.needsResync) {
						this.refreshRounds += 1;
						if (this.refreshRounds < LIMITS.retryAbsoluteMax) this.refresh();
						else this.update((state) => setConnection(state, { error: "snapshot keeps lagging behind the event stream; waiting for the next change" }));
					} else {
						this.refreshRounds = 0;
						this.scheduleFlush();
					}
				} catch (error) {
					this.update((s) => setConnection({
						...s,
						snapshotInFlight: false,
						pending: []
					}, { error: describe(error) }));
					this.retryRefresh(error);
				}
			}
			async run(signal) {
				let attempt = 0;
				while (!signal.aborted) {
					const { epoch, lastSeq } = this.state;
					this.update((state) => setConnection(state, {
						connection: attempt === 0 ? "connecting" : "reconnecting",
						reconnectAttempt: attempt
					}));
					try {
						await this.transport.events({
							cursor: epoch !== void 0 && lastSeq !== void 0 ? {
								epoch,
								seq: lastSeq
							} : void 0,
							signal,
							onOpen: () => {
								attempt = 0;
								this.update((state) => setConnection(state, {
									connection: "open",
									reconnectAttempt: 0,
									error: void 0
								}));
							},
							onEvent: (message) => this.onWireEvent(message)
						});
						if (signal.aborted) return;
					} catch (error) {
						if (signal.aborted) return;
						this.update((state) => setConnection(state, { error: describe(error) }));
					}
					attempt += 1;
					if (attempt > LIMITS.sseReconnectMax) {
						this.update((state) => setConnection(state, {
							connection: "failed",
							reconnectAttempt: attempt
						}));
						return;
					}
					await this.sleep(reconnectDelayMs(attempt), signal);
				}
			}
			onWireEvent(message) {
				if (message.event !== "change" && message.event !== "resync" && message.event !== "ping") return;
				let json;
				try {
					json = JSON.parse(message.data);
				} catch {
					this.logger.warn(`bot-rooms.store: ignoring non-JSON event: ${message.data.slice(0, 120)}`);
					return;
				}
				const parsed = SseEventDtoSchema.safeParse(json);
				if (!parsed.success) {
					this.logger.warn(`bot-rooms.store: ignoring malformed event: ${parsed.error.message}`);
					return;
				}
				const before = this.state;
				this.update((state) => applyEvent(state, parsed.data));
				const after = this.state;
				if (after === before) return;
				if (after.needsResync) this.refresh();
				else if (after.dirty.size > 0) this.scheduleFlush();
			}
			scheduleFlush() {
				if (this.flushScheduled || this.state.dirty.size === 0) return;
				this.flushScheduled = true;
				this.schedule(() => {
					this.flushScheduled = false;
					this.flush();
				});
			}
			/** Refetches every dirty resource; a key failing 5 times is dropped and surfaced as an error. */
			async flush() {
				if (this.flushing) return;
				this.flushing = true;
				try {
					let deferred = false;
					for (const key of [...this.state.dirty]) {
						const ref = parseDirtyKey(key);
						if (ref === void 0) {
							this.dropDirty(key);
							continue;
						}
						try {
							const page = await this.transport.http.resource(resourceQueryOf(ref));
							if (!this.state.dirty.has(key)) {
								this.flushFailures.delete(key);
								continue;
							}
							this.flushFailures.delete(key);
							this.update((state) => applyResource(state, page));
						} catch (error) {
							const failures = (this.flushFailures.get(key) ?? 0) + 1;
							this.flushFailures.set(key, failures);
							this.logger.error(`bot-rooms.store: refetch ${key} failed (${String(failures)}): ${describe(error)}`);
							if (failures >= LIMITS.retryAbsoluteMax) {
								this.dropDirty(key);
								this.update((state) => setConnection(state, { error: `resource ${key} unavailable: ${describe(error)}` }));
							} else deferred = true;
						}
					}
					if (deferred) {
						const wait = Math.min(...[...this.state.dirty].map((key) => reconnectDelayMs(this.flushFailures.get(key) ?? 1)));
						this.sleep(wait, this.retryTimer?.signal ?? new AbortController().signal).then(() => this.scheduleFlush());
					} else if (this.state.dirty.size > 0) this.scheduleFlush();
				} finally {
					this.flushing = false;
				}
			}
			dropDirty(key) {
				this.update((state) => {
					if (!state.dirty.has(key)) return state;
					const dirty = new Set(state.dirty);
					dirty.delete(key);
					return {
						...state,
						dirty
					};
				});
			}
			retryRefresh(error) {
				if (this.refreshQueued) {
					this.refreshQueued = false;
					this.refresh();
					return;
				}
				this.refreshFailures += 1;
				if (this.refreshFailures >= LIMITS.retryAbsoluteMax) {
					this.update((state) => setConnection(state, {
						connection: "failed",
						error: describe(error)
					}));
					return;
				}
				this.retryTimer?.abort();
				const timer = new AbortController();
				this.retryTimer = timer;
				this.sleep(reconnectDelayMs(this.refreshFailures), timer.signal).then(() => {
					if (!timer.signal.aborted) this.refresh();
				});
			}
			update(reduce) {
				const next = reduce(this.state);
				if (next === this.state) return;
				this.state = next;
				for (const listener of [...this.listeners]) listener();
			}
		};
		function resourceQueryOf(ref) {
			return ref.kind === "post" ? {
				kind: "post",
				roomId: ref.id
			} : {
				kind: ref.kind,
				id: ref.id
			};
		}
		// client/store/react.tsx
		/**
		* React binding for the client store. One store instance is shared by the main panel and the two
		* better-sidebar tabs (ADR-2 "两处入口共享一个 client store"), handed over through context.
		*/
		const StoreContext = (0, react.createContext)(void 0);
		function StoreProvider(props) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(StoreContext.Provider, {
				value: props.store,
				children: props.children
			});
		}
		function useClientStore() {
			const store = (0, react.useContext)(StoreContext);
			if (store === void 0) throw new Error("bot-rooms: useClientStore called outside <StoreProvider>");
			return store;
		}
		/**
		* Selects a stable piece of state. The selector runs inside `useSyncExternalStore`, so it must return
		* the same reference for an unchanged value: never build an array / object in it (`?? []` included —
		* use `NO_POSTS`); derive in render from what it returns instead.
		*/
		function useClientState(selector) {
			const store = useClientStore();
			return (0, react.useSyncExternalStore)(store.subscribe, () => selector(store.getSnapshot()), () => selector(store.getSnapshot()));
		}
		// client/panel/agentDraft.ts
		const BUILTIN_AGENT = Object.freeze({
			kind: "dsh-agent",
			command: "",
			argsText: ""
		});
		const AGENT_KIND_LIST = Object.freeze([...[
			"dsh-agent",
			"antigravity",
			"codex",
			"claude-code",
			"ccb-dev",
			"cli-acp"
		]]);
		/** The short display name of a binding for the bot list and member rows (「Claude Code」「CCB Dev」, never a generic「外部 agent」). */
		function agentNameOf(agent, t) {
			return t(`agent.${agent.kind}`);
		}
		function isExternalAgentKind(kind) {
			return kind !== "dsh-agent";
		}
		function isAgentKind(value) {
			return AGENT_KINDS.includes(value);
		}
		/** The defaults the selector pre-fills; a command equal to one of them is "not typed by hand". */
		const CHATGPT_MAC_CODEX = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
		const PREFILLED_COMMANDS = [...Object.values(AGENT_DEFAULT_COMMANDS), CHATGPT_MAC_CODEX].filter((command) => command !== "");
		/** Whether `command` is nothing, or another kind's pre-filled default: only then does a newly picked kind pre-fill its own default. */
		function isPristineCommand(command, kind) {
			const trimmed = command.trim();
			return trimmed === "" || trimmed !== AGENT_DEFAULT_COMMANDS[kind] && PREFILLED_COMMANDS.includes(trimmed);
		}
		/** The draft after a person picks `kind` in the selector: `antigravity` → `agy`, `claude-code` → `claude`, `ccb-dev` → `ccb-dev`, `cli-acp` → typed by hand. */
		function agentDraftOfKind(kind, current = BUILTIN_AGENT) {
			if (kind === "dsh-agent") return BUILTIN_AGENT;
			const resetArgs = kind === "codex" !== (current.kind === "codex") || kind === "antigravity" !== (current.kind === "antigravity");
			return {
				kind,
				command: isPristineCommand(current.command, kind) ? AGENT_DEFAULT_COMMANDS[kind] : current.command,
				argsText: resetArgs ? "" : current.argsText
			};
		}
		function agentDraftOf(agent) {
			return agent.kind === "dsh-agent" ? BUILTIN_AGENT : {
				kind: agent.kind,
				command: agent.command,
				argsText: agent.args.join("\n")
			};
		}
		/** The wire value of a draft; undefined while an external draft has no command (its caller keeps the save disabled). */
		function agentRefOf(draft) {
			if (draft.kind === "dsh-agent") return { kind: "dsh-agent" };
			const command = draft.command.trim();
			if (command === "") return void 0;
			return {
				kind: draft.kind,
				command,
				args: draft.argsText.split("\n").map((line) => line.trim()).filter((line) => line !== "")
			};
		}
		function sameAgent(left, right) {
			if (left.kind !== right.kind) return false;
			if (left.kind === "dsh-agent" || right.kind === "dsh-agent") return true;
			return left.command === right.command && left.args.join("\n") === right.args.join("\n");
		}
		// client/panel/AgentFields.tsx
		function AgentFields(props) {
			const { draft } = props;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "br-agent",
				"data-bot-rooms-agent": draft.kind,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-form__label",
						children: props.t("editor.backend")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
						className: "br-input br-input--sm",
						value: draft.kind,
						"data-bot-rooms-agent-kind": "",
						onChange: (event) => {
							if (isAgentKind(event.target.value)) props.onChange(agentDraftOfKind(event.target.value, draft));
						},
						children: AGENT_KIND_LIST.map((kind) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
							value: kind,
							"data-bot-rooms-agent-option": kind,
							children: props.t(`editor.backend.${kind}`)
						}, kind))
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-dim",
						"data-bot-rooms-agent-hint": draft.kind,
						children: props.t(`editor.backendHint.${draft.kind}`)
					}),
					isExternalAgentKind(draft.kind) ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: "br-input br-input--sm",
							value: draft.command,
							placeholder: props.t("editor.command"),
							"data-bot-rooms-agent-command": "",
							onChange: (event) => {
								props.onChange({
									...draft,
									command: event.target.value
								});
							}
						}),
						draft.kind === "codex" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--sm",
							onClick: () => props.onChange({
								...draft,
								command: CHATGPT_MAC_CODEX
							}),
							children: props.t("editor.codexMac")
						}) : null,
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
							className: "br-input br-input--sm",
							rows: 2,
							value: draft.argsText,
							placeholder: props.t("editor.args"),
							onChange: (event) => {
								props.onChange({
									...draft,
									argsText: event.target.value
								});
							}
						}),
						draft.kind === "claude-code" || draft.kind === "ccb-dev" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-dim br-agent__args-hint",
							"data-bot-rooms-agent-args-hint": draft.kind,
							children: props.t("editor.argsRefused", { flags: CLAUDE_STREAM_JSON_REFUSED_FLAGS.join(", ") })
						}) : draft.kind === "antigravity" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-dim br-agent__args-hint",
							"data-bot-rooms-agent-args-hint": draft.kind,
							children: props.t("editor.antigravityArgsRefused", { flags: ANTIGRAVITY_REFUSED_FLAGS.join(", ") })
						}) : null,
						agentRefOf(draft) === void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-hint br-hint--warn",
							"data-bot-rooms-agent-reason": "command",
							children: props.t("editor.needCommand")
						}) : null
					] }) : null
				]
			});
		}
		// client/panel/refusal.ts
		/**
		* `bot-rooms.ui.reject` (S3 / F22): the toast for a refused command names the refusal in the UI
		* language instead of the host's `Code: detail` (known issue in REPORT §4). The host's text is still
		* logged by the caller. Codes with a sentence of their own never quote the detail; `invalidRequest`
		* and codes without a sentence do, with the `Code: ` prefix stripped.
		*/
		const SENTENCE_KEYS = {
			MentionInvalid: "error.MentionInvalid",
			MentionAmbiguous: "error.MentionAmbiguous",
			GlobalTurnQueueFull: "error.GlobalTurnQueueFull",
			RoomQueueFull: "error.RoomQueueFull",
			NotMember: "error.NotMember",
			RoomFull: "error.RoomFull",
			NameTaken: "error.NameTaken",
			RoomNameTaken: "error.RoomNameTaken",
			TooManyBots: "error.TooManyBots",
			TooManyRooms: "error.TooManyRooms",
			ItemNotFound: "error.ItemNotFound",
			AskClosed: "error.AskClosed",
			UnknownApproval: "error.UnknownApproval",
			AlreadyResolved: "error.AlreadyResolved",
			AlreadyDecided: "error.AlreadyDecided",
			TurnNotFound: "error.TurnNotFound",
			RoomNotFound: "error.RoomNotFound",
			BotNotFound: "error.BotNotFound",
			storageUnavailable: "error.storageUnavailable",
			BackendUnavailable: "error.BackendUnavailable",
			FollowUpLimit: "error.FollowUpLimit"
		};
		/** The host's detail: `BotRoomsError.message` is `Code: detail`; a body without the prefix is used as is. */
		function hostDetail(error) {
			const prefix = error.code === void 0 ? "" : `${error.code}: `;
			return prefix !== "" && error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message;
		}
		/**
		* Design 002 B1: the host's `BotInRoom` detail is `<botId>: <房间名、房间名>` (host/bots remove).
		* The toast names the rooms only; a detail of another shape is shown as it is.
		*/
		function inRoomNames(error) {
			const detail = hostDetail(error);
			const at = detail.indexOf(": ");
			return at > 0 ? detail.slice(at + 2) : detail;
		}
		function refusalText(error, t) {
			if (!(error instanceof TransportError) || error.code === void 0 || !isErrorCode(error.code)) return error instanceof Error ? error.message : String(error);
			if (error.code === "BotInRoom") return t("error.BotInRoom", { rooms: inRoomNames(error) });
			const key = SENTENCE_KEYS[error.code];
			if (key !== void 0) return t(key);
			const detail = hostDetail(error);
			return error.code === "invalidRequest" ? t("error.invalidRequest", { detail }) : t("error.host", {
				code: error.code,
				detail
			});
		}
		// client/panel/toastBus.ts
		let bus = {
			toasts: [],
			hosts: [],
			owner: void 0
		};
		const listeners = /* @__PURE__ */ new Set();
		function emit() {
			for (const listener of listeners) listener();
		}
		function publish(next) {
			bus = next;
			emit();
		}
		function subscribeToast(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}
		function toastBusSnapshot() {
			return bus;
		}
		function notifyToast(text, kind = "info") {
			const id = Date.now() + Math.random();
			publish({
				...bus,
				toasts: [...bus.toasts, {
					id,
					kind,
					text
				}].slice(-4)
			});
		}
		function dismissToast(id) {
			publish({
				...bus,
				toasts: bus.toasts.filter((toast) => toast.id !== id)
			});
		}
		function registerToastHost(id) {
			if (bus.hosts.includes(id)) return;
			const hosts = [...bus.hosts, id];
			publish({
				...bus,
				hosts,
				owner: bus.owner ?? id
			});
		}
		function unregisterToastHost(id) {
			if (!bus.hosts.includes(id)) return;
			const hosts = bus.hosts.filter((host) => host !== id);
			publish({
				...bus,
				hosts,
				owner: bus.owner === id ? hosts[0] : bus.owner,
				toasts: hosts.length === 0 ? [] : bus.toasts
			});
		}
		// client/panel/toast.tsx
		/**
		* Toast bus for command results and refusals (design S3 `bot-rooms.ui.reject`, F25 / F29): the shell
		* and the better-sidebar tabs each mount a provider, but they share one module-level queue and only
		* one mounted provider presents the primitive Toast at a time (the others still supply notify).
		*/
		const ToastContext = (0, react.createContext)({ notify: () => void 0 });
		/** Full-opacity hold; the primitive adds its own 1 s fade, keeping the old ~6 s lifetime. */
		const TOAST_HOLD_MS = 5e3;
		const notifyApi = { notify: notifyToast };
		function ToastProvider({ children }) {
			const [hostId] = (0, react.useState)(() => Symbol("bot-rooms-toast"));
			const [state, setState] = (0, react.useState)(() => toastBusSnapshot());
			(0, react.useEffect)(() => {
				const listener = () => {
					setState(toastBusSnapshot());
				};
				const unsubscribe = subscribeToast(listener);
				registerToastHost(hostId);
				return () => {
					unsubscribe();
					unregisterToastHost(hostId);
				};
			}, [hostId]);
			const active = state.owner === hostId ? state.toasts[0] : void 0;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(ToastContext.Provider, {
				value: notifyApi,
				children: [children, active !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Toast, {
					text: active.text,
					...active.kind === "success" ? { tone: "success" } : {},
					...active.kind === "error" ? { icon: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						"data-bot-rooms-toast-error": "",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconWarningOutlineRegular, { size: 16 })
					}) } : {},
					holdMs: TOAST_HOLD_MS,
					onDone: () => {
						dismissToast(active.id);
					}
				}, active.id) : null]
			});
		}
		function useToast() {
			return (0, react.useContext)(ToastContext);
		}
		// client/tabs/registration.ts
		/** `major.minor.patch` compare on numeric parts; a non-numeric part parses as 0. */
		function versionAtLeast(actual, minimum) {
			const a = parseVersion(actual);
			const m = parseVersion(minimum);
			for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (m[i] ?? 0)) return (a[i] ?? 0) > (m[i] ?? 0);
			return true;
		}
		function parseVersion(version) {
			return version.split(".").map((part) => {
				const n = Number.parseInt(part, 10);
				return Number.isFinite(n) ? n : 0;
			});
		}
		/** Registers both tabs; a too-old service logs once and registers nothing (F24). Duplicate ids throw uncaught. */
		function registerTabs(ctx, bodies, titles) {
			const sidebar = ctx.betterSidebar;
			if (!versionAtLeast(sidebar.version, "0.33.0")) {
				console.error(`${PACKAGE_NAME}: dsh-better-sidebar ${sidebar.version} is older than ${BETTER_SIDEBAR_MIN_VERSION}; right-column tabs are not registered`);
				return false;
			}
			ctx.effect(() => sidebar.registerTab({
				id: TAB_ITEMS_ID,
				title: titles.items,
				order: 40,
				single: true,
				component: (props) => bodies.items({ ctx: props.ctx })
			}), "bot-rooms: items tab");
			ctx.effect(() => sidebar.registerTab({
				id: TAB_MEMBERS_ID,
				title: titles.members,
				order: 41,
				single: true,
				component: (props) => bodies.members({ ctx: props.ctx })
			}), "bot-rooms: members tab");
			return true;
		}
		/**
		* Opens the system file manager on `path` (decision 9, F25). `ctx.get('remote')` is an optional
		* read that may *throw* without `inject` (C17), so both the read and the call are guarded; any
		* failure is logged and reported as `false`.
		*/
		async function revealPath(ctx, path) {
			let session;
			try {
				session = ctx.get("remote")?.session;
			} catch {
				session = void 0;
			}
			if (session === void 0 || session === null || typeof session !== "object" || !("openWorkspacePath" in session) || typeof session.openWorkspacePath !== "function") {
				console.error(`${PACKAGE_NAME}: reveal failed for ${path}: remote.session is unavailable`);
				return false;
			}
			try {
				if ((await session.openWorkspacePath({
					path,
					action: "reveal"
				}))?.ok !== true) {
					console.error(`${PACKAGE_NAME}: reveal failed for ${path}: host answered ok=false`);
					return false;
				}
				return true;
			} catch (error) {
				console.error(`${PACKAGE_NAME}: reveal failed for ${path}: ${String(error)}`);
				return false;
			}
		}
		/**
		* Design 003: lets the person choose a directory with dsh's own picker. `uiWorkspace` is read the same
		* guarded way as `remote` in `revealPath` (the plugin does not inject it): undefined when this client has
		* no picker — the caller then shows no button — and `undefined` again when the service fails, so a
		* failed pick never reads as a chosen path. Never throws.
		*/
		async function pickDirectory(ctx) {
			let service;
			try {
				service = ctx.get("uiWorkspace");
			} catch {
				service = void 0;
			}
			if (service === void 0 || service === null || typeof service !== "object" || !("pickDirectory" in service) || typeof service.pickDirectory !== "function") {
				console.error(`${PACKAGE_NAME}: no directory picker: uiWorkspace is unavailable`);
				return;
			}
			try {
				return await service.pickDirectory();
			} catch (error) {
				console.error(`${PACKAGE_NAME}: directory picker failed: ${String(error)}`);
				return;
			}
		}
		/** Whether this client has a directory picker at all (the 「选择目录…」 buttons render only then). */
		function hasDirectoryPicker(ctx) {
			try {
				const service = ctx.get("uiWorkspace");
				return typeof service === "object" && service !== null && "pickDirectory" in service && typeof service.pickDirectory === "function";
			} catch {
				return false;
			}
		}
		// client/panel/CreateForms.tsx
		/**
		* Left-rail creation forms: a bot (name + backend binding — never a model or a template, decisions
		* 4 / 5) and a room (name, member check boxes, reply mode; 「指定成员」 is chosen by hand, decision
		* 7). Both post one command through the store and surface refusals as toasts.
		*/
		/**
		* One command through the store (F22: a failed command is dropped, never retried). A refusal toast
		* names the reason in the UI language (`refusalText`); the host's own text goes to the console.
		* Resolves to whether the host accepted the command.
		*/
		async function runCommand(store, notify, command, t, done) {
			try {
				await store.send(command);
				if (done !== void 0) notify(done, "success");
				return true;
			} catch (error) {
				const text = error instanceof Error ? error.message : String(error);
				notify(refusalText(error, t), "error");
				console.warn(`bot-rooms.ui.reject: ${text}`);
				return false;
			}
		}
		function NewBotForm(props) {
			const [name, setName] = (0, react.useState)("");
			const [agent, setAgent] = (0, react.useState)(BUILTIN_AGENT);
			const [open, setOpen] = (0, react.useState)(false);
			const store = useClientStore();
			const { notify } = useToast();
			const agentRef = agentRefOf(agent);
			const submit = async (event) => {
				event.preventDefault();
				const trimmed = name.trim();
				if (trimmed === "" || agentRef === void 0) return;
				if (!await runCommand(store, notify, {
					type: "bot.create",
					name: trimmed,
					workingDirs: [],
					agent: agentRef
				}, props.t, props.t("toast.botCreated", { name: trimmed }))) return;
				setName("");
				setAgent(BUILTIN_AGENT);
				setOpen(false);
				props.onDone?.();
			};
			if (!open) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: "br-btn br-btn--ghost br-btn--sm",
				onClick: () => {
					setOpen(true);
				},
				children: props.t("shell.newBot")
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("form", {
				className: "br-form",
				onSubmit: (event) => {
					submit(event);
				},
				"data-bot-rooms-form": "bot",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
						className: "br-input",
						value: name,
						autoFocus: true,
						maxLength: 64,
						placeholder: props.t("form.botName"),
						onChange: (event) => {
							setName(event.target.value);
						}
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(AgentFields, {
						draft: agent,
						onChange: setAgent,
						t: props.t
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-form__row",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "submit",
							className: "br-btn br-btn--primary br-btn--sm",
							disabled: name.trim() === "" || agentRef === void 0,
							children: props.t("form.create")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--sm",
							onClick: () => {
								setOpen(false);
							},
							children: props.t("form.cancel")
						})]
					})
				]
			});
		}
		/**
		* #5: the room's working directory can be chosen here instead of in 「设置」 afterwards — typed, or picked with dsh's
		* own directory picker (the same one 「设置」 uses; absent in a web profile → no button). It rides `room.create`'s
		* existing `defaultWorkingDir`; nothing new on the wire.
		*/
		function NewRoomForm(props) {
			const [name, setName] = (0, react.useState)("");
			const [workingDir, setWorkingDir] = (0, react.useState)("");
			const [members, setMembers] = (0, react.useState)([]);
			const [mode, setMode] = (0, react.useState)("mentions");
			const [designated, setDesignated] = (0, react.useState)(void 0);
			const [open, setOpen] = (0, react.useState)(false);
			const bots = useClientState((state) => state.bots);
			const store = useClientStore();
			const { notify } = useToast();
			const canPick = props.ctx !== void 0 && hasDirectoryPicker(props.ctx);
			const chooseDirectory = async () => {
				if (props.ctx === void 0) return;
				const picked = await pickDirectory(props.ctx);
				if (picked === void 0) {
					notify(props.t("toast.pickDirectoryFailed"), "error");
					return;
				}
				if (picked !== null) setWorkingDir(picked);
			};
			const toggle = (botId) => {
				const next = members.includes(botId) ? members.filter((id) => id !== botId) : [...members, botId];
				if (next.length > LIMITS.membersPerRoomMax) return;
				setMembers(next);
				if (!next.includes(designated ?? "")) setDesignated(void 0);
			};
			const submit = async (event) => {
				event.preventDefault();
				if (name.trim() === "") return;
				if (mode === "bot" && designated === void 0) {
					notify(props.t("form.pickDesignated"), "error");
					return;
				}
				try {
					const response = await store.send({
						type: "room.create",
						name: name.trim(),
						memberIds: [...members],
						replyMode: mode,
						designatedBotId: designated,
						...workingDir.trim() === "" ? {} : { defaultWorkingDir: workingDir.trim() }
					});
					const roomId = response.result.type === "room" ? response.result.id : void 0;
					if (response.result.type === "room" && response.result.degraded === void 0 && roomId !== void 0) {
						notify(props.t("toast.roomCreated", { name: name.trim() }), "success");
						await store.selectRoom(roomId);
						props.onDone?.(roomId);
					}
					setName("");
					setWorkingDir("");
					setMembers([]);
					setMode("mentions");
					setDesignated(void 0);
					setOpen(false);
				} catch (error) {
					notify(refusalText(error, props.t), "error");
					console.warn(`bot-rooms.ui.reject: ${error instanceof Error ? error.message : String(error)}`);
				}
			};
			const refusal = name.trim() === "" ? { key: "form.needName" } : members.length === 0 ? { key: "form.needMembers" } : mode === "bot" && designated === void 0 ? { key: "form.pickDesignated" } : void 0;
			if (!open) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: "br-btn br-btn--ghost br-btn--sm",
				onClick: () => {
					setOpen(true);
				},
				children: props.t("shell.newRoom")
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("form", {
				className: "br-form",
				onSubmit: (event) => {
					submit(event);
				},
				"data-bot-rooms-form": "room",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
						className: "br-input",
						value: name,
						autoFocus: true,
						maxLength: 64,
						placeholder: props.t("form.roomName"),
						onChange: (event) => {
							setName(event.target.value);
						}
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-form__label",
						children: props.t("form.members")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-checks",
						children: bots.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "br-dim",
							children: props.t("shell.noBots")
						}) : bots.map((bot) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: "br-check",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									type: "checkbox",
									checked: members.includes(bot.id),
									onChange: () => {
										toggle(bot.id);
									}
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "br-ava",
									style: { background: bot.avatarColor },
									children: bot.name.slice(0, 1)
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: bot.name })
							]
						}, bot.id))
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-form__label",
						children: props.t("shell.replyModeHint")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-seg br-seg--input",
						children: [
							"mentions",
							"bot",
							"all"
						].map((option) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: mode === option ? "br-seg__opt br-seg__opt--on" : "br-seg__opt",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "radio",
								name: "br-reply-mode",
								checked: mode === option,
								onChange: () => {
									setMode(option);
									setDesignated(void 0);
								}
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: props.t(MODE_LABEL[option]) })]
						}, option))
					}),
					mode === "bot" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
						className: "br-input",
						value: designated ?? "",
						onChange: (event) => {
							setDesignated(event.target.value === "" ? void 0 : event.target.value);
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
							value: "",
							children: props.t("form.pickDesignated")
						}), members.map((botId) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
							value: botId,
							children: bots.find((bot) => bot.id === botId)?.name ?? botId
						}, botId))]
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-form__label",
						children: props.t("form.workingDir")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-form__row",
						"data-bot-rooms-room-directory": "",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: "br-input",
							value: workingDir,
							placeholder: "/absolute/path",
							onChange: (event) => {
								setWorkingDir(event.target.value);
							}
						}), canPick ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--sm",
							"data-bot-rooms-pick-directory": "",
							onClick: () => {
								chooseDirectory();
							},
							children: props.t("settings.pickDirectory")
						}) : null]
					}),
					refusal !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-hint br-hint--warn",
						"data-bot-rooms-form-reason": refusal.key,
						children: props.t(refusal.key)
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-form__row",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "submit",
							className: "br-btn br-btn--primary br-btn--sm",
							disabled: refusal !== void 0,
							children: props.t("form.create")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--sm",
							onClick: () => {
								setOpen(false);
							},
							children: props.t("form.cancel")
						})]
					})
				]
			});
		}
		const MODE_LABEL = {
			mentions: "shell.mode.mentions",
			bot: "shell.mode.bot",
			all: "shell.mode.all"
		};
		// client/panel/permissionIcon.ts
		function permissionIconKindOf(mode) {
			switch (mode) {
				case "plan":
				case "dontAsk": return "readOnly";
				case "default":
				case "acceptEdits": return "workspaceWrite";
				case "auto": return "autoReview";
				case "bypassPermissions": return "fullAccess";
				default: return;
			}
		}
		// shared/domain/permissions.ts
		/**
		* A setting with nothing in it (no mode, no rules, an empty rule list) is "not set": a stored `{}` must read
		* the same as an absent setting, or the next level would never be reached.
		*/
		function normalizePermissionSettings(settings) {
			if (settings === void 0) return void 0;
			const mode = settings.mode;
			const allow = settings.allow === void 0 ? void 0 : [...new Set(settings.allow)];
			if (mode === void 0 && (allow === void 0 || allow.length === 0)) return void 0;
			return {
				...mode === void 0 ? {} : { mode },
				...allow === void 0 || allow.length === 0 ? {} : { allow }
			};
		}
		/**
		* `bot` is the member bot's own record; `member` is what the room stored for it (`undefined` = the room has no
		* setting for it, i.e. inherit). Room level: inherit → the bot's setting; `{ inherit: false }` → nothing is sent
		* even when the bot has a setting; `{ inherit: false, settings }` → those settings (they replace the bot's, they
		* do not merge with them).
		*/
		function effectivePermission(bot, member) {
			const roomLevel = member?.permission;
			const settings = roomLevel !== void 0 && !roomLevel.inherit ? normalizePermissionSettings(roomLevel.settings) : normalizePermissionSettings(bot.permission);
			if (settings === void 0) return { kind: "none" };
			return {
				kind: "settings",
				mode: settings.mode,
				allow: settings.allow
			};
		}
		// client/panel/permissionDraft.ts
		/**
		* Permission settings as the forms edit them (product rule `shared/protocol/permission.ts`): a bot-level
		* setting (`mode` + `allow` rules, one per line in the textarea) and a room member's choice (inherit the
		* bot's setting / send nothing / a permission mode of its own in this room / allow rules only). Pure draft ↔
		* wire mapping, the same role
		* `agentDraft.ts` plays for the backend binding; `PermissionFields.tsx` (editor) and `MembersTab.tsx` render it.
		*
		* Nothing here decides what is sent: `effectivePermission` (`shared/domain/permissions.ts`) is the one rule the
		* host and this client share, and the client only uses it to say where the effective value comes from.
		*/
		const EMPTY_PERMISSION_DRAFT = Object.freeze({
			mode: void 0,
			allowText: ""
		});
		function permissionDraftOf(settings) {
			if (settings === void 0) return EMPTY_PERMISSION_DRAFT;
			return {
				mode: settings.mode,
				allowText: (settings.allow ?? []).join("\n")
			};
		}
		function isPermissionMode(value) {
			return AGENT_PERMISSION_MODES.includes(value);
		}
		/** Whether the backend sends a setting for this kind (this round: the two Claude Code–family kinds only). */
		function permissionAppliesTo(kind) {
			return PERMISSION_SETTINGS_KINDS.includes(kind);
		}
		/** The rule list of a textarea: trimmed, one per non-empty line, in typing order. */
		function allowRulesOf(allowText) {
			return allowText.split("\n").map((line) => line.trim()).filter((line) => line !== "");
		}
		/**
		* The wire value of a draft. The per-line check names the offending line; the wire schema is then the
		* authority (one rule set with the host — a value that passes here is accepted by `bot.update`).
		*/
		function permissionSettingsOf(draft) {
			const rules = allowRulesOf(draft.allowText);
			const lines = draft.allowText.split("\n");
			for (let at = 0; at < lines.length; at += 1) {
				const line = lines[at].trim();
				if (line !== "" && !(line.length <= LIMITS.permissionRuleMaxChars && PERMISSION_RULE_RE.test(line))) return {
					ok: false,
					reason: "rule",
					line: at + 1
				};
			}
			if (rules.length > LIMITS.permissionAllowMax) return {
				ok: false,
				reason: "tooMany",
				max: LIMITS.permissionAllowMax
			};
			if (draft.mode === void 0 && rules.length === 0) return {
				ok: true,
				settings: void 0
			};
			const candidate = {
				...draft.mode === void 0 ? {} : { mode: draft.mode },
				...rules.length === 0 ? {} : { allow: [...rules] }
			};
			const parsed = AgentPermissionSettingsSchema.safeParse(candidate);
			return parsed.success ? {
				ok: true,
				settings: parsed.data
			} : {
				ok: false,
				reason: "invalid"
			};
		}
		/** Whether two settings are the same edit (a duplicated rule does not count; the rule order does — a reorder is a change worth a save). */
		function samePermissionSettings(left, right) {
			const norm = (settings) => {
				if (settings === void 0) return "";
				const rules = [...new Set(settings.allow ?? [])];
				return `${settings.mode ?? ""}\n${rules.join("\n")}`;
			};
			return norm(left) === norm(right);
		}
		/** One line naming what a setting holds, for the 「当前已设置」 line and the member's 「生效」 line. */
		function permissionSummary(settings, t) {
			const parts = [];
			if (settings.mode !== void 0) parts.push(t("editor.permissionSummaryMode", { mode: settings.mode }));
			if (settings.allow !== void 0 && settings.allow.length > 0) parts.push(t("editor.permissionSummaryAllow", { count: String(settings.allow.length) }));
			return parts.join(" · ");
		}
		const MEMBER_PERMISSION_CHOICES = Object.freeze([
			"inherit",
			"none",
			...AGENT_PERMISSION_MODES,
			"rules"
		]);
		function memberChoiceOf(permission) {
			if (permission === void 0 || permission.inherit) return "inherit";
			if (!("settings" in permission)) return "none";
			return permission.settings.mode ?? "rules";
		}
		/**
		* The wire value of a pick. A mode keeps the rules the room already stores for this member and replaces only
		* the mode; `rules` without a stored setting has no wire value (the row opens its editor instead of saving).
		*/
		function memberPermissionOf(choice, settings) {
			if (choice === "inherit") return { inherit: true };
			if (choice === "none") return { inherit: false };
			if (choice === "rules") return settings === void 0 ? void 0 : {
				inherit: false,
				settings
			};
			const { mode: _previous, ...rest } = settings ?? {};
			return {
				inherit: false,
				settings: {
					...rest,
					mode: choice
				}
			};
		}
		/** `effectivePermission` plus the level it was taken from (room replaces bot; 「不下发」 beats both). */
		function permissionSource(bot, memberPermission) {
			const effective = effectivePermission(bot, { permission: memberPermission });
			if (effective.kind === "none") return { kind: "none" };
			return {
				kind: "settings",
				from: memberPermission !== void 0 && !memberPermission.inherit ? "room" : "bot",
				mode: effective.mode,
				allow: effective.allow
			};
		}
		/**
		* The member row's 「生效：…」 line: where the effective value comes from, then what it holds (the head
		* alone when the setting holds nothing displayable).
		*/
		function permissionSourceLine(source, t) {
			if (source.kind === "none") return t("members.permEffective.none");
			const what = {
				...source.mode === void 0 ? {} : { mode: source.mode },
				...source.allow === void 0 ? {} : { allow: [...source.allow] }
			};
			const head = t(source.from === "room" ? "members.permEffective.room" : "members.permEffective.bot");
			const summary = permissionSummary(what, t);
			return summary === "" ? head : `${head} · ${summary}`;
		}
		// client/panel/PermissionFields.tsx
		function PermissionModeIcon({ mode }) {
			switch (permissionIconKindOf(mode)) {
				case "readOnly": return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.PermissionIconReadOnlyRegular, { size: 14 });
				case "workspaceWrite": return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.PermissionIconWorkspaceWriteRegular, { size: 14 });
				case "autoReview": return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.PermissionIconAutoReviewRegular, { size: 14 });
				case "fullAccess": return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.PermissionIconFullAccessRegular, { size: 14 });
				default: return null;
			}
		}
		/** The two shared pieces (mode select + allow textarea) of a setting; the editor and a member row both render them. */
		function PermissionSettingFields(props) {
			const { draft } = props;
			const modeLabel = (mode) => props.t(mode === void 0 ? "editor.permissionMode.unset" : `editor.permissionMode.${mode}`);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
				!props.compact ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "br-form__label",
					children: props.t("editor.permissionMode")
				}) : null,
				/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "br-perm__mode",
					children: [draft.mode !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Tooltip, {
						label: modeLabel(draft.mode),
						side: "top",
						portal: true,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "br-perm__icon",
							"data-bot-rooms-permission-icon": draft.mode,
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(PermissionModeIcon, { mode: draft.mode })
						})
					}) : null, /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
						className: "br-input br-input--sm br-perm__select",
						value: draft.mode ?? "",
						"data-bot-rooms-permission-mode": draft.mode ?? "",
						onChange: (event) => {
							props.onChange({
								...draft,
								mode: isPermissionMode(event.target.value) ? event.target.value : void 0
							});
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
							value: "",
							children: modeLabel(void 0)
						}), AGENT_PERMISSION_MODES.map((mode) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
							value: mode,
							"data-bot-rooms-permission-mode-option": mode,
							children: modeLabel(mode)
						}, mode))]
					})]
				}),
				draft.mode === "bypassPermissions" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "br-hint br-hint--danger br-perm__warn",
					"data-bot-rooms-permission-warn": "bypassPermissions",
					children: props.t("editor.permissionBypassWarn")
				}) : null,
				!props.compact ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "br-form__label",
					children: props.t("editor.permissionAllow")
				}) : null,
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
					className: "br-input br-input--sm br-perm__allow",
					rows: props.compact === true ? 2 : 3,
					value: draft.allowText,
					placeholder: "Edit\nBash(git:*)",
					"data-bot-rooms-permission-allow": "",
					onChange: (event) => {
						props.onChange({
							...draft,
							allowText: event.target.value
						});
					}
				})
			] });
		}
		/** Why a draft cannot be saved, in the UI language; `undefined` when it can. */
		function permissionDraftProblem(draft, t) {
			const result = permissionSettingsOf(draft);
			if (result.ok) return void 0;
			if (result.reason === "rule") return t("editor.permissionRuleInvalid", { line: String(result.line) });
			if (result.reason === "tooMany") return t("editor.permissionTooMany", { max: String(result.max) });
			return t("editor.permissionInvalid");
		}
		/** The 「当前已设置」 line of a stored setting; `undefined` when nothing is stored. */
		function permissionCurrentLine(stored, t) {
			return stored === void 0 ? void 0 : t("editor.permissionCurrent", { summary: permissionSummary(stored, t) });
		}
		function samePermissionDraft(draft, stored) {
			const result = permissionSettingsOf(draft);
			return result.ok && samePermissionSettings(result.settings, stored);
		}
		/**
		* The editor's section: kind gate → the unset line → the controls → save / clear. 「清除」 is one
		* `bot.update { patch: { permission: null } }`; the save sends `null` too when the draft is empty, so the
		* two buttons meet at the same state.
		*/
		function PermissionFields(props) {
			const { draft, stored } = props;
			const applies = permissionAppliesTo(props.kind);
			const problem = permissionDraftProblem(draft, props.t);
			const unchanged = samePermissionDraft(draft, stored);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "br-perm",
				"data-bot-rooms-permission": "",
				"data-bot-rooms-permission-applies": applies ? "true" : "false",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-form__label",
						children: props.t("editor.permission")
					}),
					applies ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-dim br-perm__kind-note",
						"data-bot-rooms-permission-kind-note": props.kind,
						children: props.t("editor.permissionKindOnly")
					}),
					stored === void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-perm__unset",
						"data-bot-rooms-permission-state": "unset",
						children: props.t("editor.permissionUnset")
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-dim br-perm__current",
						"data-bot-rooms-permission-state": "set",
						children: permissionCurrentLine(stored, props.t)
					}),
					applies ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(PermissionSettingFields, {
							draft,
							onChange: props.onChange,
							t: props.t
						}),
						problem !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-hint br-hint--warn br-perm__problem",
							"data-bot-rooms-permission-problem": problem,
							children: problem
						}) : null,
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "br-form__row",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-btn br-btn--primary br-btn--sm",
								disabled: problem !== void 0 || unchanged,
								"data-bot-rooms-permission-save": "",
								onClick: () => {
									const result = permissionSettingsOf(draft);
									if (!result.ok) return;
									if (result.settings === void 0) props.onClear();
									else props.onSave(result.settings);
								},
								children: props.t("editor.permissionSave")
							}), stored !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-btn br-btn--sm",
								"data-bot-rooms-permission-clear": "",
								onClick: () => {
									props.onClear();
								},
								children: props.t("editor.permissionClear")
							}) : null]
						})
					] }) : null
				]
			});
		}
		// client/editor/BotEditor.tsx
		/**
		* Bot editor (design 2.2 client/editor, decisions 4 / 9 / 12 / 13): name, pause, working
		* directories (one per line, authoritative — the room default never lands here, I21), the backend
		* binding (the built-in dsh agent or an external CLI kind: Claude Code, CCB Dev, an ACP CLI — never
		* a model), the bot-level permission setting (`client/panel/PermissionFields.tsx`: unset by default
		* = nothing sent; mode / allow rules are sent to a Claude Code–family CLI only), SOUL.md
		* (≤ 8 000 code units, rejected above), MEMORY.md (read; an import replaces it as a whole) and a
		* skill import, and the delete entry (design 002: the red button at the bottom opens the confirm
		* layer in the shell; the home directory stays). Rendered in the right column of the main panel.
		*/
		function BotEditor(props) {
			const botId = props.botId;
			const bot = useClientState((state) => state.bots.find((entry) => entry.id === botId));
			const store = useClientStore();
			const { notify } = useToast();
			const [name, setName] = (0, react.useState)("");
			const [dirs, setDirs] = (0, react.useState)("");
			const [agent, setAgent] = (0, react.useState)(agentDraftOf({ kind: "dsh-agent" }));
			const [permission, setPermission] = (0, react.useState)(permissionDraftOf(void 0));
			const [soul, setSoul] = (0, react.useState)("");
			const [memory, setMemory] = (0, react.useState)("");
			const [skillName, setSkillName] = (0, react.useState)("");
			const [skillText, setSkillText] = (0, react.useState)("");
			const botName = bot?.name;
			const botDirs = bot?.workingDirs.join("\n");
			const botAgentKey = bot === void 0 ? void 0 : JSON.stringify(bot.agent);
			const botPermissionKey = bot === void 0 ? void 0 : JSON.stringify(bot.permission);
			(0, react.useEffect)(() => {
				if (bot === void 0) return;
				setName(bot.name);
				setDirs(bot.workingDirs.join("\n"));
				setAgent(agentDraftOf(bot.agent));
				setPermission(permissionDraftOf(bot.permission));
				store.readBotFiles(botId).then((files) => {
					setSoul(files.soul);
					setMemory(files.memory);
				}, () => void 0);
			}, [
				botId,
				botName,
				botDirs,
				botAgentKey,
				botPermissionKey
			]);
			if (bot === void 0) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
				className: "br-empty",
				children: props.t("shell.noBots")
			});
			const dirtyName = name.trim() !== "" && name.trim() !== bot.name;
			const nextDirs = dirs.split("\n").map((line) => line.trim()).filter((line) => line !== "");
			const dirtyDirs = nextDirs.join("\n") !== bot.workingDirs.join("\n");
			const nextAgent = agentRefOf(agent);
			const dirtyAgent = nextAgent !== void 0 && !sameAgent(bot.agent, nextAgent);
			const soulTooLong = soul.length > LIMITS.soulMax;
			const canPick = hasDirectoryPicker(props.ctx);
			const addDirectory = async () => {
				const picked = await pickDirectory(props.ctx);
				if (picked === void 0) {
					notify(props.t("toast.pickDirectoryFailed"), "error");
					return;
				}
				if (picked === null) return;
				setDirs((current) => current.trim() === "" ? picked : `${current.replace(/\n+$/, "")}\n${picked}`);
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "br-editor",
				"data-bot-rooms-editor": botId,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
					className: "br-tab__head",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "br-ava",
							style: { background: bot.avatarColor },
							children: bot.name.slice(0, 1)
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: "br-input br-input--sm",
							value: name,
							maxLength: 64,
							onChange: (event) => {
								setName(event.target.value);
							}
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: "br-check",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "checkbox",
								checked: bot.paused,
								onChange: (event) => {
									runCommand(store, notify, {
										type: "bot.update",
										botId,
										patch: { paused: event.target.checked }
									}, props.t);
								}
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: props.t("editor.paused") })]
						})
					]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "br-tab__body",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "br-form__label br-form__label--row",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: props.t("editor.workingDirs") }), canPick ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-btn br-btn--ghost br-btn--sm",
								"data-bot-rooms-pick-directory": "",
								onClick: () => {
									addDirectory();
								},
								children: props.t("settings.pickDirectory")
							}) : null]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
							className: "br-input",
							rows: 2,
							value: dirs,
							onChange: (event) => {
								setDirs(event.target.value);
							},
							placeholder: "/absolute/path"
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-dim",
							children: props.t("editor.homeDir", { path: bot.homeDir })
						}),
						bot.backendUnavailable === true ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-hint br-hint--warn",
							children: props.t("editor.backendUnavailable")
						}) : null,
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(AgentFields, {
							draft: agent,
							onChange: setAgent,
							t: props.t
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(PermissionFields, {
							kind: bot.agent.kind,
							stored: bot.permission,
							draft: permission,
							onChange: setPermission,
							onSave: (settings) => {
								runCommand(store, notify, {
									type: "bot.update",
									botId,
									patch: { permission: settings }
								}, props.t, props.t("toast.permissionSaved"));
							},
							onClear: () => {
								runCommand(store, notify, {
									type: "bot.update",
									botId,
									patch: { permission: null }
								}, props.t, props.t("toast.permissionCleared"));
							},
							t: props.t
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--primary br-btn--sm",
							disabled: !dirtyName && !dirtyDirs && !dirtyAgent,
							onClick: () => {
								runCommand(store, notify, {
									type: "bot.update",
									botId,
									patch: {
										...dirtyName ? { name: name.trim() } : {},
										...dirtyDirs ? { workingDirs: nextDirs } : {},
										...dirtyAgent && nextAgent !== void 0 ? { agent: nextAgent } : {}
									}
								}, props.t, props.t("toast.botSaved"));
							},
							children: props.t("editor.saveProfile")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-form__label",
							children: props.t("editor.soul")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
							className: "br-input br-editor__soul",
							rows: 8,
							value: soul,
							onChange: (event) => {
								setSoul(event.target.value);
							}
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: soulTooLong ? "br-hint--warn" : "br-dim",
							children: props.t("editor.soulCount", {
								count: String(soul.length),
								max: String(LIMITS.soulMax)
							})
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--primary br-btn--sm",
							disabled: soulTooLong,
							onClick: () => {
								runCommand(store, notify, {
									type: "bot.import",
									botId,
									soul
								}, props.t, props.t("toast.soulSaved"));
							},
							children: props.t("editor.saveSoul")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-form__label",
							children: props.t("editor.memory")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
							className: "br-input br-editor__memory",
							rows: 5,
							value: memory,
							onChange: (event) => {
								setMemory(event.target.value);
							}
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-dim",
							children: props.t("editor.memoryHint")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--sm",
							onClick: () => {
								runCommand(store, notify, {
									type: "bot.import",
									botId,
									memory
								}, props.t, props.t("toast.memorySaved"));
							},
							children: props.t("editor.replaceMemory")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-form__label",
							children: props.t("editor.skillImport")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: "br-input",
							value: skillName,
							placeholder: props.t("editor.skillName"),
							onChange: (event) => {
								setSkillName(event.target.value);
							}
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
							className: "br-input",
							rows: 3,
							value: skillText,
							placeholder: "SKILL.md",
							onChange: (event) => {
								setSkillText(event.target.value);
							}
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--sm",
							disabled: skillName.trim() === "" || skillText.trim() === "",
							onClick: () => {
								runCommand(store, notify, {
									type: "bot.import",
									botId,
									skills: [{
										name: skillName.trim(),
										content: skillText
									}]
								}, props.t, props.t("toast.skillSaved"));
							},
							children: props.t("editor.importSkill")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-editor__danger",
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-btn br-btn--danger br-btn--sm",
								"data-bot-rooms-remove-bot": botId,
								onClick: () => {
									props.onRemove(botId, bot.name);
								},
								children: props.t("editor.deleteBot")
							})
						})
					]
				})]
			});
		}
		// client/panel/clearHistory.ts
		/** Sends `room.clearHistory` and toasts the outcome; resolves to whether the command went through (now, or the room was already gone). */
		async function runClearHistory(store, notify, target, t) {
			try {
				await store.clearHistory(target.id);
				if (!store.getSnapshot().rooms.some((room) => room.id === target.id)) return true;
				notify(t("toast.historyCleared", { name: target.name }), "success");
				return true;
			} catch (error) {
				notify(refusalText(error, t), "error");
				console.warn(`bot-rooms.ui.reject: ${describe(error)}`);
				return false;
			}
		}
		LIMITS.catchUpMax;
		LIMITS.catchUpWindow;
		/** A reply longer than this is cut from the tail before entering a snapshot (Orca sliceTailAtCodeUnitLimit 16_000). */
		const REPLY_TEXT_MAX = LIMITS.postTextMax;
		/** Cut from the tail on a surrogate boundary so a code point is never split (Orca sliceTailAtCodeUnitLimit). */
		function cutTailAtCodeUnits(text, max = REPLY_TEXT_MAX) {
			if (text.length <= max) return text;
			const head = text.slice(0, max);
			return /[\uD800-\uDBFF]/u.test(head.at(-1) ?? "") ? head.slice(0, -1) : head;
		}
		// shared/domain/mentions.ts
		const MENTION_START = /(^|[^\p{L}\p{N}_.@])@/gu;
		/**
		* A post addresses `@Name` only where the name ends cleanly (Orca MENTION_END), with the full-width
		* CJK punctuation added: `@小明，你好` must address 小明 for the Chinese UI, not read as no match.
		*/
		const MENTION_END = /^(?:$|[\s,:;!?)]|[\uFF0C\u3001\uFF1A\uFF1B\uFF01\uFF1F\uFF09\u3002\uFF0E]|\.(?:[\s]|$))/u;
		const LEADING_GAP = /^[\s,:!?\uFF0C\u3001\uFF1A\uFF01\uFF1F]*$/u;
		const UNADDRESSED_PROSE = /```[\s\S]*?(?:```|(?![\s\S]))|~~~[\s\S]*?(?:~~~|(?![\s\S]))|`[^`\n]*`|^[ \t]*>.*$|\u201c[^\u201d]*\u201d|"[^"\n]*"/gmu;
		const QUOTED_FILE_REFERENCES = /@"(?:\\"|[^"])*"|@'[^']*'/gu;
		const UNADDRESSED_TEXT = new RegExp(`@(?:[\\\\/~]|[a-zA-Z]:[\\\\/])\\S*|${UNADDRESSED_PROSE.source}`, "gmu");
		const blank = (span) => " ".repeat(span.length);
		const unique = (mentions) => [...new Set(mentions.flatMap((mention) => mention.ids))];
		function scan(text, members, nameEnd) {
			const mentions = [];
			const named = members.filter((member) => member.name.length > 0);
			let leadingEnd = 0;
			for (const found of text.matchAll(MENTION_START)) {
				const start = found.index + (found[1] ?? "").length;
				if (start < (mentions.at(-1)?.end ?? 0)) continue;
				const rest = text.slice(start);
				const leading = leadingEnd !== null && LEADING_GAP.test(text.slice(leadingEnd, start));
				const hits = named.filter((member) => rest.slice(1, 1 + member.name.length).toLocaleLowerCase() === member.name.toLocaleLowerCase() && nameEnd.test(rest.slice(1 + member.name.length)));
				const longest = Math.max(0, ...hits.map((member) => member.name.length));
				const best = hits.filter((member) => member.name.length === longest);
				const mention = best.length > 0 ? {
					start,
					end: start + 1 + longest,
					leading,
					match: best.length > 1 ? "ambiguous" : "member",
					ids: best.map((member) => member.id)
				} : {
					start,
					end: start + (/^@[^\s@]*/u.exec(rest)?.[0].length ?? 1),
					leading,
					match: "none",
					ids: []
				};
				mentions.push(mention);
				leadingEnd = leading ? mention.end : null;
			}
			return mentions;
		}
		/** The room's members as mentions may name them: only bots still in the roster (Orca roomNamed). */
		function roomMembers(room, members) {
			const roster = new Set(room.memberIds);
			return members.filter((member) => roster.has(member.id));
		}
		/**
		* Blank what can never hold an address. Quoted file references go first so a stray quote before
		* one never pairs with its opening quote (Orca roomMentions order).
		*/
		function mask(text, extra) {
			return (extra ? text.replace(extra, blank) : text).replace(QUOTED_FILE_REFERENCES, blank).replace(UNADDRESSED_TEXT, blank);
		}
		/** Mentions of a post, already masked; `members` are the names that may be spelled. */
		function parse(text, members) {
			return scan(mask(text), members, MENTION_END);
		}
		/** Mentions of a post with code, quotes and file references blanked in place; only room members are nameable. */
		function postMentions(text, room, members) {
			return parse(text, roomMembers(room, members));
		}
		/**
		* The bot a quote addresses (product rule: 「引用 = 隐式 @」, 2026-12-14). It wakes like an `@`
		* except in `bot` mode, where only the designated member or an explicit `@` wakes and the quote is
		* context for whoever answers. A bot no longer in the room cannot be addressed by a quote either.
		*/
		function quotedAddress(quotedBotId, room) {
			if (quotedBotId === void 0 || room.replyMode === "bot" || !room.memberIds.includes(quotedBotId)) return void 0;
			return quotedBotId;
		}
		/** The audience table (design 3.4) over already-scanned mentions and the bot the post quotes. */
		function resolve(mentions, room, members, quotedBotId) {
			const ambiguous = mentions.find((mention) => mention.match === "ambiguous");
			if (ambiguous) return {
				kind: "invalid",
				reason: "ambiguous",
				at: ambiguous.start
			};
			const unavailable = mentions.find((mention) => mention.leading && mention.match === "none");
			if (unavailable) return {
				kind: "invalid",
				reason: "unavailable",
				at: unavailable.start
			};
			const mentioned = unique(mentions);
			const quoted = quotedAddress(quotedBotId, room);
			const addressed = quoted === void 0 || mentioned.includes(quoted) ? mentioned : [...mentioned, quoted];
			const designated = room.designatedBotId;
			if (!addressed.length && room.replyMode === "bot" && (designated === void 0 || !room.memberIds.includes(designated))) return {
				kind: "invalid",
				reason: "notMember",
				at: 0
			};
			const targets = addressed.length > 0 ? addressed : room.replyMode === "all" ? [...room.memberIds] : room.replyMode === "bot" && designated !== void 0 ? [designated] : [];
			const paused = new Set(members.filter((member) => member.paused).map((member) => member.id));
			const botIds = targets.filter((id) => !paused.has(id));
			const pausedRemoved = addressed.length > 0 ? addressed.filter((id) => paused.has(id)) : [];
			const byQuote = quoted !== void 0 && !mentioned.includes(quoted);
			return {
				kind: "ok",
				botIds,
				addressed: addressed.length > 0,
				pausedRemoved,
				...byQuote ? { quoted: mentioned.length > 0 ? "added" : "only" } : {}
			};
		}
		/**
		* Who a draft reaches: a `none` mention still being typed at the very end reaches no one yet
		* (Orca botGroupDraftAudience), so the hint does not flash "no match" on every keystroke.
		*/
		function draftAudience(draft, room, members, quotedBotId) {
			return resolve(postMentions(draft, room, members).filter((mention) => !(mention.match === "none" && mention.end === draft.length)), room, members, quotedBotId);
		}
		/**
		* 「将唤醒谁」 under the composer (prototype audienceOf): Chinese, no i18n hook in v1. The words
		* come from the same `draftAudience` the host's refusal comes from, so they cannot disagree.
		*/
		function formatAudience(draft, members, mode, quotedBotId) {
			const room = {
				memberIds: members.map((member) => member.id),
				replyMode: typeof mode === "string" ? mode : mode.replyMode,
				designatedBotId: typeof mode === "string" ? void 0 : mode.designatedBotId
			};
			const result = draftAudience(draft, room, members, quotedBotId);
			if (result.kind === "invalid") return result.reason === "ambiguous" ? "这个 @ 对应多个同名成员，请改用完整名字" : result.reason === "notMember" ? "指定成员已不在房间，请在房间头重新选择回复模式" : "开头的 @ 没有匹配成员，请修正";
			const names = (ids) => ids.map((id) => members.find((member) => member.id === id)?.name ?? id);
			if (result.addressed) {
				const paused = result.pausedRemoved.length > 0 ? `（${names(result.pausedRemoved).join("、")} 已暂停，不会被唤醒）` : "";
				if (result.botIds.length === 0) return `${names(result.pausedRemoved).join("、")} 已暂停，本帖不唤醒任何成员`;
				const why = result.quoted === "only" ? "引用" : result.quoted === "added" ? "被 @ 或引用" : "被 @";
				return `将唤醒：${names(result.botIds).join("、")}（${why}）${paused}`;
			}
			if (room.replyMode === "all") return result.botIds.length > 0 ? `将唤醒：${names(result.botIds).join("、")}（没人被 @，全员各回）` : "全员已暂停，本帖不唤醒任何成员";
			if (room.replyMode === "bot") return result.botIds.length > 0 ? `将唤醒：${names(result.botIds).join("、")}（没人被 @，由指定成员回）` : "指定成员已暂停，本帖不唤醒任何成员";
			return "无人（只有 @ 才唤醒）";
		}
		// shared/domain/quote.ts
		/**
		* Quote reply (product rule 2026-12-14: 「引用 = 隐式 @」): a human post may quote one bot's message.
		* Pure helpers shared by the host (the post that lands, the turn body) and the client (the quote a
		* draft carries). Who a quote wakes is `audience` in `mentions.ts`.
		*/
		/** The quoted reply as one line: whitespace collapsed, cut from the tail with an ellipsis. */
		function quoteExcerpt(text, max = LIMITS.quoteExcerptMax) {
			const line = text.replace(/\s+/gu, " ").trim();
			if (line.length <= max) return line;
			return `${cutTailAtCodeUnits(line, max - 1).trimEnd()}…`;
		}
		const FOLLOW_UP_CANCEL_REASON_RE = new RegExp(`: superseded by round \\d+$`, "u");
		/** Whether a dispatch `reason` is a D4 cancel (`…superseded by round N`), which the previous-round panel / prev-round must not show as a failure. */
		function isFollowUpCancel(reason) {
			return reason !== void 0 && FOLLOW_UP_CANCEL_REASON_RE.test(reason);
		}
		// shared/domain/items.ts
		/**
		* What the question card submits as `item.answer.answers`: exactly one entry per question, in
		* question order (the protocol's bound is the question bound). Choices are kept in option order; a
		* single-choice question yields its label, a multi-choice question its labels joined by 「、」, and
		* with several questions `quickReplyText` names the question (C: one flat list used to blur which
		* answer belonged to which question). Every question needs a choice — an unanswered one is a
		* `MissingChoice` the card shows before anything is sent, never an empty entry on the wire.
		*/
		function answerEntries(questions, choices) {
			for (let index = 0; index < questions.length; index += 1) {
				const picked = choices[index];
				if (picked === void 0 || picked.length === 0) return {
					ok: false,
					code: "MissingChoice",
					questionIndex: index
				};
				if (picked.some((label) => !questions[index].options.includes(label))) return {
					ok: false,
					code: "UnknownOption",
					questionIndex: index
				};
			}
			return {
				ok: true,
				entries: questions.map((question, index) => {
					const picked = choices[index] ?? [];
					const labels = question.options.filter((option) => picked.includes(option)).join("、");
					return questions.length > 1 ? `${question.prompt.split("\n").find((line) => line.trim().length > 0) ?? question.prompt} → ${labels}` : labels;
				})
			};
		}
		LIMITS.handoffDepthHardMax;
		// client/panel/Composer.tsx
		/**
		* Composer (design 3.3 "输入框「将唤醒谁」", decisions 7 / 8 / 10): the hint under the box is the
		* same `domain.formatAudience` the host's refusal comes from, so the preview cannot disagree with
		* the post. `@` completion offers member names; a refusal (`MentionInvalid` …) is a toast.
		* 「引用」: the stream's quote button fills the bar above the box (one per room); the post then
		* carries `replyToPostId`, and the quoted bot counts as addressed in the hint.
		*/
		/** The `@word` being typed at the caret, or undefined (Orca draft rule: only an unfinished trailing name completes). */
		function completionAt(draft, caret) {
			const before = draft.slice(0, caret);
			const match = /(^|[^\p{L}\p{N}_.@])@([\p{L}\p{N}_-]*)$/u.exec(before);
			if (match === null) return void 0;
			return {
				start: before.length - match[2].length,
				word: match[2]
			};
		}
		function Composer(props) {
			const roomId = props.roomId;
			const [draft, setDraft] = (0, react.useState)("");
			const [caret, setCaret] = (0, react.useState)(0);
			const box = (0, react.useRef)(null);
			const room = useClientState((state) => state.room);
			const bots = useClientState((state) => state.bots);
			const connection = useClientState((state) => state.connection);
			const quote = useClientState((state) => state.quotes.get(roomId));
			const store = useClientStore();
			const { notify } = useToast();
			(0, react.useEffect)(() => {
				if (quote !== void 0) box.current?.focus();
			}, [quote]);
			const members = (0, react.useMemo)(() => (room?.id === roomId ? room.memberIds : []).flatMap((botId) => {
				const bot = bots.find((entry) => entry.id === botId);
				return bot === void 0 ? [] : [{
					id: bot.id,
					name: bot.name,
					paused: bot.paused
				}];
			}), [
				room,
				roomId,
				bots
			]);
			const roster = (0, react.useMemo)(() => ({
				memberIds: members.map((member) => member.id),
				replyMode: room?.replyMode ?? "mentions",
				designatedBotId: room?.designatedBotId
			}), [members, room]);
			const quotedBotId = quote?.botId;
			const hint = (0, react.useMemo)(() => formatAudience(draft, members, roster, quotedBotId), [
				draft,
				members,
				roster,
				quotedBotId
			]);
			const completion = (0, react.useMemo)(() => {
				const at = completionAt(draft, caret);
				if (at === void 0) return void 0;
				const lower = at.word.toLocaleLowerCase();
				const options = members.filter((member) => member.name.toLocaleLowerCase().startsWith(lower)).map((member) => member.name);
				return options.length === 0 ? void 0 : {
					...at,
					options
				};
			}, [
				draft,
				caret,
				members
			]);
			const audience = (0, react.useMemo)(() => draftAudience(draft, roster, members, quotedBotId), [
				draft,
				roster,
				members,
				quotedBotId
			]);
			const apply = (name) => {
				if (completion === void 0) return;
				const next = `${draft.slice(0, completion.start)}${name} ${draft.slice(caret)}`;
				setDraft(next);
				setCaret(completion.start + name.length + 1);
			};
			const submit = async (event) => {
				event.preventDefault();
				const text = draft.trim();
				if (text === "") return;
				if (text.length > LIMITS.postTextMax) {
					notify(props.t("toast.tooLong"), "error");
					return;
				}
				await runCommand(store, notify, {
					type: "room.post",
					roomId,
					text,
					...quote === void 0 ? {} : { replyToPostId: quote.postId }
				}, props.t);
				setDraft("");
				setCaret(0);
				store.clearQuote(roomId);
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("form", {
				className: "br-composer",
				onSubmit: (event) => {
					submit(event);
				},
				"data-bot-rooms-composer": roomId,
				children: [
					quote !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-quotebar",
						"data-bot-rooms-quote-draft": quote.postId,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "br-quotebar__text",
							title: quote.name === "" ? props.t("stream.quoteOwn") : props.t("stream.quoteOf", { name: quote.name }),
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									"aria-hidden": "true",
									children: "❝"
								}),
								" ",
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: quote.name === "" ? props.t("stream.you") : quote.name }),
								" ",
								quote.excerpt
							]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--ghost br-btn--sm",
							"aria-label": props.t("stream.quoteCancel"),
							title: props.t("stream.quoteCancel"),
							onClick: () => store.clearQuote(roomId),
							children: "✕"
						})]
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-box",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
							ref: box,
							rows: 2,
							value: draft,
							placeholder: props.t("shell.composerPlaceholder"),
							onChange: (event) => {
								setDraft(event.target.value);
								setCaret(event.target.selectionStart ?? event.target.value.length);
							},
							onSelect: (event) => {
								setCaret(event.target.selectionStart ?? caret);
							},
							onKeyDown: (event) => {
								if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit(event);
							}
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "submit",
							className: "br-btn br-btn--primary",
							disabled: connection !== "open" || draft.trim() === "",
							children: props.t("shell.send")
						})]
					}),
					completion !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-complete",
						role: "listbox",
						children: completion.options.map((name) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
							type: "button",
							role: "option",
							"aria-selected": "false",
							className: "br-complete__opt",
							onMouseDown: (event) => {
								event.preventDefault();
								apply(name);
							},
							children: ["@", name]
						}, name))
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-hint",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: audience.kind === "invalid" ? "br-hint--warn" : "",
							"data-bot-rooms-audience": audience.kind === "ok" ? audience.botIds.join(",") : audience.kind,
							children: hint
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "br-dim",
							children: props.t("shell.composerHint")
						})]
					})
				]
			});
		}
		// client/panel/ConfirmDialog.tsx
		/**
		* The confirm layer of a hard delete (design 002 §6: "确认层是唯一防线" — there is no undo, no
		* trash). Title, one sentence of consequence, a red 「删除」 and a 「取消」. Focus starts on
		* 「取消」 so a reflexive Enter never deletes; Esc cancels from wherever the focus is. Both buttons
		* are disabled while the command is in flight, so a double click cannot send two commands. While
		* the layer is open Tab stays on its buttons (`aria-modal`), and the focus returns to the control
		* that opened it.
		*/
		function ConfirmDialog(props) {
			const box = (0, react.useRef)(null);
			(0, react.useEffect)(() => {
				const opener = document.activeElement instanceof HTMLElement ? document.activeElement : void 0;
				return () => {
					opener?.focus();
				};
			}, []);
			(0, react.useEffect)(() => {
				const onKey = (event) => {
					if (event.key === "Escape") {
						event.preventDefault();
						if (!props.busy) props.onCancel();
						return;
					}
					if (event.key !== "Tab") return;
					const buttons = box.current?.querySelectorAll("button:not([disabled])");
					if (buttons === void 0 || buttons.length === 0) return;
					const first = buttons[0];
					const last = buttons[buttons.length - 1];
					const active = document.activeElement;
					const inside = box.current?.contains(active) === true;
					if (event.shiftKey && (active === first || !inside)) {
						event.preventDefault();
						last.focus();
					} else if (!event.shiftKey && (active === last || !inside)) {
						event.preventDefault();
						first.focus();
					}
				};
				window.addEventListener("keydown", onKey);
				return () => {
					window.removeEventListener("keydown", onKey);
				};
			}, [props.busy, props.onCancel]);
			const cancel = () => {
				if (!props.busy) props.onCancel();
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "br-confirm",
				role: "presentation",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					ref: box,
					className: "br-confirm__box",
					role: "dialog",
					"aria-modal": "true",
					"aria-label": props.title,
					tabIndex: -1,
					"data-bot-rooms-confirm": "",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-confirm__title",
							children: props.title
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-confirm__body",
							children: props.body
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "br-confirm__actions",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-btn br-btn--sm",
								autoFocus: true,
								disabled: props.busy,
								onClick: cancel,
								children: props.cancelLabel
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-btn br-btn--sm br-btn--danger",
								disabled: props.busy,
								onClick: props.onConfirm,
								children: props.confirmLabel
							})]
						})
					]
				})
			});
		}
		// client/panel/remove.ts
		/** Sends the removal and toasts the outcome; resolves to whether the record is gone (deleted now or already). */
		async function runRemove(store, notify, target, t) {
			try {
				if (target.kind === "room") await store.removeRoom(target.id);
				else await store.removeBot(target.id);
				notify(target.kind === "room" ? t("toast.roomRemoved", { name: target.name }) : t("toast.botRemoved", { name: target.name }), "success");
				return true;
			} catch (error) {
				notify(refusalText(error, t), "error");
				console.warn(`bot-rooms.ui.reject: ${describe(error)}`);
				return false;
			}
		}
		// client/panel/RoomHeader.tsx
		/**
		* Room header (design 4.3 "房间头「回复模式」标签"): name, member count, the three-way reply mode
		* and the one-shot toast when the host degraded the mode (decision 11, deduped by the system post
		* id). 「指定成员」 is always picked by hand (decision 7): the picker opens at any member count —
		* one member included — and nothing is sent until a name is chosen; closing the picker without a
		* choice says so instead of silently keeping an unchanged mode.
		*/
		const DEGRADE_MARK = "回复模式改为仅回应 @";
		function RoomHeader(props) {
			const roomId = props.roomId;
			const summary = useClientState((state) => state.rooms.find((entry) => entry.id === roomId));
			const detail = useClientState((state) => state.room?.id === roomId ? state.room : void 0);
			const room = summary === void 0 || detail === void 0 ? summary : {
				...detail,
				memberCount: detail.memberIds.length,
				postCount: summary.postCount,
				unread: summary.unread,
				lastSeq: summary.lastSeq,
				lastAt: summary.lastAt
			};
			const bots = useClientState((state) => state.bots);
			const posts = useClientState((state) => state.posts.get(roomId) ?? NO_POSTS);
			const store = useClientStore();
			const { notify } = useToast();
			const [picking, setPicking] = (0, react.useState)(false);
			/** Whether the open picker ended in a choice; read on blur so a dismissed picker is announced, not ignored. */
			const picked = (0, react.useRef)(false);
			const seenDegraded = (0, react.useRef)(/* @__PURE__ */ new Set());
			(0, react.useEffect)(() => {
				for (const post of posts) {
					if (post.kind !== "system" || !post.text.includes(DEGRADE_MARK) || seenDegraded.current.has(post.id)) continue;
					seenDegraded.current.add(post.id);
					notify(post.text, "info");
				}
			}, [posts, notify]);
			if (room === void 0) return null;
			const members = (detail?.memberIds ?? []).map((botId) => ({
				id: botId,
				name: bots.find((bot) => bot.id === botId)?.name ?? botId
			}));
			const setMode = async (mode, designatedBotId) => {
				if (mode === room.replyMode && designatedBotId === room.designatedBotId) return;
				await runCommand(store, notify, {
					type: "room.setReplyMode",
					roomId,
					mode,
					designatedBotId
				}, props.t);
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
				className: "br-roomhd",
				"data-bot-rooms-roomhd": roomId,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "br-h1",
						children: room.name
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
						className: "br-meta",
						children: [
							props.t("shell.memberCount", { count: String(room.memberCount) }),
							" · ",
							props.t("shell.postCount", { count: String(room.postCount) })
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-seg",
						title: props.t("shell.replyModeHint"),
						role: "radiogroup",
						"aria-label": props.t("shell.replyModeHint"),
						children: [
							"mentions",
							"bot",
							"all"
						].map((mode) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							role: "radio",
							"aria-checked": room.replyMode === mode,
							className: room.replyMode === mode ? "br-seg__opt br-seg__opt--on" : "br-seg__opt",
							onClick: () => {
								if (mode === "bot") {
									if (room.replyMode === "bot" && room.designatedBotId !== void 0) return;
									picked.current = false;
									setPicking(true);
									return;
								}
								setPicking(false);
								setMode(mode);
							},
							children: props.t(MODE_LABEL[mode])
						}, mode))
					}),
					picking || room.replyMode === "bot" && room.designatedBotId === void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
						className: "br-input br-input--sm",
						autoFocus: true,
						value: "",
						"data-bot-rooms-designated-picker": "",
						onChange: (event) => {
							const id = event.target.value;
							picked.current = true;
							setPicking(false);
							if (id !== "") setMode("bot", id);
						},
						onBlur: () => {
							if (!picked.current) notify(props.t("form.pickDesignated"), "error");
							setPicking(false);
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
							value: "",
							children: props.t("form.pickDesignated")
						}), members.map((member) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
							value: member.id,
							children: member.name
						}, member.id))]
					}) : null,
					room.replyMode === "bot" && room.designatedBotId !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "br-meta",
						children: props.t("shell.designated", { name: members.find((member) => member.id === room.designatedBotId)?.name ?? room.designatedBotId })
					}) : null
				]
			});
		}
		// client/tabs/itemGroups.ts
		function groupItemsBySource(items, posts) {
			const seqs = new Map(posts.map((p) => [p.id, p.seq]));
			const byPost = /* @__PURE__ */ new Map();
			const manual = [];
			for (const item of items) {
				const id = item.sourcePostId;
				if (id === void 0) manual.push({
					sourcePostId: void 0,
					seq: void 0,
					items: [item]
				});
				else {
					const group = byPost.get(id) ?? [];
					group.push(item);
					byPost.set(id, group);
				}
			}
			manual.sort((a, b) => b.items[0].updatedAt - a.items[0].updatedAt);
			return [...[...byPost].map(([sourcePostId, items]) => ({
				sourcePostId,
				seq: seqs.get(sourcePostId),
				items
			})).sort((a, b) => (b.seq ?? -1) - (a.seq ?? -1)), ...manual];
		}
		const counts = /* @__PURE__ */ new WeakMap();
		function itemCountIndexByPost(items) {
			const cached = counts.get(items);
			if (cached) return cached;
			const index = /* @__PURE__ */ new Map();
			for (const { sourcePostId: id } of items) if (id !== void 0) index.set(id, (index.get(id) ?? 0) + 1);
			counts.set(items, index);
			return index;
		}
		function cancelActionOf(item) {
			if (item.sourcePostId === void 0 || !ITEM_OPEN_STATUSES.some((status) => status === item.status)) return void 0;
			return {
				type: "item.transition",
				itemId: item.id,
				to: "canceled"
			};
		}
		function stripMentionPrefix(title, ownerName) {
			let text = title.trim();
			if (ownerName && ownerName.trim().length > 0) {
				const escaped = ownerName.trim().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
				text = text.replace(new RegExp(`^(?:@${escaped}[\\s,，:：、]+)+`, "iu"), "");
			}
			return text.trim() || title.trim();
		}
		function normalizeTitle(title, ownerName) {
			return stripMentionPrefix(title, ownerName).replace(/\s+/gu, " ").toLowerCase();
		}
		function handoffParentBotOf(item) {
			const made = item.events[0];
			if (made?.kind !== "made" || made.actor.kind !== "bot" || !made.actor.botId || made.actor.botId === item.ownerId) return void 0;
			return made.actor.botId;
		}
		/** Build a cycle-safe DFS progression tree inside a `sourcePostId` group using `made.actor.botId`. */
		function buildGroupTree(items) {
			const sorted = [...items].sort((a, b) => a.number - b.number);
			const byOwner = /* @__PURE__ */ new Map();
			for (const item of sorted) if (!byOwner.has(item.ownerId)) byOwner.set(item.ownerId, item);
			const childrenOf = /* @__PURE__ */ new Map();
			const roots = [];
			const parentOf = /* @__PURE__ */ new Map();
			for (const item of sorted) {
				const fromBotId = handoffParentBotOf(item);
				const parent = fromBotId === void 0 ? void 0 : byOwner.get(fromBotId);
				if (parent && parent.id !== item.id) {
					parentOf.set(item.id, parent);
					const list = childrenOf.get(parent.id) ?? [];
					list.push(item);
					childrenOf.set(parent.id, list);
				} else roots.push(item);
			}
			const out = [];
			const visited = /* @__PURE__ */ new Set();
			const visit = (item, depth, parent) => {
				if (visited.has(item.id)) return;
				visited.add(item.id);
				const fromBotId = handoffParentBotOf(item);
				const sameTitleAsParent = parent !== void 0 && normalizeTitle(item.title, item.ownerName) === normalizeTitle(parent.title, parent.ownerName);
				out.push({
					item,
					depth,
					fromBotId,
					sameTitleAsParent
				});
				for (const child of childrenOf.get(item.id) ?? []) visit(child, depth + 1, item);
			};
			for (const root of roots) visit(root, 0);
			for (const item of sorted) if (!visited.has(item.id)) visit(item, 0, parentOf.get(item.id));
			return out;
		}
		function groupSummaryOf(group) {
			const roots = buildGroupTree(group.items).filter((n) => n.depth === 0).map((n) => n.item);
			const lead = roots.find((i) => i.titleSource === "model") ?? roots[0] ?? group.items[0];
			const title = lead ? stripMentionPrefix(lead.title, lead.ownerName) : "";
			const done = group.items.filter((i) => i.status === "done").length;
			const canceled = group.items.filter((i) => i.status === "canceled").length;
			const total = group.items.length;
			return {
				title,
				done,
				canceled,
				total,
				allClosed: total > 0 && done + canceled === total
			};
		}
		/** Resolve the most useful stream message to jump to for an item: its owner's latest reply post, else `sourcePostId`. */
		function resolveItemJump(item, posts) {
			const ops = [];
			for (let i = item.events.length - 1; i >= 0; i -= 1) {
				const op = item.events[i]?.data?.turnOpId;
				if (typeof op === "string" && !ops.includes(op)) ops.push(op);
			}
			if (item.sourcePostId !== void 0 && handoffParentBotOf(item) === void 0) {
				const rootOp = `turn:${item.sourcePostId}:${item.ownerId}`;
				if (!ops.includes(rootOp)) ops.push(rootOp);
			}
			for (const op of ops) {
				const reply = posts.find((p) => p.turnOpId === op && p.kind === "message" && p.author.kind === "bot" && p.author.botId === item.ownerId);
				if (reply) return {
					postId: reply.id,
					seq: reply.seq,
					kind: "reply"
				};
			}
			if (item.sourcePostId !== void 0) {
				const src = posts.find((p) => p.id === item.sourcePostId);
				return {
					postId: item.sourcePostId,
					seq: src?.seq,
					kind: "source"
				};
			}
		}
		/** Resolve the stream post for a hand-off link chip: target reply → system hand-off notice → asker's reply. */
		function resolveHandoffJump(link, posts) {
			const targetOp = `turn:mail:${link.ref}`;
			const targetReply = posts.find((p) => p.turnOpId === targetOp && p.kind === "message" && p.author.kind === "bot");
			if (targetReply) return {
				postId: targetReply.id,
				seq: targetReply.seq,
				kind: "targetReply"
			};
			const notice = posts.find((p) => p.turnOpId === targetOp && p.kind === "system");
			if (notice) return {
				postId: notice.id,
				seq: notice.seq,
				kind: "notice"
			};
			const suffix = `:${link.toBotId}`;
			if (link.ref.endsWith(suffix)) {
				const srcOp = link.ref.slice(0, -suffix.length);
				const srcReply = posts.find((p) => p.turnOpId === srcOp && p.kind === "message");
				if (srcReply) return {
					postId: srcReply.id,
					seq: srcReply.seq,
					kind: "sourceReply"
				};
			}
		}
		/** Resolve the worker progress card post for a dispatch link chip. */
		function resolveDispatchJump(dispatchId, posts) {
			const card = posts.find((p) => p.dispatchId === dispatchId);
			return card ? {
				postId: card.id,
				seq: card.seq,
				kind: "dispatch"
			} : void 0;
		}
		// client/stream/receiptLine.ts
		/** The receipt a notice carries; `undefined` for the two command kinds and for a `turn-failed` that owed no receipt. */
		function noticeReceiptOf(notice) {
			if (notice === void 0 || notice.kind === "handoff-incomplete" || notice.kind === "mail-failed") return void 0;
			return notice.receipt;
		}
		/**
		* An empty `botName` is F18 (the hand-off mail is gone, so nothing names the asker): the line then omits the name and
		* the 「可直接 @A 告知」 tail. Only `failed` reaches that state — every other state is decided with the mail in hand
		* and carries the asker's name — so only it has a nameless sentence.
		*/
		function receiptLineOf(receipt) {
			const name = receipt.botName;
			const target = receipt.targetName ?? "";
			const detail = receipt.detail ?? "";
			switch (receipt.state) {
				case "notified": return {
					key: "stream.receipt.notified",
					params: { name }
				};
				case "absent": return {
					key: "stream.receipt.absent",
					params: { name }
				};
				case "declined": return {
					key: "stream.receipt.declined",
					params: {
						name,
						target
					}
				};
				case "failed": return name === "" ? {
					key: "stream.receipt.failedUnnamed",
					params: { detail }
				} : {
					key: "stream.receipt.failed",
					params: {
						name,
						detail
					}
				};
				case "targetGone": return {
					key: "stream.receipt.targetGone",
					params: {
						name,
						target
					}
				};
			}
		}
		// client/stream/scroll.ts
		/**
		* Scroll the stream to a post and flash it (prototype `goAsk`): the target of the items overview's
		* 「在消息流作答」 link. The post is looked up by its `data-bot-rooms-post` mark (an attribute scan,
		* so no selector escaping); the stream may still be rendering the room, so the lookup repeats on a
		* timer for a bounded number of rounds and reports `false` instead of waiting forever.
		*/
		const FLASH_MS = 1200;
		const ROUND_MS = 20;
		const MAX_ROUNDS = 50;
		function findPostElement(postId) {
			for (const element of document.querySelectorAll("[data-bot-rooms-post]")) if (element.getAttribute("data-bot-rooms-post") === postId) return element;
		}
		/** `true` when the post was found and scrolled to; `false` after `MAX_ROUNDS` without it. */
		async function scrollToPost(postId) {
			for (let round = 0; round < MAX_ROUNDS; round += 1) {
				const target = findPostElement(postId);
				if (target !== void 0) {
					target.scrollIntoView({
						behavior: "smooth",
						block: "center"
					});
					target.classList.add("br-flash");
					setTimeout(() => {
						target.classList.remove("br-flash");
					}, FLASH_MS);
					return true;
				}
				await new Promise((resolve) => {
					setTimeout(resolve, ROUND_MS);
				});
			}
			return false;
		}
		// client/cards/workerLineage.ts
		/**
		* Design 010 §4.3: what a worker card reads about its follow-up lineage. Every fact (round, previous round)
		* is derived on read from the room's `state.dispatches` through `followUpOf` — nothing is stored on the card or the
		* record (N7). `lineageIndexOf` is one pass over that array inside the stream's `useMemo([state.dispatches])`, so the
		* index and every `DispatchDto` reference it hands out stay the same until a dispatch write replaces the array and
		* `memo(Message)` holds across activity pushes, like `groupWorkerApprovals` (design 009). Nothing here throws: a
		* missing ancestor or a cycle leaves the round out and the card renders as an ordinary worker card (L26 / L5).
		* Display only (R1): the card offers no follow-up control, so the index no longer tells a tip from an ancestor.
		*/
		const EMPTY = {
			roundOf: /* @__PURE__ */ new Map(),
			prevOf: /* @__PURE__ */ new Map()
		};
		/**
		* Rounds are numbered only when the walk reaches round 1 within the host's bound (`LIMITS.workerFollowUpRoundsMax + 1`,
		* the depth `lineageOf` still reads): a deeper or broken chain is corrupt on the host side, and a wrong number on the
		* card would be worse than none.
		*/
		function lineageIndexOf(dispatches) {
			if (dispatches.length === 0) return EMPTY;
			const byId = /* @__PURE__ */ new Map();
			for (const record of dispatches) if (!byId.has(record.id)) byId.set(record.id, record);
			const roundOf = /* @__PURE__ */ new Map();
			const prevOf = /* @__PURE__ */ new Map();
			for (const record of dispatches) {
				const path = [];
				const seen = /* @__PURE__ */ new Set();
				let cursor = record;
				while (cursor !== void 0 && !seen.has(cursor.id) && path.length <= LIMITS.workerFollowUpRoundsMax + 1) {
					seen.add(cursor.id);
					path.push(cursor);
					if (cursor.followUpOf === void 0) break;
					cursor = byId.get(cursor.followUpOf);
				}
				if (cursor !== void 0 && cursor.followUpOf === void 0 && path.length <= LIMITS.workerFollowUpRoundsMax + 1) path.forEach((member, at) => {
					roundOf.set(member.id, path.length - at);
				});
				const prev = record.followUpOf === void 0 ? void 0 : byId.get(record.followUpOf);
				if (prev !== void 0) prevOf.set(record.id, prev);
			}
			return {
				roundOf,
				prevOf
			};
		}
		const CARD_STATE_OF = {
			running: "running",
			succeeded: "done",
			failed: "failed",
			unknown: "unknown"
		};
		/** What the in-place 「上一轮」 panel shows about round n−1, all of it from the record the client already holds (分歧十二). */
		function previousRoundPanelOf(prev) {
			const reason = prev.reason === void 0 || prev.reason === "" ? void 0 : cutTailAtCodeUnits(prev.reason, LIMITS.itemTextMax);
			return {
				task: prev.task,
				state: prev.state,
				cardState: CARD_STATE_OF[prev.state],
				reason,
				branch: prev.branch,
				superseded: isFollowUpCancel(prev.reason)
			};
		}
		// client/cards/Cards.tsx
		/**
		* Cards in the stream (decision 6, design 4.5): approval (allow / reject, optional 「总是允许」),
		* question (choices are kept per question: a single-choice question holds exactly one — clicking
		* another option replaces it — a multi-choice question toggles, bounded by its own options; the
		* submit is one entry per question through `answerEntries`) and worker progress (steps). Every
		* decision is one command; the card's state changes arrive through the post's SSE invalidation.
		*
		* S2: a question card with a `callId` and no item belongs to a turn (a ccb-dev / claude-code
		* AskUserQuestion): it answers through `item.answer {postId, choices}` — the raw picks per question,
		* so the agent gets the labels unmunged — and it can be dismissed (`reject`), which denies the ask.
		* Option descriptions and the header are shown when the agent sent them; everything is text, never HTML.
		*
		* Design 010: a worker card that is a follow-up round shows its round, indents under its lineage (a class, never a
		* DOM move — each round keeps its own approvals / receipt / frozen state) and opens an in-place panel on the previous
		* round (`./workerLineage.ts`). Display only (R1): a person who wants the next round quotes this card and @-mentions the
		* dispatching bot, which calls the follow-up tool with the mode it chooses — the card offers no control for it.
		*/
		function ApprovalCard(props) {
			const card = props.post.card;
			const store = useClientStore();
			const { notify } = useToast();
			const [always, setAlways] = (0, react.useState)(false);
			if (card === void 0 || card.type !== "approval") return null;
			const worker = props.variant === "worker";
			const decide = async (decision) => {
				if (card.callId === void 0) return;
				await runCommand(store, notify, {
					type: "approval.decide",
					callId: card.callId,
					decision,
					alwaysAllow: decision === "allow" ? always : void 0
				}, props.t, props.t("toast.decisionSent"));
			};
			const stateLabel = {
				pending: props.t("card.pending"),
				allowed: props.t("card.allowed"),
				rejected: props.t("card.rejected"),
				cancelled: props.t("card.cancelled"),
				unavailable: props.t("card.unavailable")
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: worker ? "br-card br-card--approval br-card--approval-worker" : "br-card br-card--approval",
				"data-bot-rooms-card": "approval",
				"data-state": card.state,
				"data-bot-rooms-worker-approval": worker ? props.post.dispatchId ?? "" : void 0,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
						className: "br-card__head",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: props.t(worker ? "card.workerApprovalTitle" : "card.approvalTitle") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: `br-badge br-badge--${card.state}`,
							children: stateLabel[card.state] ?? card.state
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-card__tool",
						children: card.toolName
					}),
					card.reason !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-dim",
						children: card.reason
					}) : null,
					card.state === "pending" && card.callId !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-card__actions",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
								variant: "primary",
								size: "sm",
								onClick: () => {
									decide("allow");
								},
								children: props.t("card.allow")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
								variant: "outline",
								size: "sm",
								onClick: () => {
									decide("reject");
								},
								children: props.t("card.reject")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
								className: "br-check",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									type: "checkbox",
									checked: always,
									onChange: (event) => {
										setAlways(event.target.checked);
									}
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: props.t("card.alwaysAllow") })]
							})
						]
					}) : null
				]
			});
		}
		function QuestionCard(props) {
			const card = props.post.card;
			const store = useClientStore();
			const { notify } = useToast();
			const [choices, setChoices] = (0, react.useState)({});
			if (card === void 0 || card.type !== "question") return null;
			const turnCard = props.post.itemId === void 0 && card.callId !== void 0;
			const toggle = (index, option) => {
				const multi = card.questions[index]?.multi === true;
				setChoices((current) => {
					const picked = current[index] ?? [];
					if (!multi) return {
						...current,
						[index]: picked.includes(option) ? [] : [option]
					};
					return {
						...current,
						[index]: picked.includes(option) ? picked.filter((label) => label !== option) : [...picked, option]
					};
				});
			};
			const answer = answerEntries(card.questions, card.questions.map((_, index) => choices[index]));
			const submit = async () => {
				if (!answer.ok) return;
				if (props.post.itemId !== void 0) {
					await runCommand(store, notify, {
						type: "item.answer",
						itemId: props.post.itemId,
						answers: [...answer.entries]
					}, props.t, props.t("toast.answerSent"));
					return;
				}
				if (turnCard) await runCommand(store, notify, {
					type: "item.answer",
					postId: props.post.id,
					answers: [...answer.entries],
					choices: card.questions.map((_, index) => [...choices[index] ?? []])
				}, props.t, props.t("toast.answerSent"));
			};
			const dismiss = async () => {
				if (!turnCard) return;
				await runCommand(store, notify, {
					type: "item.answer",
					postId: props.post.id,
					answers: [],
					reject: true
				}, props.t, props.t("toast.answerSent"));
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "br-card br-card--question",
				"data-bot-rooms-card": "question",
				"data-state": card.state,
				"data-bot-rooms-question-kind": turnCard ? "turn" : "item",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
						className: "br-card__head",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: props.t("card.questionTitle") }),
							turnCard && card.title.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-dim",
								children: card.title
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: `br-badge br-badge--${card.state}`,
								children: card.state
							})
						]
					}),
					card.questions.map((question, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-card__q",
						"data-bot-rooms-question": index,
						children: [
							question.header !== void 0 && question.header.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "br-card__qhead br-dim",
								"data-bot-rooms-question-header": index,
								children: question.header
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [card.questions.length > 1 ? `${String(index + 1)}. ` : "", question.prompt] }),
							card.state === "open" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "br-checks",
								children: question.options.map((option, at) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
									className: "br-check",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										type: question.multi === true ? "checkbox" : "radio",
										name: `br-q-${props.post.id}-${String(index)}`,
										checked: (choices[index] ?? []).includes(option),
										onChange: () => {
											toggle(index, option);
										}
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [
										option,
										question.recommended === at ? props.t("card.recommended") : "",
										question.descriptions?.[at] !== void 0 && question.descriptions[at].length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: "br-dim",
											children: [" — ", question.descriptions[at]]
										}) : null
									] })]
								}, option))
							}) : (card.answer ?? []).length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "br-dim",
								children: props.t("card.noAnswer")
							}) : (card.answer ?? []).map((entry, at) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "br-dim",
								children: entry
							}, `${String(at)}-${entry}`))
						]
					}, `${String(index)}-${question.prompt}`)),
					card.state === "open" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [answer.ok ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-hint br-hint--warn",
						"data-bot-rooms-question-reason": answer.code,
						children: props.t("card.answerAll")
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-card__actions",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--primary br-btn--sm",
							disabled: !answer.ok,
							onClick: () => {
								submit();
							},
							children: props.t("card.answer")
						}), turnCard ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--sm",
							"data-bot-rooms-question-dismiss": true,
							onClick: () => {
								dismiss();
							},
							children: props.t("card.dismiss")
						}) : null]
					})] }) : null
				]
			});
		}
		function WorkerCard(props) {
			const card = props.post.card;
			const store = useClientStore();
			const { notify } = useToast();
			const [prevOpen, setPrevOpen] = (0, react.useState)(false);
			if (card === void 0 || card.type !== "worker") return null;
			const dispatchId = props.post.dispatchId;
			const cancel = async () => {
				if (dispatchId === void 0) return;
				await runCommand(store, notify, {
					type: "dispatch.cancel",
					dispatchId,
					reason: "cancelled from the worker card"
				}, props.t, props.t("toast.dispatchCancelled"));
			};
			const round = dispatchId === void 0 ? void 0 : props.lineage.roundOf.get(dispatchId);
			const prev = dispatchId === void 0 ? void 0 : props.lineage.prevOf.get(dispatchId);
			const prevPanel = prev === void 0 ? void 0 : previousRoundPanelOf(prev);
			const prevPanelId = dispatchId === void 0 ? void 0 : `br-prev-panel-${dispatchId}`;
			const jumpToPrev = async () => {
				if (prev?.progressPostId === void 0) return;
				store.expandClearPost(props.post.roomId, prev.progressPostId);
				if (!await scrollToPost(prev.progressPostId)) notify(props.t("stream.quoteMissing"), "info");
			};
			const stateLabel = props.t(`card.worker.${card.state}`);
			const receipt = noticeReceiptOf(props.receipt?.notice);
			const line = receipt === void 0 ? void 0 : receiptLineOf(receipt);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: round !== void 0 && round > 1 ? "br-card br-card--worker br-card--round" : "br-card br-card--worker",
				"data-bot-rooms-card": "worker",
				"data-state": card.state,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
						className: "br-card__head",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: props.t("card.workerTitle") }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "br-card__badges",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: `br-badge br-badge--${card.state}`,
								children: stateLabel
							}), round !== void 0 && round > 1 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-badge br-badge--round",
								"data-bot-rooms-round": round,
								children: props.t("card.roundLabel", { n: round })
							}) : null]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-card__task",
						children: card.task
					}),
					card.branch !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-dim",
						children: card.branch
					}) : null,
					props.receipt === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-card__receipt br-dim",
						"data-bot-rooms-worker-receipt": dispatchId ?? "",
						"data-state": receipt?.state,
						children: [props.receipt.text, line === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [" · ", props.t(line.key, line.params)] })]
					}),
					prevPanel === void 0 || prev === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-card__prev",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--ghost br-btn--sm",
							"data-bot-rooms-prev-round": dispatchId ?? "",
							"aria-expanded": prevOpen,
							"aria-controls": prevPanelId,
							onClick: () => {
								setPrevOpen((was) => !was);
							},
							children: props.t("card.previousRound")
						}), prevOpen ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "br-card__prevpanel",
							id: prevPanelId,
							"data-bot-rooms-prev-panel": prev.id,
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "br-card__task",
									children: prevPanel.task
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "br-dim",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: `br-badge br-badge--${prevPanel.cardState}`,
											children: props.t(`card.worker.${prevPanel.cardState}`)
										}),
										" ",
										prevPanel.branch
									]
								}),
								prevPanel.superseded ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "br-dim",
									children: props.t("card.previousRoundSuperseded")
								}) : prevPanel.reason === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "br-card__report",
									children: prevPanel.reason
								}),
								prev.progressPostId === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "br-link",
									"data-bot-rooms-prev-jump": prev.progressPostId,
									onClick: () => {
										jumpToPrev();
									},
									children: props.t("card.previousRoundJump")
								})
							]
						}) : null]
					}),
					props.approvals !== void 0 && props.approvals.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-card__approvals",
						"data-bot-rooms-worker-approvals": dispatchId ?? "",
						children: props.approvals.map((approval) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ApprovalCard, {
							post: approval,
							variant: "worker",
							t: props.t
						}, approval.id))
					}) : null,
					card.state === "running" && dispatchId !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-card__actions",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "br-btn br-btn--sm",
							onClick: () => {
								cancel();
							},
							children: props.t("card.cancelWorker")
						})
					}) : null,
					card.steps !== void 0 && card.steps.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ol", {
						className: "br-steps",
						children: card.steps.map((step, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
							className: step.state === void 0 ? "" : `br-steps__${step.state}`,
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "br-dim",
									children: new Date(step.at).toLocaleTimeString()
								}),
								" ",
								step.text
							]
						}, `${String(step.at)}-${String(index)}`))
					}) : null
				]
			});
		}
		// client/cards/workerApprovals.ts
		function groupWorkerApprovals(posts) {
			const workerDispatches = /* @__PURE__ */ new Set();
			const approvalsOf = /* @__PURE__ */ new Map();
			const receipts = /* @__PURE__ */ new Map();
			for (const post of posts) {
				if (post.card === void 0) {
					const notice = post.notice;
					if (notice?.kind === "worker-failed") receipts.set(notice.dispatchId, [...receipts.get(notice.dispatchId) ?? [], post]);
					continue;
				}
				const dispatchId = post.dispatchId;
				if (dispatchId === void 0) continue;
				if (post.card.type === "worker") workerDispatches.add(dispatchId);
				else if (post.card.type === "approval") approvalsOf.set(dispatchId, [...approvalsOf.get(dispatchId) ?? [], post]);
			}
			const nested = /* @__PURE__ */ new Set();
			for (const [dispatchId, list] of approvalsOf) {
				if (!workerDispatches.has(dispatchId)) {
					approvalsOf.delete(dispatchId);
					continue;
				}
				for (const post of list) nested.add(post.id);
			}
			const receiptOf = /* @__PURE__ */ new Map();
			for (const [dispatchId, list] of receipts) {
				if (!workerDispatches.has(dispatchId)) continue;
				const latest = list.reduce((newest, post) => post.seq > newest.seq ? post : newest);
				receiptOf.set(dispatchId, latest);
				nested.add(latest.id);
			}
			return {
				approvalsOf,
				receiptOf,
				nested
			};
		}
		// client/stream/activityModel.ts
		const NO_PARAMS = Object.freeze({});
		const NO_PARTS = Object.freeze([]);
		const NO_TURNS = Object.freeze([]);
		/** `{n} 秒` / `{n} 分 {s} 秒` / `{n} 小时 {m} 分`, floored; a negative reading (client clock behind the host's) reads 0. */
		function formatDuration(ms, t) {
			const seconds = Math.max(0, Math.floor(ms / 1e3));
			if (seconds < 60) return t("activity.seconds", { n: seconds });
			const minutes = Math.floor(seconds / 60);
			if (minutes < 60) return t("activity.minutesSeconds", {
				n: minutes,
				s: seconds % 60
			});
			return t("activity.hoursMinutes", {
				n: Math.floor(minutes / 60),
				m: minutes % 60
			});
		}
		/**
		* The running stopwatch reads `activity.startedAt` (the attempt's `deliveredAt`), never `entry.since`:
		* both exits pass `now()` on every push, so a 1/s push would reset `since` every second and the clock would
		* read 0 forever. `since` is only the fallback for an entry without a ring, which never reaches the block.
		*/
		function runningElapsedMs(entry, now) {
			return now - (entry.activity?.startedAt ?? entry.since);
		}
		/**
		* Whether the step list has anything to show (a line, or the 「更早的 N 步已省略」 row): a ring exists from the
		* first signal of any kind, so a turn that only streamed text has a ring with no tool line — no toggle then.
		*/
		function hasStepList(activity) {
			return activity.steps.length + activity.dropped > 0;
		}
		/**
		* The summary line of a settled turn: done → 「已完成，用时 {duration}」 (「已完成」 without a `ranMs`) plus
		* 「{count} 次工具调用」 when there was one; failed / cancelled → 「{count} 步」 (every tool call, dropped ones
		* included, the same number the running header showed) — nothing when the turn made no tool call: the notice
		* already says why it ended, and 「处理失败 · 0 步」 over an empty list says nothing. Any other state says nothing.
		*/
		function summaryPartsOf(state, activity, t) {
			if (state === "done") {
				const head = activity.ranMs === void 0 ? {
					key: "activity.done",
					params: NO_PARAMS
				} : {
					key: "activity.doneIn",
					params: { duration: formatDuration(activity.ranMs, t) }
				};
				return activity.toolCalls > 0 ? [head, {
					key: "activity.toolCalls",
					params: { count: activity.toolCalls }
				}] : [head];
			}
			if (activity.toolCalls === 0) return NO_PARTS;
			if (state === "failed") return [{
				key: "activity.failed",
				params: { count: activity.toolCalls }
			}];
			if (state === "cancelled") return [{
				key: "activity.stopped",
				params: { count: activity.toolCalls }
			}];
			return NO_PARTS;
		}
		/**
		* Design 011 §4.5: the 「分叉 n」 badge part of a fork turn's head — only when `entry.fork` is there. The key is host
		* memory (`lineOf`, N3): absent on a trunk turn, on a reserved entry and on every entry after a restart, and the
		* client does nothing about that (the badge simply goes away).
		*/
		function forkPartOf(entry) {
			return entry.fork === void 0 ? void 0 : {
				key: "activity.fork",
				params: { n: entry.fork }
			};
		}
		/** The three `queuedReason` values → their placeholder sentence (design 011 分歧三); `trunk-busy` is the neutral one. */
		const QUEUED_KEYS = {
			"no-fork": "stream.queuedNoFork",
			"lines-full": "stream.queuedLinesFull",
			"trunk-busy": "stream.queuedTrunkBusy"
		};
		/**
		* The placeholder sentence of a running row (design 011 §4.5): a reserved turn waiting behind a busy trunk with a
		* reason says why (`{name} 的主线在忙 · 排队中（…）`); every other row — a delivered turn without a ring, a reserved
		* turn the host gave no reason, a fork whose open is in flight — keeps today's 「{name} 思考中」. Every key takes `{name}`.
		*/
		function placeholderKeyOf(entry) {
			return entry.state === "reserved" && entry.queuedReason !== void 0 ? QUEUED_KEYS[entry.queuedReason] : "stream.thinking";
		}
		/**
		* #27: the 「停止」 a running row offers. The host's `turn.cancel` aborts a delivered turn and settles a reserved
		* one, so every row the stream lists as running is stoppable; a terminal row offers nothing. Pure, so the gate is
		* testable without a DOM.
		*/
		function stopTurnCommandOf(entry) {
			return entry.state === "reserved" || entry.state === "delivered" ? {
				type: "turn.cancel",
				operationId: entry.operationId
			} : void 0;
		}
		function sameEntries(a, b) {
			return a.length === b.length && a.every((entry, index) => entry === b[index]);
		}
		function createFailedTurnsIndex() {
			let previous = /* @__PURE__ */ new Map();
			return (turns) => {
				const next = /* @__PURE__ */ new Map();
				for (const entry of turns.values()) {
					if (entry.postId === void 0 || entry.state !== "failed" && entry.state !== "unknown") continue;
					const kept = next.get(entry.postId);
					if (kept === void 0) next.set(entry.postId, [entry]);
					else next.set(entry.postId, [...kept, entry]);
				}
				for (const [postId, inputs] of next) {
					const before = previous.get(postId);
					if (before !== void 0 && sameEntries(before, inputs)) next.set(postId, before);
				}
				previous = next;
				return next;
			};
		}
		// client/stream/fold.ts
		const NONE = Object.freeze([]);
		/** A card a person still has to answer; the same pair of states `client/shell/botLight.ts` lights `waiting` for. */
		function isWaitingCard(post) {
			if (post.card === void 0) return false;
			return post.card.type === "approval" && post.card.state === "pending" || post.card.type === "question" && post.card.state === "open";
		}
		/** Design 004 §4.5 「worker 审批嵌套」: a `pending` worker approval after the clear point whose worker card is in the region. */
		function orphanedWorkerApprovals(posts, folded, clearPoint) {
			const foldedDispatches = /* @__PURE__ */ new Set();
			for (const post of folded) if (post.card?.type === "worker" && post.dispatchId !== void 0) foldedDispatches.add(post.dispatchId);
			if (foldedDispatches.size === 0) return NONE;
			return posts.filter((post) => post.seq > clearPoint.seq && post.dispatchId !== void 0 && foldedDispatches.has(post.dispatchId) && post.card?.type === "approval" && post.card.state === "pending");
		}
		/**
		* Splits the loaded posts of a room at its clear point. `visible` is the input list itself (same reference)
		* when nothing is folded, so a `useMemo` over it does not churn; `folded` / `pending` describe the region
		* regardless of `expanded` (the fold row only shows while folded).
		*/
		function foldPosts(posts, clearPoint, expanded) {
			if (clearPoint === void 0) return {
				visible: posts,
				folded: NONE,
				pending: NONE
			};
			const folded = posts.filter((post) => post.seq <= clearPoint.seq);
			if (folded.length === 0) return {
				visible: posts,
				folded: NONE,
				pending: NONE
			};
			const waiting = folded.filter(isWaitingCard);
			const pending = expanded ? waiting : [...waiting, ...orphanedWorkerApprovals(posts, folded, clearPoint)];
			if (expanded) return {
				visible: posts,
				folded,
				pending: pending.length === 0 ? NONE : pending
			};
			return {
				visible: posts.filter((post) => post.seq > clearPoint.seq),
				folded,
				pending: pending.length === 0 ? NONE : pending
			};
		}
		// client/stream/quoteTarget.ts
		function quoteTargetOf(post, turns, bots) {
			if ((post.kind === "message" || post.kind === "card") && post.author.kind === "bot") return {
				postId: post.id,
				botId: post.author.botId,
				name: post.author.name,
				excerpt: quoteExcerpt(post.text)
			};
			if (post.kind === "message" && post.author.kind === "human") return {
				postId: post.id,
				name: "",
				excerpt: quoteExcerpt(post.text)
			};
			if (post.kind === "system" && post.turnOpId !== void 0) {
				const botId = turns.get(post.turnOpId)?.botId;
				const name = bots.find((bot) => bot.id === botId)?.name;
				if (botId === void 0 || name === void 0) return void 0;
				return {
					postId: post.id,
					botId,
					name,
					excerpt: quoteExcerpt(post.text)
				};
			}
		}
		// client/stream/noticeAction.ts
		/**
		* `undefined` = no button. `retryable` is the clear-point gate (design 004 F13): the host refuses `turn.retry` and
		* `handoff.retry` for a pre-clear post, so those buttons go; 「重发」 is not a turn retry and stays. A `targetGone`
		* receipt means the failed turn's bot is deleted, so `turn.retry` must be refused (BotNotFound): no button either.
		*/
		function noticeActionOf(notice, retryable) {
			if (notice === void 0) return void 0;
			switch (notice.kind) {
				case "handoff-incomplete": return retryable ? {
					command: {
						type: "handoff.retry",
						turnOpId: notice.turnOpId
					},
					labelKey: "stream.retryHandoff",
					doneKey: "toast.handoffRetrySent"
				} : void 0;
				case "mail-failed": return {
					command: {
						type: "item.resend",
						itemId: notice.itemId,
						eventId: notice.eventId
					},
					labelKey: "stream.resend",
					doneKey: "toast.resendSent"
				};
				case "turn-failed": return retryable && notice.receipt?.state !== "targetGone" ? {
					command: {
						type: "turn.retry",
						operationId: notice.turnOpId
					},
					labelKey: "stream.retry",
					doneKey: "toast.retrySent"
				} : void 0;
				default: return;
			}
		}
		/**
		* Design 004 F13 / #2: the clear-point gate of a system post's notice buttons. The host refuses a retry at or under
		* the current clear point by the seq of the post the turn was triggered through (`triggerSeqOf`), never by the
		* notice post's own seq — the notice always lands after the point. `triggerSeq` is that anchor, computed by the
		* host on the wire; absent (a wake, a card-less dispatch, an older host) falls back to the notice's own seq, the
		* gate before #2. Absent clear point: nothing is gated.
		*/
		function noticeRetryableOf(post, clearSeq) {
			if (clearSeq === void 0) return true;
			const notice = post.notice;
			return ((notice?.kind === "handoff-incomplete" || notice?.kind === "turn-failed" ? notice.triggerSeq : void 0) ?? post.seq) > clearSeq;
		}
		// client/stream/markdownLabels.ts
		function roomMarkdownLabels(t) {
			return {
				code: {
					copyLabel: t("markdown.copy"),
					copiedLabel: t("markdown.copied"),
					toolbarLabels: {
						codeLabel: t("markdown.codeBlock"),
						wrapLabel: t("markdown.wrap"),
						unwrapLabel: t("markdown.unwrap")
					}
				},
				footnotes: t("markdown.footnotes")
			};
		}
		// client/stream/RoomMarkdown.tsx
		/**
		* Room-side adapter for the dsh chat renderer. The primitive is shared by the
		* baseline module table; this file only supplies room copy and the external-link
		* delegate, with stable identities so MarkdownText's memo and streaming cache
		* survive store updates. The copy lives in `./markdownLabels.ts` (pure).
		*/
		const openExternalLink = (url) => {
			window.open(url, "_blank", "noopener,noreferrer");
		};
		function RoomMarkdownProvider({ children }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.MarkdownDelegateProvider, {
				openExternalLink,
				children
			});
		}
		function RoomMarkdown({ text, labels }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "br-msg__md",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.MarkdownText, {
					text,
					labels
				})
			});
		}
		// client/stream/TurnActivity.tsx
		/**
		* Turn activity (design 008 §4.3, K10): what a bot is doing while its turn runs, and the one-line summary
		* left above its reply once the turn settled. Both read one board entry through the `selectTurnEntry`
		* selector, so only this component re-renders on a push (F20); the expansion state is local, so the summary
		* starts collapsed each time it mounts. Step lines are plain text, like the worker card's. Design 011 §4.5: a fork
		* turn's head carries the 「分叉 n」 badge from `entry.fork` (host memory; gone after a restart, not special-cased).
		* #27: a running row offers 「停止」 beside its head — a sibling of the toggle, never inside it (no button in a button).
		*/
		const STOPWATCH_HZ_MS = 1e3;
		/** Design 011 §4.5: 「分叉 n」 on a fork turn's head (running and summary alike); a trunk turn renders nothing here. */
		function ForkBadge(props) {
			const part = forkPartOf(props.entry);
			return part === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: "br-badge br-badge--fork",
				"data-bot-rooms-fork": props.entry.fork,
				children: props.t(part.key, part.params)
			});
		}
		/**
		* Tool lines, oldest first: 「更早的 N 步已省略」 when the ring dropped lines (F4). The running / done / failed
		* mark is drawn by CSS (`::before`) and the state is said in a visually hidden span, so it never relies on
		* colour alone.
		*/
		function StepList(props) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("ol", {
				className: "br-steps br-activity__steps",
				"aria-label": props.t("activity.stepsLabel"),
				"data-bot-rooms-activity-steps": true,
				children: [props.activity.dropped > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", {
					className: "br-steps__omitted br-dim",
					children: props.t("activity.stepsOmitted", { count: props.activity.dropped })
				}) : null, props.activity.steps.map((step, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
					className: `br-steps__${step.state}`,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "br-sr-only",
						children: props.t(`activity.state.${step.state}`)
					}), step.text]
				}, `${String(step.at)}-${String(index)}`))]
			});
		}
		/**
		* #27: the 「停止」 of a running row (the activity block's head row and the 「思考中」 placeholder alike). One command,
		* `turn.cancel`; the host answers with the 「已取消」 notice — and, for a hand-off, the receipt to the asker (design 009)
		* — so the button rests after one acceptance like the retry buttons do. A refusal is toasted by `runCommand`.
		*/
		function StopTurnButton(props) {
			const store = useClientStore();
			const { notify } = useToast();
			const [sent, setSent] = (0, react.useState)(false);
			const command = stopTurnCommandOf({
				state: props.state,
				operationId: props.operationId
			});
			if (command === void 0) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: "br-btn br-btn--ghost br-btn--sm br-activity__stop",
				"data-bot-rooms-stop-turn": props.operationId,
				disabled: sent,
				onClick: () => {
					runCommand(store, notify, command, props.t, props.t("toast.turnCancelled")).then((ok) => {
						if (ok) setSent(true);
					});
				},
				children: props.t("activity.stop")
			});
		}
		/**
		* The head line: a collapse toggle when there is a step list to open, otherwise plain text — a ring with no
		* tool line (a turn that only streamed text) has nothing to expand, so it gets no chevron and no toggle.
		*/
		function Head(props) {
			if (!props.expandable) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "br-activity__head br-activity__head--plain",
				children: props.children
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
				type: "button",
				className: "br-activity__head",
				"aria-expanded": props.open,
				title: props.t(props.open ? "activity.collapse" : "activity.expand"),
				"data-bot-rooms-activity-toggle": props.operationId,
				onClick: props.onToggle,
				children: [props.children, /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: "br-activity__chevron",
					"aria-hidden": "true",
					children: props.open ? "▾" : "▸"
				})]
			});
		}
		/**
		* The running block (replaces the 「思考中」 placeholder for a delivered turn that has a ring): 「● {name} 正在工作 ·
		* 第 N 步 · {duration}」 as a collapse toggle over the open list. The stopwatch is a local 1 Hz interval reading
		* `activity.startedAt`; a reserved entry (a retry still carrying the previous attempt's frozen ring) never
		* mounts it — the stream keeps the placeholder for those.
		*/
		function TurnActivityRunning(props) {
			const entry = useClientState((state) => selectTurnEntry(state, props.operationId));
			const [open, setOpen] = (0, react.useState)(true);
			const [now, setNow] = (0, react.useState)(() => Date.now());
			(0, react.useEffect)(() => {
				const timer = setInterval(() => {
					setNow(Date.now());
				}, STOPWATCH_HZ_MS);
				return () => {
					clearInterval(timer);
				};
			}, []);
			const activity = entry?.activity;
			if (entry === void 0 || activity === void 0 || entry.state !== "delivered") return null;
			const title = [
				props.t("activity.working", { name: props.name }),
				...activity.toolCalls > 0 ? [props.t("activity.step", { count: activity.toolCalls })] : [],
				formatDuration(runningElapsedMs(entry, now), props.t)
			].join(" · ");
			const expandable = hasStepList(activity);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "br-activity br-activity--running",
				"data-bot-rooms-activity": props.operationId,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "br-activity__row",
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Head, {
						expandable,
						open,
						operationId: props.operationId,
						t: props.t,
						onToggle: () => {
							setOpen((was) => !was);
						},
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ForkBadge, {
								entry,
								t: props.t
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-activity__dot",
								"aria-hidden": "true",
								children: "●"
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.TextShimmer, {
								active: true,
								children: title
							})
						]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(StopTurnButton, {
						operationId: props.operationId,
						state: entry.state,
						t: props.t
					})]
				}), open && expandable ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(StepList, {
					activity,
					t: props.t
				}) : null]
			});
		}
		/**
		* The summary line above a reply or a turn notice: a button that toggles the step list (collapsed by default),
		* or plain text for a done turn without a tool line. Nothing renders for a turn without a ring or in a state
		* that has no summary (running, unknown, a failure with no tool call).
		*/
		function TurnActivitySummary(props) {
			const entry = useClientState((state) => selectTurnEntry(state, props.operationId));
			const [open, setOpen] = (0, react.useState)(false);
			const activity = entry?.activity;
			if (entry === void 0 || activity === void 0) return null;
			const parts = summaryPartsOf(entry.state, activity, props.t);
			if (parts.length === 0) return null;
			const expandable = hasStepList(activity);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "br-activity br-activity--summary",
				"data-bot-rooms-activity-summary": props.operationId,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Head, {
					expandable,
					open,
					operationId: props.operationId,
					t: props.t,
					onToggle: () => {
						setOpen((was) => !was);
					},
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ForkBadge, {
						entry,
						t: props.t
					}), parts.map((part) => props.t(part.key, part.params)).join(" · ")]
				}), open && expandable ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(StepList, {
					activity,
					t: props.t
				}) : null]
			});
		}
		// client/stream/Stream.tsx
		/**
		* Message stream (design 4.3 read path, S3): posts by `seq` (parallel replies interleave in
		* landing order, decision 10), bot replies with avatar + name, system notices dim, card posts
		* through `client/cards`, a 「思考中」 placeholder per bot with a reserved / delivered turn
		* (design "保留「思考中」占位"), a retry button on a failed turn (F1), and the two system notices
		* that carry a command of their own: 「重试交接」 (F31) and 「重发」 (F26 / F32). A worker's approval
		* card (an approval post carrying the dispatch id) is not a row of its own: it hangs on that dispatch's
		* progress card (`client/cards/workerApprovals.ts`), as does the worker-failed receipt line (design 009).
		* Design 009: a turn's failure notice offers 「重试」 and shows the receipt's result line (「已通知 …」)
		* from the notice's `receipt` (`./noticeAction.ts`, `./receiptLine.ts`). A bot reply offers 「引用」 (quote it in the
		* composer); a post that quotes one shows the quote block. Design 004: the posts at or below the room's
		* clear point fold into one row above a divider (`./fold.ts`); a jump to a folded post unfolds it first.
		* Design 008: a running turn with an activity ring shows `TurnActivityRunning` instead of the placeholder,
		* and a reply / turn notice carries the turn's summary line (`./TurnActivity.tsx`). Design 011 §4.5: a reserved turn
		* waiting behind a busy trunk says why (`queuedReason`, `./activityModel.ts` `placeholderKeyOf`); the 「分叉 n」 badge is the activity head's.
		*/
		function Stream(props) {
			const roomId = props.roomId;
			const items = useClientState((state) => state.items.get(roomId) ?? NO_ITEMS);
			const itemCountByPost = (0, react.useMemo)(() => itemCountIndexByPost(items), [items]);
			const posts = useClientState((state) => state.posts.get(roomId) ?? NO_POSTS);
			const turns = useClientState((state) => state.turns);
			const bots = useClientState((state) => state.bots);
			const store = useClientStore();
			const { notify } = useToast();
			const state = useClientState((snapshot) => snapshot);
			const running = selectRunningTurns(state, roomId);
			const bottom = (0, react.useRef)(null);
			const count = (0, react.useRef)(0);
			const cachedClear = useClientState((snapshot) => snapshot.expandedClears.get(roomId));
			const clearPoint = state.room?.clearPoint ?? cachedClear;
			const expanded = cachedClear?.expanded ?? false;
			const clearSeq = clearPoint?.seq;
			const fold = (0, react.useMemo)(() => foldPosts(posts, clearSeq === void 0 ? void 0 : { seq: clearSeq }, expanded), [
				posts,
				clearSeq,
				expanded
			]);
			const groups = (0, react.useMemo)(() => groupWorkerApprovals(fold.visible), [fold.visible]);
			const dispatches = useClientState((state) => state.dispatches);
			const lineage = (0, react.useMemo)(() => lineageIndexOf(dispatches), [dispatches]);
			const markdownLabels = (0, react.useMemo)(() => roomMarkdownLabels(props.t), [props.t]);
			(0, react.useEffect)(() => {
				if (posts.length === count.current) return;
				count.current = posts.length;
				bottom.current?.scrollIntoView({ block: "end" });
			}, [posts.length]);
			const [failedTurnsIndexOf] = (0, react.useState)(createFailedTurnsIndex);
			const failedByPost = (0, react.useMemo)(() => failedTurnsIndexOf(turns), [failedTurnsIndexOf, turns]);
			const nameOf = (0, react.useMemo)(() => {
				const names = new Map(bots.map((bot) => [bot.id, bot.name]));
				return (botId) => names.get(botId) ?? botId;
			}, [bots]);
			const older = async () => {
				const first = posts[0]?.seq;
				if (first === void 0 || first <= 1) return;
				await store.loadOlder(roomId, first);
			};
			const foldedUp = fold.folded.length > 0 && !expanded;
			const cut = fold.folded.length === 0 ? -1 : fold.visible.findIndex((post) => clearSeq !== void 0 && post.seq > clearSeq);
			const dividerAt = cut === -1 && fold.folded.length > 0 ? fold.visible.length : cut;
			const dividerTime = state.room?.clearPoint?.at;
			const divider = /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
				className: "br-divider",
				"data-bot-rooms-clear-divider": clearSeq,
				"aria-label": props.t("stream.cleared"),
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: dividerTime === void 0 ? props.t("stream.cleared") : props.t("stream.clearedAt", { time: new Date(dividerTime).toLocaleString() }) }), expanded && fold.folded.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: "br-btn br-btn--ghost br-btn--sm",
					"data-bot-rooms-collapse": clearSeq,
					onClick: () => {
						store.collapseClear(roomId);
					},
					children: props.t("stream.collapse")
				}) : null]
			});
			const rows = (list) => list.map((post) => {
				if (groups.nested.has(post.id)) return null;
				const dispatchId = post.card?.type === "worker" ? post.dispatchId : void 0;
				const approvals = dispatchId === void 0 ? void 0 : groups.approvalsOf.get(dispatchId);
				const receipt = dispatchId === void 0 ? void 0 : groups.receiptOf.get(dispatchId);
				return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Message, {
					itemCount: itemCountByPost.get(post.id) ?? 0,
					post,
					approvals,
					receipt,
					lineage,
					failedTurns: failedByPost.get(post.id) ?? NO_TURNS,
					clearSeq,
					t: props.t,
					notify,
					store,
					nameOf,
					labels: markdownLabels
				}, post.id);
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "br-stream",
				"data-bot-rooms-stream": roomId,
				children: [
					posts.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "br-empty",
						children: props.t("shell.noMessages")
					}) : null,
					posts.length > 0 && posts[0].seq > 1 && !foldedUp ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "br-btn br-btn--ghost br-btn--sm",
						onClick: () => {
							older();
						},
						children: props.t("stream.loadOlder")
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(RoomMarkdownProvider, { children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("ol", {
						className: "br-msgs",
						children: [foldedUp && clearSeq !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", {
							className: "br-fold",
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
								type: "button",
								className: "br-btn br-btn--ghost br-btn--sm",
								"data-bot-rooms-fold": clearSeq,
								onClick: () => {
									store.expandClear(roomId);
								},
								children: [fold.pending.length > 0 ? props.t("stream.foldPending", {
									count: clearSeq,
									pending: fold.pending.length
								}) : props.t("stream.fold", { count: clearSeq }), fold.folded.length < clearSeq ? props.t("stream.foldMore") : null]
							})
						}) : null, dividerAt < 0 ? rows(fold.visible) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
							rows(fold.visible.slice(0, dividerAt)),
							divider,
							rows(fold.visible.slice(dividerAt))
						] })]
					}) }),
					running.map((entry) => entry.state === "delivered" && entry.activity !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(TurnActivityRunning, {
						operationId: entry.operationId,
						name: nameOf(entry.botId),
						t: props.t
					}, entry.operationId) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-thinking",
						"data-bot-rooms-thinking": entry.botId,
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-ava br-ava--sm",
								style: { background: bots.find((bot) => bot.id === entry.botId)?.avatarColor },
								children: nameOf(entry.botId).slice(0, 1)
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.TextShimmer, {
								active: true,
								className: "br-dim",
								"data-bot-rooms-queued-reason": entry.queuedReason,
								children: props.t(placeholderKeyOf(entry), { name: nameOf(entry.botId) })
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(StopTurnButton, {
								operationId: entry.operationId,
								state: entry.state,
								t: props.t
							})
						]
					}, entry.operationId)),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { ref: bottom })
				]
			});
		}
		/**
		* `memo` (design 008 §4.3): every prop is reference-stable across an activity push — `post` and `approvals`
		* come from the memoized fold, `failedTurns` from the stable index, `lineage` from the memoized dispatch index (design 010),
		* `nameOf` / `labels` from `useMemo`, and
		* `retryable` is derived here from `clearSeq` — so a bot post's Markdown (itself unmemoized) does not re-render
		* once per second per running turn.
		*/
		const Message = (0, react.memo)(function Message(props) {
			const { post, failedTurns, t } = props;
			const retryable = props.clearSeq === void 0 || post.seq > props.clearSeq;
			if (post.kind === "system") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(SystemPost, {
				post,
				retryable: noticeRetryableOf(post, props.clearSeq),
				store: props.store,
				notify: props.notify,
				t
			});
			const bot = post.author.kind === "bot" ? post.author : void 0;
			const botInfo = bot === void 0 ? void 0 : props.store.getSnapshot().bots.find((entry) => entry.id === bot.botId);
			const failed = failedTurns.length > 0;
			if (post.kind === "card" && post.card !== void 0) {
				const target = quoteTargetOf(post, props.store.getSnapshot().turns, props.store.getSnapshot().bots);
				return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
					className: "br-msg br-msg--card",
					"data-bot-rooms-post": post.id,
					children: [
						post.card.type === "approval" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ApprovalCard, {
							post,
							t
						}) : null,
						post.card.type === "question" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(QuestionCard, {
							post,
							t
						}) : null,
						post.card.type === "worker" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(WorkerCard, {
							post,
							approvals: props.approvals,
							receipt: props.receipt,
							lineage: props.lineage,
							t
						}) : null,
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(QuoteRow, {
							target,
							roomId: post.roomId,
							store: props.store,
							t
						})
					]
				});
			}
			const body = /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
				post.turnOpId === void 0 || bot === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(TurnActivitySummary, {
					operationId: post.turnOpId,
					t
				}),
				post.replyTo === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(QuoteBlock, {
					replyTo: post.replyTo,
					roomId: post.roomId,
					store: props.store,
					t,
					notify: props.notify
				}),
				/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "br-msg__meta",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: bot === void 0 ? t("stream.you") : bot.name }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "br-dim",
							children: new Date(post.createdAt).toLocaleTimeString()
						}),
						failed ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "br-badge br-badge--failed",
							children: t("stream.failed")
						}) : null
					]
				}),
				bot === void 0 && props.itemCount > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: "br-badge br-badge--items",
					"data-bot-rooms-post-items": post.id,
					title: t("stream.workItemsNote"),
					children: t("stream.workItems", { count: props.itemCount })
				}) : null,
				bot === void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.UserTextRun, { text: post.text }) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(RoomMarkdown, {
					text: post.text,
					labels: props.labels
				}),
				post.turnOpId === void 0 || bot === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "br-turnchips",
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(CatchUpChip, {
						operationId: post.turnOpId,
						botName: bot.name,
						store: props.store,
						t
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(SentBodyChip, {
						operationId: post.turnOpId,
						store: props.store,
						t
					})]
				}),
				!retryable ? null : failedTurns.map((failedTurn) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
					type: "button",
					className: "br-btn br-btn--sm",
					"data-bot-rooms-retry": failedTurn.operationId,
					onClick: () => {
						runCommand(props.store, props.notify, {
							type: "turn.retry",
							operationId: failedTurn.operationId
						}, t, t("toast.retrySent"));
					},
					children: [t("stream.retry"), failedTurns.length > 1 ? ` · ${props.nameOf(failedTurn.botId)}` : ""]
				}, failedTurn.operationId)),
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)(QuoteRow, {
					target: quoteTargetOf(post, props.store.getSnapshot().turns, props.store.getSnapshot().bots),
					roomId: post.roomId,
					store: props.store,
					t
				})
			] });
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
				className: bot === void 0 ? "br-msg br-msg--human" : "br-msg br-msg--bot",
				"data-bot-rooms-post": post.id,
				children: [bot !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.HoverCard, {
					anchor: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "br-ava",
						style: { background: botInfo?.avatarColor },
						children: (bot.name || props.nameOf(bot.botId)).slice(0, 1)
					}),
					content: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-botcard",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: bot.name || props.nameOf(bot.botId) }),
							botInfo !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-botcard__kind",
								children: agentNameOf(botInfo.agent, t)
							}) : null,
							botInfo !== void 0 && botInfo.workingDirs.length > 0 ? botInfo.workingDirs.map((dir) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-botcard__dir",
								children: dir
							}, dir)) : botInfo !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-botcard__kind",
								children: t("shell.noWorkingDir")
							}) : null,
							botInfo?.paused === true ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-botcard__kind",
								children: t("members.paused")
							}) : null
						]
					}),
					openDelayMs: 400
				}) : null, bot === void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.UserMessageBubble, {
					className: "br-msg__human",
					children: body
				}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "br-msg__body",
					children: body
				})]
			});
		});
		/**
		* The 「引用」 button of a post, when there is something to quote; under a message or a card (a row of
		* its own, right-aligned, shown on hover), inline on a system line. Nothing renders without a target.
		*/
		function QuoteRow(props) {
			const target = props.target;
			if (target === void 0) return null;
			const quote = () => {
				props.store.setQuote(props.roomId, {
					postId: target.postId,
					botId: target.botId,
					name: target.name,
					excerpt: target.excerpt
				});
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: props.inline === true ? "br-msg__foot br-msg__foot--inline" : "br-msg__foot",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Tooltip, {
					label: target.name === "" ? props.t("stream.quoteOwn") : props.t("stream.quoteOf", { name: target.name }),
					side: "bottom",
					portal: true,
					children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "br-btn br-btn--ghost br-btn--sm br-msg__quote",
						"data-bot-rooms-quote-button": target.postId,
						onClick: quote,
						children: props.t("stream.quote")
					})
				})
			});
		}
		/**
		* 「引用」 block on a post that quotes a bot reply: who, and a one-line excerpt (a snapshot on the
		* post, so it renders without the quoted one). A click scrolls back to the quoted message and
		* flashes it — the same `scrollToPost` the items tab uses. A quoted message in the fold is unfolded
		* first (design 004 §4.5 「跳转配合」): the lookup's 50 × 20 ms rounds wait for that re-render.
		*/
		function QuoteBlock(props) {
			const jump = async () => {
				props.store.expandClearPost(props.roomId, props.replyTo.postId);
				if (!await scrollToPost(props.replyTo.postId)) props.notify(props.t("stream.quoteMissing"), "info");
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
				type: "button",
				className: "br-quote",
				"data-bot-rooms-quote": props.replyTo.postId,
				title: props.t("stream.quoteJump"),
				onClick: () => {
					jump();
				},
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						"aria-hidden": "true",
						children: "❝"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: props.replyTo.botId === void 0 ? props.t("stream.you") : props.replyTo.name }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "br-quote__excerpt",
						children: props.replyTo.excerpt
					})
				]
			});
		}
		/**
		* #1 「查看发送内容」: the full body the bot's turn was actually sent — room rules, the catch-up and the
		* instruction exactly as `buildTurnBody` produced them at delivery (kept on the turn record, user's choice A).
		* Read on first click through the same `readTurn` the catch-up chip uses; a turn from before the field has none.
		*/
		function SentBodyChip(props) {
			const [open, setOpen] = (0, react.useState)(false);
			const [text, setText] = (0, react.useState)(void 0);
			const toggle = () => {
				setOpen((was) => !was);
				if (text === void 0) props.store.readTurn(props.operationId).then((turn) => {
					setText(turn?.body ?? "");
				}).catch(() => {
					setText("");
				});
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "br-catchup",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: "br-badge br-badge--catchup",
					"data-bot-rooms-sent-body": props.operationId,
					title: props.t("stream.sentBodyNote"),
					onClick: toggle,
					children: props.t("stream.sentBody")
				}), open ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("pre", {
					className: "br-catchup__text",
					"data-bot-rooms-sent-body-text": props.operationId,
					children: text === void 0 ? "…" : text === "" ? props.t("stream.sentBodyNone") : text
				}) : null]
			});
		}
		/**
		* 「补课」 chip under a bot reply (prototype S-CATCHUP-01): the frozen room history the turn read,
		* as quoted data. The size comes from the turn board; the text is read on first click.
		*/
		function CatchUpChip(props) {
			const [open, setOpen] = (0, react.useState)(false);
			const [text, setText] = (0, react.useState)(void 0);
			const bytes = useClientState((state) => state.turns.get(props.operationId)?.catchUpBytes);
			const toggle = () => {
				setOpen((was) => !was);
				if (text === void 0) props.store.readTurn(props.operationId).then((turn) => {
					setText(turn?.catchUp ?? "");
				}).catch(() => {
					setText("");
				});
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "br-catchup",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
					type: "button",
					className: "br-badge br-badge--catchup",
					"data-bot-rooms-catchup": props.operationId,
					title: props.t("stream.catchUpNote", { name: props.botName }),
					onClick: toggle,
					children: [props.t("stream.catchUp"), bytes === void 0 ? "" : ` · ${String(bytes)}`]
				}), open ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("pre", {
					className: "br-catchup__text",
					children: text === void 0 ? "…" : text === "" ? props.t("stream.catchUpNone") : text
				}) : null]
			});
		}
		/**
		* A system notice is plain text, except that its `notice` may name the command a person can click and the
		* result line under it: 「重试交接」 (`handoff.retry`, F31), 「重发」 (`item.resend`, F26 / F32) and — design 009 —
		* 「重试」 (`turn.retry`) on a failed turn's notice plus 「已通知 …」, what became of telling the dispatcher.
		* Both come from the notice (`./noticeAction.ts`, `./receiptLine.ts`), never from the prose. The host
		* answers an accepted click with a new post (「已交接给 …」 or the next notice), so the button
		* rests after one acceptance; a refusal leaves it clickable and is toasted. A notice whose turn was triggered at
		* or below the room's clear point offers no 「重试交接」 / 「重试」 (design 004 F13: the host refuses them; #2: the
		* gate is the notice's `triggerSeq`, the trigger post's seq, not the notice post's own seq); 「重发」 is not a
		* turn retry and stays.
		*/
		function SystemPost(props) {
			const { post } = props;
			const notice = post.notice;
			const [sent, setSent] = (0, react.useState)(false);
			const action = noticeActionOf(notice, props.retryable);
			const act = async () => {
				if (action === void 0) return;
				if (await runCommand(props.store, props.notify, action.command, props.t, props.t(action.doneKey))) setSent(true);
			};
			const target = quoteTargetOf(post, props.store.getSnapshot().turns, props.store.getSnapshot().bots);
			const receipt = noticeReceiptOf(notice);
			const line = receipt === void 0 ? void 0 : receiptLineOf(receipt);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
				className: "br-sys",
				"data-bot-rooms-post": post.id,
				"data-bot-rooms-notice": notice?.kind,
				children: [
					post.turnOpId === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(TurnActivitySummary, {
						operationId: post.turnOpId,
						t: props.t
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: post.text }),
					line === void 0 || receipt === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
						className: "br-sys__receipt",
						"data-state": receipt.state,
						"data-bot-rooms-receipt": receipt.state,
						children: [" · ", props.t(line.key, line.params)]
					}),
					action === void 0 || notice === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "br-btn br-btn--ghost br-btn--sm",
						"data-bot-rooms-notice-action": notice.kind,
						disabled: sent,
						onClick: () => {
							act();
						},
						children: props.t(action.labelKey)
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(QuoteRow, {
						target,
						roomId: post.roomId,
						store: props.store,
						t: props.t,
						inline: true
					})
				]
			});
		}
		// client/tabs/ItemsTab.tsx
		/** Design 017 D12 & AM-18. Overview shows source groups as hand-off trees with stream jumps; only open automatic items can cancel. */
		const ITEMS_TAB_CLASS = "br-tab br-tab--items";
		const STATUS_LABEL = {
			planned: "items.status.planned",
			working: "items.status.working",
			waiting: "items.status.waiting",
			needs_you: "items.status.needs_you",
			done: "items.status.done",
			canceled: "items.status.canceled"
		};
		/** A link chip of the prototype's `.links` row: `派工 <title|id> · <state>`, `PR <ref>`, a path or a URL. */
		function linkLabel(link, t, nameOf = (id) => id) {
			switch (link.type) {
				case "dispatch": return `${t("items.link.dispatch")} ${link.title ?? link.ref} · ${link.state}`;
				case "pr": return `${t("items.link.pr")} ${link.ref}`;
				case "url": return `${t("items.link.url")} ${link.ref}`;
				case "handoff": return `${t("items.link.handoff")} → ${nameOf(link.toBotId)}`;
				case "file": return `${t("items.link.file")} ${link.ref}`;
			}
		}
		function flashItemCard(itemId) {
			const el = document.querySelector(`[data-bot-rooms-item="${itemId}"]`);
			if (!el) return;
			el.scrollIntoView({
				behavior: "smooth",
				block: "nearest"
			});
			el.classList.add("br-flash");
			setTimeout(() => {
				el.classList.remove("br-flash");
			}, 1200);
		}
		function ItemsTab(props) {
			const roomId = useClientState((state) => state.currentRoomId);
			const items = useClientState((state) => state.items);
			const room = useClientState((state) => state.room);
			const store = useClientStore();
			const { notify } = useToast();
			const posts = useClientState((state) => roomId === void 0 ? NO_POSTS : state.posts.get(roomId) ?? NO_POSTS);
			const bots = useClientState((state) => state.bots);
			const names = (0, react.useMemo)(() => new Map(bots.map((bot) => [bot.id, bot.name])), [bots]);
			const nameOf = (id) => names.get(id) ?? id;
			const roomItems = roomId === void 0 ? NO_ITEMS : items.get(roomId) ?? NO_ITEMS;
			const groups = (0, react.useMemo)(() => groupItemsBySource(roomItems, posts), [roomItems, posts]);
			const open = roomItems.filter((item) => ITEM_OPEN_STATUSES.includes(item.status)).length;
			const answerInStream = async (postId) => {
				if (roomId !== void 0) store.expandClearPost(roomId, postId);
				if (!await scrollToPost(postId)) notify(props.t("items.postNotLoaded"), "info");
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: ITEMS_TAB_CLASS,
				"data-bot-rooms-tab": "items",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
					className: "br-tab__head",
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "br-tab__title",
						children: props.t("tab.items")
					}), open > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "br-tab__badge",
						title: props.t("shell.openItems", { count: open }),
						children: open
					}) : null]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "br-tab__body",
					children: room === void 0 || roomId === void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "br-empty",
						children: props.t("shell.pickRoom")
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "br-dim br-items__hint",
						children: props.t("items.overviewHint")
					}), roomItems.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "br-empty",
						children: props.t("shell.noItems")
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
						className: "br-items",
						children: groups.map((group) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Group, {
							group,
							posts,
							t: props.t,
							nameOf,
							onAnswer: answerInStream
						}, group.sourcePostId ?? group.items[0].id))
					})] })
				})]
			});
		}
		function Group({ group, ...actions }) {
			const [collapsed, setCollapsed] = (0, react.useState)(false);
			const { sourcePostId, seq, items } = group;
			const tree = (0, react.useMemo)(() => buildGroupTree(items), [items]);
			const siblingByOwner = (0, react.useMemo)(() => new Map(items.map((i) => [i.ownerId, i.id])), [items]);
			const rows = tree.map((node) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ItemRow, {
				node,
				seq,
				grouped: sourcePostId !== void 0,
				siblingByOwner,
				...actions
			}, node.item.id));
			if (sourcePostId === void 0) return rows;
			const { t } = actions;
			const summary = groupSummaryOf(group);
			const progressText = summary.allClosed && summary.done > 0 ? t("items.groupDone") : t("items.groupProgress", {
				done: summary.done,
				total: summary.total
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
				className: "br-item-group",
				"data-bot-rooms-item-source": sourcePostId,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-item-group__head",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-link",
								"aria-expanded": !collapsed,
								"aria-label": t(collapsed ? "items.expand" : "items.collapse"),
								onClick: () => setCollapsed(!collapsed),
								children: collapsed ? "▸" : "▾"
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-link br-item-group__count",
								"data-bot-rooms-item-source": sourcePostId,
								onClick: () => actions.onAnswer(sourcePostId),
								children: seq === void 0 ? t("items.fromPostUnloaded") : t("items.fromPostGroup", {
									n: seq,
									count: items.length
								})
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: `br-badge br-item-group__progress ${summary.allClosed && summary.done > 0 ? "br-badge--done" : ""}`,
								children: progressText
							})
						]
					}),
					summary.title ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-item-group__title",
						title: summary.title,
						children: summary.title
					}) : null,
					!collapsed && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
						className: "br-items br-items--tree",
						children: rows
					})
				]
			});
		}
		function Cancel({ item, t }) {
			const store = useClientStore();
			const { notify } = useToast();
			const [pending, setPending] = (0, react.useState)(false);
			const action = cancelActionOf(item);
			if (!action) return null;
			const cancel = async () => {
				setPending(true);
				if (!await runCommand(store, notify, action, t, t("toast.itemCanceled"))) setPending(false);
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "br-item__actions",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					"data-bot-rooms-item-cancel": item.id,
					className: "br-link",
					title: t("items.cancelNote"),
					disabled: pending,
					onClick: () => void cancel(),
					children: t("items.cancel")
				})
			});
		}
		function LinkChip(props) {
			const { link, posts, t, nameOf, siblingByOwner, onAnswer } = props;
			const label = linkLabel(link, t, nameOf);
			if (link.type === "handoff") {
				const jump = resolveHandoffJump(link, posts);
				const siblingItemId = siblingByOwner.get(link.toBotId);
				const title = t("items.jumpHandoff", { name: nameOf(link.toBotId) });
				if (jump || siblingItemId) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: "br-lk br-lk--handoff br-lk--clickable",
					"data-bot-rooms-link-jump": jump?.postId ?? siblingItemId,
					title,
					onClick: () => {
						if (siblingItemId) flashItemCard(siblingItemId);
						if (jump) onAnswer(jump.postId);
					},
					children: label
				});
				return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: "br-lk br-lk--handoff",
					title,
					children: label
				});
			}
			if (link.type === "dispatch") {
				const jump = resolveDispatchJump(link.ref, posts);
				if (jump) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: "br-lk br-lk--dispatch br-lk--clickable",
					"data-bot-rooms-link-jump": jump.postId,
					title: t("items.jumpDispatch"),
					onClick: () => onAnswer(jump.postId),
					children: label
				});
			}
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: `br-lk br-lk--${link.type}`,
				title: link.ref,
				children: label
			});
		}
		function ItemRow(props) {
			const { node, seq, grouped, siblingByOwner, posts, t, nameOf, onAnswer } = props;
			const { item, depth, fromBotId, sameTitleAsParent } = node;
			const questionPost = item.questionPostId === void 0 ? void 0 : posts.find((post) => post.id === item.questionPostId);
			const card = questionPost?.card?.type === "question" ? questionPost.card : void 0;
			const jump = resolveItemJump(item, posts);
			const compactChild = depth > 0 && sameTitleAsParent;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
				className: depth > 0 ? "br-item br-item--nested" : "br-item",
				style: depth > 0 ? { "--br-depth": String(Math.min(depth, 3)) } : void 0,
				"data-bot-rooms-item": item.id,
				"data-bot-rooms-item-status": item.status,
				"data-bot-rooms-item-depth": depth,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-item__line",
						children: [
							depth > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-item__branch",
								"aria-hidden": "true",
								children: "↳"
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "br-item__num",
								children: ["#", String(item.number)]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-item__title",
								title: compactChild ? item.ownerName : item.title,
								children: compactChild ? item.ownerName : item.title
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: `br-badge br-badge--${item.status}`,
								children: t(STATUS_LABEL[item.status])
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-item__meta",
						children: [
							!compactChild ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-dim",
								children: item.ownerName
							}) : null,
							fromBotId !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-dim br-item__from",
								children: t("items.handedFrom", { name: nameOf(fromBotId) })
							}) : null,
							jump !== void 0 && (jump.kind === "reply" || !grouped) ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-link",
								"data-bot-rooms-item-jump": jump.postId,
								onClick: () => onAnswer(jump.postId),
								children: jump.kind === "reply" && jump.seq !== void 0 ? t("items.viewReply", { n: jump.seq }) : seq === void 0 ? t("items.fromPostUnloaded") : t("items.fromPost", { n: seq })
							}) : null,
							item.doneMeans === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-dim",
								children: t("items.doneMeans", { text: item.doneMeans })
							})
						]
					}),
					item.links.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-item__links",
						children: item.links.map((link, at) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(LinkChip, {
							link,
							posts,
							t,
							nameOf,
							siblingByOwner,
							onAnswer
						}, `${link.type}-${String(at)}`))
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(AskLine, {
						item,
						card,
						t,
						onAnswer
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Cancel, {
						item,
						t
					}, item.status)
				]
			});
		}
		/** Prototype ask row: 「🙋 在消息流作答」 while the question is open, 「✓ 已答：…」 once the card is answered. */
		function AskLine(props) {
			const { item, card } = props;
			if (card !== void 0 && card.state === "answered") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "br-item__ask",
				"data-bot-rooms-item-ask": "answered",
				children: props.t("items.answered", { text: (card.answer ?? []).join("；") })
			});
			if (card !== void 0 && (card.state === "expired" || card.state === "cancelled") || item.ask?.state !== "open" || item.questionPostId === void 0) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "br-item__ask br-item__ask--open",
				"data-bot-rooms-item-ask": "open",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: "br-link",
					"data-bot-rooms-item-goto": item.questionPostId,
					onClick: () => {
						props.onAnswer(item.questionPostId);
					},
					children: props.t("items.answerInStream")
				})
			});
		}
		// client/tabs/MemberPermissionControl.tsx
		/**
		* 「房间权限」 of one member row (product rule: room level → bot level → nothing sent; the user's reading of the
		* control, 2026-12-14: 「这个房间里 bot 的权限」). The select lists, in order: inherit the bot's setting / send
		* nothing / each permission mode / allow rules only. A pick is one command: a mode is saved at once as this
		* member's room setting (the rules the room already stores for it are kept); 「允许规则」 opens the mode + allow
		* editor inline with its own save. One line under the control says where the effective value comes from.
		* The row is narrow (the right column of the main panel) and wide in the better-sidebar tab (≈ 680 px): nothing
		* here sets a fixed width, rows wrap, so neither column can overflow.
		*/
		const storedSettingsOf = (stored) => stored !== void 0 && !stored.inherit && "settings" in stored ? stored.settings : void 0;
		const TOAST_OF = (choice) => choice === "inherit" ? "toast.memberPermissionInherited" : choice === "none" ? "toast.memberPermissionNone" : "toast.memberPermissionSaved";
		function MemberPermissionControl(props) {
			const { roomId, bot, stored, t } = props;
			const store = useClientStore();
			const { notify } = useToast();
			const storedSettings = storedSettingsOf(stored);
			const storedChoice = memberChoiceOf(stored);
			const [editing, setEditing] = (0, react.useState)(false);
			const [draft, setDraft] = (0, react.useState)(permissionDraftOf(storedSettings));
			const choice = editing ? "rules" : storedChoice;
			const problem = permissionDraftProblem(draft, t);
			const applies = permissionAppliesTo(bot.agent.kind);
			const set = async (permission, done) => runCommand(store, notify, {
				type: "room.setMemberPermission",
				roomId,
				botId: bot.id,
				permission
			}, t, done);
			const open = () => {
				setDraft(permissionDraftOf(storedSettings));
				setEditing(true);
			};
			const close = () => {
				setEditing(false);
				setDraft(permissionDraftOf(storedSettings));
			};
			const pick = (next) => {
				if (next === choice) return;
				if (next === "rules") {
					open();
					return;
				}
				const permission = memberPermissionOf(next, storedSettings);
				if (permission === void 0) return;
				close();
				set(permission, t(TOAST_OF(next)));
			};
			const save = async () => {
				const result = permissionSettingsOf(draft);
				if (!result.ok) return;
				const wire = result.settings === void 0 ? { inherit: true } : {
					inherit: false,
					settings: result.settings
				};
				if (await set(wire, t(result.settings === void 0 ? "toast.memberPermissionInherited" : "toast.memberPermissionSaved"))) close();
			};
			const source = permissionSource(bot, stored);
			const nothingStored = storedChoice === "inherit" || storedChoice === "none";
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "br-member__perm br-perm",
				"data-bot-rooms-member-permission": bot.id,
				"data-bot-rooms-member-permission-choice": storedChoice,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-perm__row",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-perm__label",
								children: t("members.roomPermission")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
								className: "br-input br-input--sm br-perm__select",
								value: choice,
								"data-bot-rooms-member-permission-select": "",
								onChange: (event) => {
									const picked = event.target.value;
									if (MEMBER_PERMISSION_CHOICES.includes(picked)) pick(picked);
								},
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("optgroup", {
										label: t("members.permGroup.source"),
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "inherit",
											"data-bot-rooms-member-permission-option": "inherit",
											children: t("members.perm.inherit")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "none",
											"data-bot-rooms-member-permission-option": "none",
											children: t("members.perm.none")
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("optgroup", {
										label: t("members.permGroup.mode"),
										children: AGENT_PERMISSION_MODES.map((mode) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: mode,
											"data-bot-rooms-member-permission-option": mode,
											children: t(`editor.permissionMode.${mode}`)
										}, mode))
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("optgroup", {
										label: t("members.permGroup.rules"),
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "rules",
											"data-bot-rooms-member-permission-option": "rules",
											children: t("members.perm.rules")
										})
									})
								]
							}),
							editing && nothingStored ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "br-dim br-perm__unsaved",
								"data-bot-rooms-member-permission-unsaved": "",
								children: t("members.permUnsaved")
							}) : null,
							!editing && !nothingStored ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-btn br-btn--ghost br-btn--sm",
								"data-bot-rooms-member-permission-edit": "",
								onClick: open,
								children: t("members.permRules")
							}) : null
						]
					}),
					!editing && storedSettings?.mode === "bypassPermissions" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-hint br-hint--danger br-perm__problem",
						children: t("editor.permissionBypassWarn")
					}) : null,
					editing ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(PermissionSettingFields, {
							draft,
							onChange: setDraft,
							t,
							compact: true
						}),
						problem !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "br-hint br-hint--warn br-perm__problem",
							"data-bot-rooms-permission-problem": problem,
							children: problem
						}) : null,
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "br-perm__row",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-btn br-btn--primary br-btn--sm",
								disabled: problem !== void 0 || samePermissionDraft(draft, storedSettings),
								"data-bot-rooms-member-permission-save": "",
								onClick: () => {
									save();
								},
								children: t("editor.permissionSave")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-btn br-btn--sm",
								"data-bot-rooms-member-permission-cancel": "",
								onClick: close,
								children: t("form.cancel")
							})]
						})
					] }) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-perm__effective",
						"data-bot-rooms-member-permission-effective": source.kind === "settings" ? source.from : "none",
						children: [permissionSourceLine(source, t), applies ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "br-dim",
							children: [" · ", t("editor.permissionKindOnly")]
						})]
					})
				]
			});
		}
		// client/tabs/MembersTab.tsx
		/**
		* 「设置」 tab (decision 9, 12, 14; design 003): the room's working directory on top — set / change / clear,
		* chosen with dsh's own directory picker where the client has one (writes the `rooms` table only, I21) —
		* then the members, one row each with the directory it works in: the room's when the room has one
		* (「跟随房间目录」, display-only, never written into the bot), else the member's own `workingDirs`.
		* Clicking a path reveals it in the system file manager through `revealPath` (F25). Members are added /
		* removed here; removing the designated member degrades the room's reply mode on the host (decision 11).
		* Design 004: the last section clears the room's chat history (a clear point, nothing deleted) behind the
		* confirm layer the Shell owns; the body only asks for it.
		*/
		const MEMBERS_TAB_CLASS = "br-tab br-tab--members";
		function MembersTab(props) {
			const roomId = useClientState((state) => state.currentRoomId);
			const room = useClientState((state) => state.room);
			const bots = useClientState((state) => state.bots);
			const rooms = useClientState((state) => state.rooms);
			const store = useClientStore();
			const { notify } = useToast();
			const [defaultPath, setDefaultPath] = (0, react.useState)("");
			const [ownClear, setOwnClear] = (0, react.useState)(void 0);
			const [clearBusy, setClearBusy] = (0, react.useState)(false);
			const ownClearGone = ownClear !== void 0 && !rooms.some((entry) => entry.id === ownClear.id);
			(0, react.useEffect)(() => {
				if (ownClearGone) {
					setOwnClear(void 0);
					setClearBusy(false);
				}
			}, [ownClearGone]);
			const askClear = (id, name) => {
				if (props.onClearHistory !== void 0) props.onClearHistory(id, name);
				else setOwnClear({
					id,
					name
				});
			};
			const confirmOwnClear = () => {
				if (ownClear === void 0) return;
				const current = ownClear;
				setClearBusy(true);
				runClearHistory(store, notify, current, props.t).finally(() => {
					setOwnClear(void 0);
					setClearBusy(false);
				});
			};
			const roomDefault = room?.defaultWorkingDir;
			const memberIds = room !== void 0 && room.id === roomId ? room.memberIds : [];
			const canPick = hasDirectoryPicker(props.ctx);
			const reveal = (path) => {
				revealPath(props.ctx, path).then((ok) => {
					if (!ok) notify(props.t("toast.revealFailed"), "error");
				});
			};
			const chooseDirectory = async () => {
				const picked = await pickDirectory(props.ctx);
				if (picked === void 0) {
					notify(props.t("toast.pickDirectoryFailed"), "error");
					return;
				}
				if (picked !== null) setDefaultPath(picked);
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: MEMBERS_TAB_CLASS,
				"data-bot-rooms-tab": "members",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("header", {
						className: "br-tab__head",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "br-tab__title",
							children: props.t("tab.members")
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-tab__body",
						children: room === void 0 || roomId === void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "br-empty",
							children: props.t("shell.pickRoom")
						}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "br-set",
								"data-bot-rooms-setting": "workingDir",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "br-set__title",
										children: props.t("settings.workingDir")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "br-roomdefault",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "br-roomdefault__label",
											children: props.t("shell.roomDefault")
										}), roomDefault === void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "br-dim",
											children: props.t("shell.noRoomDefault")
										}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "br-path",
											onClick: () => {
												reveal(roomDefault);
											},
											title: roomDefault,
											children: roomDefault
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("form", {
										className: "br-form",
										onSubmit: (event) => {
											event.preventDefault();
										},
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
												className: "br-input br-input--sm",
												value: defaultPath,
												placeholder: "/absolute/path",
												onChange: (event) => {
													setDefaultPath(event.target.value);
												}
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "br-form__row",
												children: [
													canPick ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "br-btn br-btn--sm",
														"data-bot-rooms-pick-directory": "",
														onClick: () => {
															chooseDirectory();
														},
														children: props.t("settings.pickDirectory")
													}) : null,
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "br-btn br-btn--sm",
														disabled: !defaultPath.startsWith("/"),
														onClick: () => {
															runCommand(store, notify, {
																type: "room.setDefaultWorkingDir",
																roomId,
																path: defaultPath.trim()
															}, props.t, props.t("toast.roomDefaultSaved")).then((accepted) => {
																if (accepted) setDefaultPath("");
															});
														},
														children: props.t("members.setDefault")
													}),
													roomDefault !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "br-btn br-btn--sm",
														onClick: () => {
															runCommand(store, notify, {
																type: "room.setDefaultWorkingDir",
																roomId
															}, props.t, props.t("toast.roomDefaultCleared"));
														},
														children: props.t("members.clearDefault")
													}) : null
												]
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: "br-dim",
												children: props.t("members.defaultHint")
											})
										]
									})
								]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "br-set",
								"data-bot-rooms-setting": "members",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "br-set__title",
										children: [props.t("settings.members"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "br-tab__count",
											children: String(memberIds.length)
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
										className: "br-members",
										children: memberIds.map((botId) => {
											const bot = bots.find((entry) => entry.id === botId);
											const dirs = bot?.workingDirs ?? [];
											return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
												className: "br-member",
												"data-bot-rooms-member": botId,
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
													className: "br-member__head",
													children: [
														/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
															className: "br-ava",
															style: { background: bot?.avatarColor },
															children: (bot?.name ?? botId).slice(0, 1)
														}),
														/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
															className: "br-member__name",
															children: [
																bot?.name ?? botId,
																bot?.paused === true ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("i", {
																	className: "br-dim",
																	children: [
																		" (",
																		props.t("members.paused"),
																		")"
																	]
																}) : null,
																bot !== void 0 && isExternalAgentKind(bot.agent.kind) ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("i", {
																	className: "br-dim",
																	"data-bot-rooms-member-agent": bot.agent.kind,
																	children: [" · ", agentNameOf(bot.agent, props.t)]
																}) : null
															]
														}),
														/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
															className: "br-member__dirs",
															children: roomDefault !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																type: "button",
																className: "br-path br-dim",
																onClick: () => {
																	reveal(roomDefault);
																},
																title: roomDefault,
																"data-bot-rooms-member-dir": "room",
																children: props.t("members.followRoom")
															}) : dirs.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																className: "br-dim",
																children: props.t("shell.noWorkingDir")
															}) : dirs.map((dir) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																type: "button",
																className: "br-path",
																title: dir,
																onClick: () => {
																	reveal(dir);
																},
																children: dir
															}, dir))
														}),
														/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
															type: "button",
															className: "br-btn br-btn--sm br-member__remove",
															title: props.t("members.removeHint"),
															onClick: () => {
																runCommand(store, notify, {
																	type: "room.removeMember",
																	roomId,
																	botId
																}, props.t, props.t("toast.memberRemoved"));
															},
															children: props.t("members.remove")
														})
													]
												}), bot !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberPermissionControl, {
													roomId,
													bot,
													stored: room.memberPermissions?.[botId],
													t: props.t
												}, botId) : null]
											}, botId);
										})
									}),
									memberIds.length < LIMITS.membersPerRoomMax ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "br-form__row",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
											className: "br-input br-input--sm",
											value: "",
											onChange: (event) => {
												if (event.target.value !== "") runCommand(store, notify, {
													type: "room.addMember",
													roomId,
													botId: event.target.value
												}, props.t, props.t("toast.memberAdded"));
											},
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
												value: "",
												children: props.t("members.add")
											}), bots.filter((bot) => !memberIds.includes(bot.id)).map((bot) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
												value: bot.id,
												children: bot.name
											}, bot.id))]
										})
									}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "br-dim",
										children: props.t("members.full")
									})
								]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "br-set",
								"data-bot-rooms-setting": "history",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "br-set__title",
										children: props.t("settings.history")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "br-form__row",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "br-btn br-btn--sm br-btn--danger",
											"data-bot-rooms-clear-history": roomId,
											onClick: () => {
												askClear(roomId, room.name);
											},
											children: props.t("settings.clearHistory")
										})
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "br-dim",
										children: props.t("members.clearHistoryHint")
									})
								]
							})
						] })
					}),
					ownClear !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ConfirmDialog, {
						title: props.t("confirm.clearHistoryTitle", { name: ownClear.name }),
						body: props.t("confirm.clearHistoryBody"),
						confirmLabel: props.t("confirm.clear"),
						cancelLabel: props.t("form.cancel"),
						busy: clearBusy,
						onConfirm: confirmOwnClear,
						onCancel: () => {
							setOwnClear(void 0);
						}
					}) : null
				]
			});
		}
		// client/shell/botLight.ts
		const LIGHT_STATE = {
			waiting: "warning",
			workerRunning: "done",
			thinking: "ongoing",
			error: "error",
			idle: "idle"
		};
		const RANK = {
			waiting: 0,
			workerRunning: 1,
			thinking: 2,
			error: 3,
			idle: 4
		};
		function botWaits(state, botId) {
			for (const posts of state.posts.values()) for (const post of posts) {
				if (post.author.kind !== "bot" || post.author.botId !== botId || post.card === void 0) continue;
				if (post.card.type === "approval" && post.card.state === "pending" || post.card.type === "question" && post.card.state === "open") return true;
			}
			return false;
		}
		function botLight(state, botId) {
			if (botWaits(state, botId)) return "waiting";
			if (selectWorkerRunning(state, botId)) return "workerRunning";
			let thinking = false;
			let latest;
			for (const entry of state.turns.values()) {
				if (entry.botId !== botId) continue;
				if (entry.state === "reserved" || entry.state === "delivered") thinking = true;
				if (latest === void 0 || entry.updatedAt > latest.updatedAt) latest = entry;
			}
			if (thinking) return "thinking";
			return latest !== void 0 && (latest.state === "failed" || latest.state === "unknown") ? "error" : "idle";
		}
		/** The most urgent light over every bot: what the Bots tab shows while the list is hidden. */
		function botsLight(state) {
			let best = "idle";
			for (const bot of state.bots) {
				const light = botLight(state, bot.id);
				if (RANK[light] < RANK[best]) best = light;
			}
			return best;
		}
		// client/shell/widths.ts
		/**
		* Column widths of the main panel: how far the two side panes may be dragged, when a drag collapses
		* one, and what survives a reload. Pure maths (tested without a DOM); `0` is a collapsed pane, for
		* which the shell draws the `EDGE` strip instead of the pane.
		*/
		const WIDTHS_STORAGE_KEY = "dsh-bot-rooms.layout.v1";
		/** Upper bound of a stored or dragged width, whatever the frame. */
		const PANE_MAX = 1600;
		const DEFAULT_WIDTHS = Object.freeze({
			rail: 250,
			right: 300
		});
		const MIN_OF = {
			rail: 180,
			right: 220
		};
		const DEFAULT_OF = {
			rail: 250,
			right: 300
		};
		function clamp(value, min, max) {
			return Math.min(Math.max(value, min), Math.max(min, max));
		}
		/** The grid track a pane takes: a collapsed pane keeps the edge strip. */
		function columnWidth(pane) {
			return pane === 0 ? 24 : pane;
		}
		/** Validates what `loadWidths` read: a non-number falls back to the default, 0 stays collapsed. */
		function clampWidths(saved) {
			if (typeof saved !== "object" || saved === null) return DEFAULT_WIDTHS;
			const record = saved;
			const rail = paneWidth(record.rail, "rail");
			const right = paneWidth(record.right, "right");
			return rail === 250 && right === 300 ? DEFAULT_WIDTHS : {
				rail,
				right
			};
		}
		function paneWidth(value, side) {
			if (value === 0) return 0;
			if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return DEFAULT_OF[side];
			return clamp(Math.round(value), MIN_OF[side], PANE_MAX);
		}
		/**
		* One pane's new width under a drag. `wider` is how many px the pointer moved toward making the pane
		* wider, counted from the drag start (negative = narrower). A collapsed pane ignores the first
		* `EXPAND_PULL` px; an open pane collapses only past `min - COLLAPSE_PULL`, so a drag that merely
		* overshoots the minimum leaves it at the minimum.
		*/
		function dragPane(start, wider, side, max) {
			const min = MIN_OF[side];
			if (start === 0) return wider <= 16 ? 0 : clamp(min + wider - 16, min, max);
			if (wider < 0 && start + wider <= min - 48) return 0;
			return clamp(start + wider, min, max);
		}
		/** The pane's floor: an open pane is never narrower, a collapsed one reopens at it. */
		function minOf(side) {
			return MIN_OF[side];
		}
		/**
		* How wide a pane may be dragged at this frame: the other pane keeps its track and the chat keeps
		* `CENTER_MIN`. On a frame too narrow for that the pane's minimum wins (the chat track shrinks instead).
		*/
		function maxOf(widths, frame, side) {
			return clamp(frame - columnWidth(side === "rail" ? widths.right : widths.rail) - 360, MIN_OF[side], PANE_MAX);
		}
		/**
		* The widths a frame can show: when both panes no longer fit, the right pane gives first, then the
		* rail, each down to its minimum. A narrow frame never collapses a pane (that is the person's act),
		* and the preferred widths are not rewritten, so widening the frame brings them back.
		*/
		function solveWidths(widths, frame) {
			const overflow = () => columnWidth(widths.rail) + columnWidth(widths.right) + 360 - frame;
			let right = widths.right;
			if (right > 0) right = Math.max(220, right - Math.max(0, overflow()));
			let rail = widths.rail;
			if (rail > 0) rail = Math.max(180, rail - Math.max(0, columnWidth(rail) + columnWidth(right) + 360 - frame));
			return rail === widths.rail && right === widths.right ? widths : {
				rail,
				right
			};
		}
		/** `window.localStorage`, or undefined where a sandboxed page has none. */
		function browserStorage() {
			try {
				return typeof localStorage === "undefined" ? void 0 : localStorage;
			} catch {
				return;
			}
		}
		function loadWidths(storage) {
			if (storage === void 0) return DEFAULT_WIDTHS;
			try {
				return clampWidths(JSON.parse(storage.getItem("dsh-bot-rooms.layout.v1") ?? "null"));
			} catch {
				return DEFAULT_WIDTHS;
			}
		}
		function saveWidths(widths, storage) {
			try {
				storage?.setItem(WIDTHS_STORAGE_KEY, JSON.stringify(widths));
			} catch {}
		}
		// client/shell/Shell.tsx
		const TAB_LABEL = {
			items: "tab.items",
			members: "tab.members",
			bot: "tab.bot"
		};
		const LEFT_LABEL = {
			rooms: "shell.rooms",
			bots: "shell.bots"
		};
		function BotRoomsShell(props) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ToastProvider, { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ShellBody, {
				ctx: props.ctx,
				t: props.t
			}) });
		}
		function ShellBody(props) {
			const [leftTab, setLeftTab] = (0, react.useState)("rooms");
			const [rightTab, setRightTab] = (0, react.useState)("items");
			const [editorBotId, setEditorBotId] = (0, react.useState)(void 0);
			const [removeTarget, setRemoveTarget] = (0, react.useState)(void 0);
			const [removeBusy, setRemoveBusy] = (0, react.useState)(false);
			const [clearTarget, setClearTarget] = (0, react.useState)(void 0);
			const [clearBusy, setClearBusy] = (0, react.useState)(false);
			const [widths, setWidths] = (0, react.useState)(() => loadWidths(browserStorage()));
			const [dragging, setDragging] = (0, react.useState)(void 0);
			const [frameRef, frame] = useFrameWidth();
			const connection = useClientState((state) => state.connection);
			const attempt = useClientState((state) => state.reconnectAttempt);
			const error = useClientState((state) => state.error);
			const roomId = useClientState((state) => state.currentRoomId);
			const rooms = useClientState((state) => state.rooms);
			const bots = useClientState((state) => state.bots);
			const store = useClientStore();
			const { notify } = useToast();
			(0, react.useEffect)(() => {
				if (error !== void 0 && error.includes("storageUnavailable")) notify(props.t("shell.storageUnavailable"), "error");
			}, [
				error,
				notify,
				props.t
			]);
			(0, react.useEffect)(() => {
				saveWidths(widths, browserStorage());
			}, [widths]);
			const shown = solveWidths(widths, frame);
			/** What a collapsed pane reopens to: the width it had when it was folded (the defaults before that). */
			const lastOpen = (0, react.useRef)(DEFAULT_WIDTHS);
			/** The pane's width when the current drag began: a drag that ends in a fold reopens at this, not at the minimum it passed through. */
			const dragFrom = (0, react.useRef)(DEFAULT_WIDTHS);
			const setPane = (side, width) => {
				setWidths((current) => current[side] === width ? current : side === "rail" ? {
					rail: width,
					right: current.right
				} : {
					rail: current.rail,
					right: width
				});
			};
			const collapsePane = (side, from) => {
				if (from > 0) lastOpen.current = {
					rail: side === "rail" ? from : lastOpen.current.rail,
					right: side === "right" ? from : lastOpen.current.right
				};
				setPane(side, 0);
			};
			const expandPane = (side) => {
				setPane(side, clamp(lastOpen.current[side], 0, maxOf(shown, frame, side)));
			};
			const dragPaneTo = (side, width) => {
				if (width > 0) setPane(side, width);
				else collapsePane(side, dragFrom.current[side]);
			};
			const togglePane = (side) => {
				if (shown[side] === 0) expandPane(side);
				else collapsePane(side, shown[side]);
			};
			const target = removeTarget;
			const targetGone = target === void 0 ? false : target.kind === "room" ? !rooms.some((room) => room.id === target.id) : !bots.some((bot) => bot.id === target.id);
			const editorBotGone = editorBotId !== void 0 && !bots.some((bot) => bot.id === editorBotId);
			const clearTargetGone = clearTarget !== void 0 && !rooms.some((room) => room.id === clearTarget.id);
			(0, react.useEffect)(() => {
				if (editorBotGone) {
					setEditorBotId(void 0);
					setRightTab("items");
				}
				if (targetGone) {
					setRemoveTarget(void 0);
					setRemoveBusy(false);
				}
				if (clearTargetGone) {
					setClearTarget(void 0);
					setClearBusy(false);
				}
			}, [
				editorBotGone,
				targetGone,
				clearTargetGone
			]);
			const pickTab = (tab) => {
				setRightTab(tab);
				if (shown.right === 0) expandPane("right");
			};
			const confirmRemove = () => {
				if (target === void 0) return;
				const current = target;
				setRemoveBusy(true);
				runRemove(store, notify, current, props.t).finally(() => {
					setRemoveTarget(void 0);
					setRemoveBusy(false);
				});
			};
			const confirmClear = () => {
				if (clearTarget === void 0) return;
				const current = clearTarget;
				setClearBusy(true);
				runClearHistory(store, notify, current, props.t).finally(() => {
					setClearTarget(void 0);
					setClearBusy(false);
				});
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: dragging === void 0 ? "br-root" : "br-root br--dragging",
				"data-bot-rooms-shell": "",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ConnectionBanner, {
						connection,
						attempt,
						error,
						t: props.t,
						onRetry: () => store.retryConnection()
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "br-main",
						ref: frameRef,
						style: { gridTemplateColumns: `${columnWidth(shown.rail)}px minmax(0, 1fr) ${columnWidth(shown.right)}px` },
						children: [
							shown.rail === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Edge, {
								side: "rail",
								label: props.t("shell.openRail"),
								onOpen: () => {
									expandPane("rail");
								}
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(LeftRail, {
								t: props.t,
								ctx: props.ctx,
								tab: leftTab,
								onPickTab: setLeftTab,
								onEditBot: (botId) => {
									setEditorBotId(botId);
									pickTab("bot");
								},
								onRemoveRoom: (room) => {
									setRemoveTarget({
										kind: "room",
										id: room.id,
										name: room.name
									});
								}
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SplitHandle, {
								side: "rail",
								value: shown.rail,
								max: maxOf(shown, frame, "rail"),
								label: props.t("shell.resizeRail"),
								style: { left: columnWidth(shown.rail) },
								onDragStart: () => {
									setDragging("rail");
									dragFrom.current = { ...shown };
								},
								onDrag: (width) => {
									dragPaneTo("rail", width);
								},
								onDragEnd: () => {
									setDragging(void 0);
								},
								onToggle: () => {
									togglePane("rail");
								},
								onReset: () => {
									setPane("rail", DEFAULT_WIDTHS.rail);
								}
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(CenterColumn, {
								t: props.t,
								roomId
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SplitHandle, {
								side: "right",
								value: shown.right,
								max: maxOf(shown, frame, "right"),
								label: props.t("shell.resizeRight"),
								style: { right: columnWidth(shown.right) },
								onDragStart: () => {
									setDragging("right");
									dragFrom.current = { ...shown };
								},
								onDrag: (width) => {
									dragPaneTo("right", width);
								},
								onDragEnd: () => {
									setDragging(void 0);
								},
								onToggle: () => {
									togglePane("right");
								},
								onReset: () => {
									setPane("right", DEFAULT_WIDTHS.right);
								}
							}),
							shown.right === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Edge, {
								side: "right",
								label: props.t("shell.openRight"),
								onOpen: () => {
									expandPane("right");
								}
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("aside", {
								className: "br-right",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "br-tabs",
									role: "tablist",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)(TabButton, {
											on: rightTab === "items",
											onClick: () => pickTab("items"),
											label: props.t(TAB_LABEL.items),
											tabId: "items"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)(TabButton, {
											on: rightTab === "members",
											onClick: () => pickTab("members"),
											label: props.t(TAB_LABEL.members),
											tabId: "members"
										}),
										editorBotId !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(TabButton, {
											on: rightTab === "bot",
											onClick: () => pickTab("bot"),
											label: props.t(TAB_LABEL.bot),
											tabId: "bot"
										}) : null
									]
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "br-pane",
									children: [
										rightTab === "items" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ItemsTab, {
											ctx: props.ctx,
											t: props.t
										}) : null,
										rightTab === "members" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MembersTab, {
											ctx: props.ctx,
											t: props.t,
											onClearHistory: (id, name) => {
												setClearTarget({
													id,
													name
												});
											}
										}) : null,
										rightTab === "bot" && editorBotId !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(BotEditor, {
											ctx: props.ctx,
											botId: editorBotId,
											t: props.t,
											onRemove: (botId, botName) => {
												setRemoveTarget({
													kind: "bot",
													id: botId,
													name: botName
												});
											}
										}) : null
									]
								})]
							})
						]
					}),
					target !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ConfirmDialog, {
						title: target.kind === "room" ? props.t("confirm.deleteRoomTitle", { name: target.name }) : props.t("confirm.deleteBotTitle", { name: target.name }),
						body: target.kind === "room" ? props.t("confirm.deleteRoomBody") : props.t("confirm.deleteBotBody"),
						confirmLabel: props.t("confirm.delete"),
						cancelLabel: props.t("form.cancel"),
						busy: removeBusy,
						onConfirm: confirmRemove,
						onCancel: () => {
							setRemoveTarget(void 0);
						}
					}) : null,
					clearTarget !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ConfirmDialog, {
						title: props.t("confirm.clearHistoryTitle", { name: clearTarget.name }),
						body: props.t("confirm.clearHistoryBody"),
						confirmLabel: props.t("confirm.clear"),
						cancelLabel: props.t("form.cancel"),
						busy: clearBusy,
						onConfirm: confirmClear,
						onCancel: () => {
							setClearTarget(void 0);
						}
					}) : null
				]
			});
		}
		/** F19: 「重连中」 while the loop retries, 「点击重连」 after 50 attempts (connection = failed). */
		function ConnectionBanner(props) {
			const { connection, t } = props;
			if (connection === "open" || connection === "idle") return null;
			const state = connection === "failed" ? "disconnected" : "connecting";
			const connectingLabel = connection === "reconnecting" ? t("shell.reconnecting", {
				attempt: String(props.attempt),
				max: String(LIMITS.sseReconnectMax)
			}) : t("shell.connecting");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "br-conn",
				role: "status",
				"data-bot-rooms-connection": connection,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.ConnectionIndicator, {
					state,
					disconnectedLabel: `${t("shell.failed")} · ${t("shell.reconnect")}`,
					connectingLabel,
					recoveredLabel: t("shell.connected"),
					reconnectActionLabel: t("shell.reconnect"),
					restartActionLabel: t("shell.reconnect"),
					onReconnect: props.onRetry
				}), props.error !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: "br-conn__error",
					children: props.error
				}) : null]
			});
		}
		/**
		* The width of the frame the three columns share. Unbounded until the first measure, so nothing is
		* shrunk on the first render; a `resize` listener stands in where there is no ResizeObserver.
		*/
		function useFrameWidth() {
			const ref = (0, react.useRef)(null);
			const [frame, setFrame] = (0, react.useState)(Number.POSITIVE_INFINITY);
			(0, react.useEffect)(() => {
				const element = ref.current;
				if (element === null) return;
				const measure = () => {
					setFrame(element.clientWidth);
				};
				measure();
				if (typeof ResizeObserver === "undefined") {
					window.addEventListener("resize", measure);
					return () => {
						window.removeEventListener("resize", measure);
					};
				}
				const observer = new ResizeObserver(measure);
				observer.observe(element);
				return () => {
					observer.disconnect();
				};
			}, []);
			return [ref, frame];
		}
		/**
		* The draggable line between the chat and one side pane (pointer capture: the drag continues outside
		* the handle). Keyboard: arrows resize by `KEY_STEP` within the pane's range (an arrow toward the edge stops at the
		* minimum; a folded pane is only opened by an arrow away from the edge, Enter or the edge strip), Enter folds or
		* unfolds, double-click restores the default width.
		*/
		function SplitHandle(props) {
			const drag = (0, react.useRef)(void 0);
			const onPointerDown = (event) => {
				if (event.button !== 0) return;
				drag.current = {
					x: event.clientX,
					width: props.value
				};
				event.currentTarget.setPointerCapture(event.pointerId);
				props.onDragStart();
			};
			const onPointerMove = (event) => {
				const start = drag.current;
				if (start === void 0) return;
				props.onDrag(dragPane(start.width, props.side === "rail" ? event.clientX - start.x : start.x - event.clientX, props.side, props.max));
			};
			const onPointerEnd = (event) => {
				if (drag.current === void 0) return;
				drag.current = void 0;
				if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
				props.onDragEnd();
			};
			const onKeyDown = (event) => {
				if (event.key === "Enter") {
					props.onToggle();
					return;
				}
				if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
				event.preventDefault();
				const toward = (event.key === "ArrowRight" ? 1 : -1) * (props.side === "rail" ? 1 : -1);
				const next = props.value === 0 ? toward > 0 ? minOf(props.side) : 0 : clamp(props.value + toward * 16, minOf(props.side), props.max);
				props.onDrag(next);
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: `br-handle br-handle--${props.side}`,
				style: props.style,
				role: "separator",
				"aria-orientation": "vertical",
				"aria-label": props.label,
				"aria-valuenow": props.value,
				"aria-valuemin": 0,
				"aria-valuemax": props.max,
				tabIndex: 0,
				"data-bot-rooms-handle": props.side,
				onPointerDown,
				onPointerMove,
				onPointerUp: onPointerEnd,
				onPointerCancel: onPointerEnd,
				onLostPointerCapture: onPointerEnd,
				onDoubleClick: props.onReset,
				onKeyDown
			});
		}
		/** What a folded pane leaves: the strip the person clicks to open the pane again. */
		function Edge(props) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: `br-edge br-edge--${props.side}`,
				"aria-label": props.label,
				title: props.label,
				"data-bot-rooms-edge": props.side,
				onClick: props.onOpen,
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
					width: "12",
					height: "12",
					viewBox: "0 0 16 16",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: "1.6",
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
					children: props.side === "rail" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M6 3.5 10.5 8 6 12.5" }) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M10 3.5 5.5 8 10 12.5" })
				})
			});
		}
		function TabButton(props) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
				type: "button",
				role: "tab",
				"aria-selected": props.on,
				className: props.on ? "br-tabs__tab br-tabs__tab--on" : "br-tabs__tab",
				onClick: props.onClick,
				"data-tab": props.tabId,
				children: [
					props.label,
					props.badge !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "br-tabs__badge",
						children: props.badge
					}) : null,
					props.light !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(LightDot, { light: props.light }) : null
				]
			});
		}
		function LightDot({ light }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: "br-state",
				"aria-label": light,
				"data-bot-rooms-light": light,
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.StateDot, { state: LIGHT_STATE[light] })
			});
		}
		/** Trash glyph of the room row's delete button; drawn inline so the rail needs no icon set. */
		function TrashIcon() {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
				width: "12",
				height: "12",
				viewBox: "0 0 16 16",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: "1.4",
				strokeLinecap: "round",
				"aria-hidden": "true",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M2.5 4h11M6.5 4V2.5h3V4M4.2 4l.6 9.5h6.4L11.8 4M6.6 6.8v4.4M9.4 6.8v4.4" })
			});
		}
		function LeftRail(props) {
			const rooms = useClientState((state) => state.rooms);
			const bots = useClientState((state) => state.bots);
			const currentRoomId = useClientState((state) => state.currentRoomId);
			const unread = useClientState((state) => state.rooms.reduce((sum, room) => sum + room.unread, 0));
			const light = useClientState(botsLight);
			const store = useClientStore();
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("aside", {
				className: "br-rail",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "br-tabs br-tabs--rail",
					role: "tablist",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(TabButton, {
							on: props.tab === "rooms",
							onClick: () => {
								props.onPickTab("rooms");
							},
							label: props.t(LEFT_LABEL.rooms),
							tabId: "rooms",
							badge: props.tab === "rooms" || unread === 0 ? void 0 : String(unread)
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(TabButton, {
							on: props.tab === "bots",
							onClick: () => {
								props.onPickTab("bots");
							},
							label: props.t(LEFT_LABEL.bots),
							tabId: "bots",
							light: props.tab === "bots" || light === "idle" ? void 0 : light
						}),
						props.tab === "rooms" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(NewRoomForm, {
							t: props.t,
							ctx: props.ctx
						}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(NewBotForm, { t: props.t })
					]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "br-raillist",
					children: props.tab === "bots" ? bots.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "br-empty",
						children: props.t("shell.noBots")
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-botlist",
						children: bots.map((bot) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
							type: "button",
							className: "br-bot",
							onClick: () => {
								props.onEditBot(bot.id);
							},
							title: props.t("editor.openHint"),
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "br-ava",
									style: { background: bot.avatarColor },
									children: bot.name.slice(0, 1)
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: bot.name }),
								isExternalAgentKind(bot.agent.kind) ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", {
									className: "br-bot__agent br-dim",
									"data-bot-rooms-bot-agent": bot.agent.kind,
									children: agentNameOf(bot.agent, props.t)
								}) : null,
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)(BotLight, { botId: bot.id })
							]
						}, bot.id))
					}) : rooms.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "br-empty",
						children: props.t("shell.noRooms")
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "br-roomlist",
						children: rooms.map((room) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: room.id === currentRoomId ? "br-roomrow br-roomrow--on" : "br-roomrow",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
								type: "button",
								className: "br-room",
								onClick: () => {
									store.selectRoom(room.id).then(() => {
										store.send({
											type: "room.markRead",
											roomId: room.id
										}).catch(() => void 0);
									});
								},
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: room.name }),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: props.t("shell.memberCount", { count: String(room.memberCount) }) }),
									room.unread > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", {
										className: "br-dot",
										"aria-label": String(room.unread)
									}) : null
								]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "br-btn br-btn--ghost br-btn--sm br-room__del",
								"data-bot-rooms-remove-room": room.id,
								title: props.t("shell.deleteRoom"),
								"aria-label": props.t("confirm.deleteRoomTitle", { name: room.name }),
								onClick: () => {
									props.onRemoveRoom(room);
								},
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(TrashIcon, {})
							})]
						}, room.id))
					})
				})]
			});
		}
		/** The dot of one bot row (`./botLight.ts` for the order of the lights). */
		function BotLight(props) {
			const botId = props.botId;
			const light = useClientState((state) => botLight(state, botId));
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(LightDot, { light });
		}
		function CenterColumn(props) {
			const roomId = props.roomId;
			const room = useClientState((state) => state.rooms).find((entry) => entry.id === roomId);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("section", {
				className: "br-center",
				children: room === void 0 || roomId === void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "br-placeholder",
					children: props.t("shell.pickRoom")
				}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(RoomHeader, {
						roomId,
						t: props.t
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Stream, {
						roomId,
						t: props.t
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Composer, {
						roomId,
						t: props.t
					})
				] })
			});
		}
		// client/tabs/tabComponents.tsx
		function wrap(store, t, body) {
			return (props) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ToastProvider, { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(StoreProvider, {
				store,
				children: body({
					...props,
					t
				})
			}) });
		}
		function createTabBodies(store, t) {
			return {
				items: wrap(store, t, (props) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ItemsTab, {
					ctx: props.ctx,
					t
				})),
				members: wrap(store, t, (props) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MembersTab, {
					ctx: props.ctx,
					t
				}))
			};
		}
		function createTabTitles(t) {
			return {
				items: () => t("tab.items"),
				members: () => t("tab.members")
			};
		}
		// client/transport/sse.ts
		/** Incremental text/event-stream parser (WHATWG HTML "Event streams" dispatch steps). */
		var SseParser = class {
			buffer = "";
			data = [];
			eventType;
			lastId;
			/** Feeds decoded text; returns every complete frame in order. */
			push(chunk) {
				this.buffer += chunk;
				const out = [];
				for (;;) {
					const lineEnd = this.nextLineEnd();
					if (lineEnd === void 0) break;
					const line = this.buffer.slice(0, lineEnd.cut);
					this.buffer = this.buffer.slice(lineEnd.next);
					const message = this.line(line);
					if (message !== void 0) out.push(message);
				}
				return out;
			}
			/** Flushes a frame left unterminated by a final blank line (server closed mid-stream). */
			end() {
				const out = [];
				if (this.buffer !== "") {
					const message = this.line(this.buffer);
					this.buffer = "";
					if (message !== void 0) out.push(message);
				}
				const last = this.dispatch();
				if (last !== void 0) out.push(last);
				return out;
			}
			nextLineEnd() {
				const { buffer } = this;
				for (let i = 0; i < buffer.length; i += 1) {
					const c = buffer[i];
					if (c === "\n") return {
						cut: i,
						next: i + 1
					};
					if (c === "\r") {
						if (i + 1 === buffer.length) return void 0;
						return {
							cut: i,
							next: buffer[i + 1] === "\n" ? i + 2 : i + 1
						};
					}
				}
			}
			line(text) {
				if (text === "") return this.dispatch();
				if (text.startsWith(":")) return void 0;
				const colon = text.indexOf(":");
				const field = colon < 0 ? text : text.slice(0, colon);
				let value = colon < 0 ? "" : text.slice(colon + 1);
				if (value.startsWith(" ")) value = value.slice(1);
				if (field === "data") this.data.push(value);
				else if (field === "event") this.eventType = value;
				else if (field === "id" && !value.includes("\0")) this.lastId = value;
			}
			dispatch() {
				if (this.data.length === 0 && this.eventType === void 0) return void 0;
				const message = {
					event: this.eventType ?? "message",
					data: this.data.join("\n"),
					id: this.lastId
				};
				this.data = [];
				this.eventType = void 0;
				return message;
			}
		};
		/**
		* Reads the stream until the server closes it or `signal` aborts (resolves), or the connect /
		* read fails (rejects with `TransportError`). Reconnection is the caller's loop (F19).
		*/
		async function openEventStream(options) {
			const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
			const headers = { Accept: "text/event-stream" };
			if (options.lastEventId !== void 0) headers["Last-Event-ID"] = options.lastEventId;
			let response;
			try {
				response = await fetchImpl(options.url, {
					method: "GET",
					headers,
					credentials: "include",
					signal: options.signal
				});
			} catch (error) {
				if (options.signal.aborted) return;
				throw new TransportError(0, void 0, `event stream connect failed: ${String(error)}`);
			}
			if (!response.ok) {
				let code;
				try {
					const body = await response.json();
					code = typeof body === "object" && body !== null && isErrorCode(body.code) ? body.code : void 0;
				} catch {
					code = void 0;
				}
				throw new TransportError(response.status, code);
			}
			if (response.body === null) throw new TransportError(response.status, void 0, "event stream has no body");
			options.onOpen?.();
			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			const parser = new SseParser();
			try {
				for (;;) {
					const { value, done } = await reader.read();
					if (done) break;
					for (const message of parser.push(decoder.decode(value, { stream: true }))) options.onEvent(message);
				}
				for (const message of parser.end()) options.onEvent(message);
			} catch (error) {
				if (options.signal.aborted) return;
				throw new TransportError(0, void 0, `event stream read failed: ${String(error)}`);
			} finally {
				reader.releaseLock();
			}
		}
		/** Placeholder origin for the non-DOM case: resolution needs an absolute base, nothing is requested. */
		const PLACEHOLDER_ORIGIN = "http://dsh.internal/";
		function directoryBase(baseUrl) {
			const url = new URL(baseUrl === "" ? PLACEHOLDER_ORIGIN : baseUrl, PLACEHOLDER_ORIGIN);
			url.search = "";
			url.hash = "";
			if (!url.pathname.endsWith("/")) url.pathname += "/";
			return url.href;
		}
		/** `path` may carry leading slashes; they are stripped so the page's directory prefix is kept. */
		function resolveRouteUrl(path, source, baseUri) {
			if (source !== void 0 && source.features.includes("hostRouteUrl")) return source.hostRouteUrl(path);
			return new URL(path.replace(/^\/+/, ""), directoryBase(baseUri ?? "")).href;
		}
		// client/transport/index.ts
		/**
		* Transport facade for the client store: URL resolution + JSON + the event stream (design 3.3).
		*/
		function createTransport(options) {
			const resolve = (path) => resolveRouteUrl(path, options.routeSource, options.baseUri);
			return {
				http: createHttp({
					resolve,
					fetchImpl: options.fetchImpl
				}),
				events: (request) => openEventStream({
					url: resolve(ROUTES.events),
					lastEventId: request.cursor === void 0 ? void 0 : eventId(request.cursor.epoch, request.cursor.seq),
					signal: request.signal,
					onOpen: request.onOpen,
					onEvent: request.onEvent,
					fetchImpl: options.fetchImpl
				})
			};
		}
		// client/index.tsx
		/** The id shared by the sidebar entry and the main panel it opens. */
		const PANEL_ID = MAIN_PANEL_ID;
		/** Cordis services the registrations read; activation waits for them (F23 applies to betterSidebar). */
		const inject = [
			"slots",
			"layout",
			"locale",
			"betterSidebar"
		];
		/** Sidebar glyph drawn without ui-primitives. */
		function PanelIcon({ size }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				"aria-hidden": "true",
				style: {
					display: "inline-block",
					width: size,
					height: size,
					borderRadius: "50%",
					background: "currentColor",
					opacity: .6
				}
			});
		}
		/** The shared store: commands and `/events` resolve through `ctx.betterSidebar.hostRouteUrl` (design 3.3). */
		function createStore(ctx, baseUri, logger) {
			return new ClientStore({
				transport: createTransport({
					routeSource: ctx.betterSidebar,
					baseUri
				}),
				logger
			});
		}
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTIONARY), "bot-rooms: dictionaries");
			const t = ctx.locale.bind(NS);
			const store = createStore(ctx, document.baseURI);
			ctx.effect(() => {
				store.start();
				return () => store.stop();
			}, "bot-rooms: event stream");
			ctx.effect(() => ctx.slots.inject("main", () => ctx.slots.register({
				name: "main",
				key: PANEL_ID,
				locale: NS
			}, () => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(StoreProvider, {
				store,
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(BotRoomsShell, {
					ctx,
					t
				})
			}))), "bot-rooms: main panel");
			ctx.effect(() => ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
				name: "sidebar.panellist",
				id: PANEL_ID,
				order: 20,
				locale: NS,
				label: () => t("panel")
			}, PanelIcon)), "bot-rooms: sidebar entry");
			registerTabs(ctx, createTabBodies(store, t), createTabTitles(t));
		}
		exports.DICTIONARY = DICTIONARY;
		exports.NS = NS;
		exports.PANEL_ID = PANEL_ID;
		exports.apply = apply;
		exports.createStore = createStore;
		exports.inject = inject;
		return module.exports;
	},
	meta: () => ({ stylesheets: { "client/styles.css": { text: () => "/* Bot Rooms shell. Design tokens copied from dsh-bots-prototype.html L9-L28, scoped to .br-root so the\n   host's own variables are untouched. Installed through the module loader's stylesheets metadata. */\n.br-root {\n  --br-bg: #151517;\n  --br-layer1: #232324;\n  --br-layer2: #2c2c2e;\n  --br-layer3: #353638;\n  --br-sidebar: #1b1b1d;\n  --br-text: #f9fafb;\n  --br-text2: #cfd3d6;\n  --br-text3: #adb2b8;\n  --br-text4: #81858c;\n  --br-line: rgba(255, 255, 255, 0.06);\n  --br-line2: rgba(255, 255, 255, 0.12);\n  --br-hover: rgba(255, 255, 255, 0.08);\n  --br-accent: #5686fe;\n  --br-accent2: #7aaaff;\n  --br-green: #4ed17e;\n  --br-amber: #f7ad31;\n  --br-red: #f25a5a;\n  --br-violet: #a78bfa;\n  --br-blue: #4d93f8;\n  --br-r: 8px;\n  --br-rs: 6px;\n  --br-font: -apple-system, BlinkMacSystemFont, \"Segoe UI\", \"PingFang SC\", \"Hiragino Sans GB\", \"Microsoft YaHei\", Helvetica, Arial, sans-serif;\n  --br-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;\n\n  display: flex;\n  flex-direction: column;\n  height: 100%;\n  min-height: 0;\n  font: 13px/1.5 var(--br-font);\n  color: var(--br-text);\n  background: var(--br-bg);\n  -webkit-font-smoothing: antialiased;\n}\n/* dsh client primitives read --dsw-* tokens. Inline primitives inherit this\n   mapping; portaled overlays (Tooltip/Toast/HoverCard) keep the host theme. */\n.br-root {\n  --dsw-font-family: var(--br-font);\n  --dsh-content-font-size: 13px;\n  --dsh-content-font-delta: 0px;\n  --dsw-alias-label-primary: var(--br-text);\n  --dsw-alias-label-secondary: var(--br-text2);\n  --dsw-alias-label-tertiary: var(--br-text3);\n  --dsw-alias-label-caption: var(--br-text4);\n  --dsw-alias-label-primary-foreground: #ffffff;\n  --dsw-alias-label-error: var(--br-red);\n  --dsw-alias-label-shimmer: var(--br-text);\n  --dsw-alias-link: var(--br-accent2);\n  --dsw-alias-border-l1: var(--br-line);\n  --dsw-alias-border-l2: var(--br-line2);\n  --dsw-alias-border-l3: var(--br-line2);\n  --dsw-alias-bg-base: var(--br-bg);\n  --dsw-alias-bg-layer-1: var(--br-layer1);\n  --dsw-alias-bg-layer-2: var(--br-layer2);\n  --dsw-alias-bg-layer-3: var(--br-layer3);\n  --dsw-alias-markdown-inline-code: var(--br-layer2);\n  --dsw-alias-markdown-code-block: var(--br-bg);\n  --dsw-alias-markdown-code-block-banner: var(--br-layer2);\n  --dsw-alias-file-diff-added-bg: rgba(78, 209, 126, 0.12);\n  --dsw-alias-file-diff-added-marker: rgba(78, 209, 126, 0.35);\n  --dsw-alias-file-diff-deleted-bg: rgba(242, 90, 90, 0.12);\n  --dsw-alias-file-diff-deleted-marker: rgba(242, 90, 90, 0.35);\n  --dsw-alias-state-business-primary: var(--br-accent2);\n  --dsw-alias-state-warn-primary: var(--br-amber);\n  --dsw-alias-state-warn-tertiary: rgba(247, 173, 49, 0.14);\n  --dsw-alias-state-warn-label: var(--br-amber);\n  --dsw-alias-state-success-primary: var(--br-green);\n  --dsw-alias-state-success-tertiary: rgba(78, 209, 126, 0.14);\n  --dsw-alias-state-error-primary: var(--br-red);\n  --dsw-alias-state-idle-primary: var(--br-text4);\n  --dsw-alias-interactive-bg-hover: var(--br-hover);\n  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.12);\n  --dsw-alias-button-primary-fill: var(--br-accent);\n  --dsw-alias-button-primary-hover: var(--br-accent2);\n  --dsw-alias-button-tool-bar-fill: var(--br-layer2);\n  --dsw-alias-button-tool-bar-hover: var(--br-layer3);\n  --dsw-alias-tooltip-bg: var(--br-layer3);\n  --dsw-alias-tooltip-label: var(--br-text);\n  --dsw-focus-ring-color: rgba(86, 134, 254, 0.6);\n  --dsw-focus-ring-width: 2px;\n  --dsw-radius-xs: 4px;\n  --dsw-radius-sm: var(--br-rs);\n  --dsw-radius-md: var(--br-r);\n  --dsw-radius-lg: 10px;\n  --dsw-radius-xl: 12px;\n  --dsw-specific-bubble: rgba(86, 134, 254, 0.14);\n}\n.br-root *, .br-root *::before, .br-root *::after { box-sizing: border-box; }\n.br-root button, .br-root input, .br-root textarea, .br-root select { font: inherit; color: inherit; }\n.br-root button { cursor: pointer; }\n.br-root button:disabled { cursor: default; opacity: 0.55; }\n.br-root ::-webkit-scrollbar { width: 8px; height: 8px; }\n.br-root ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.12); border-radius: 4px; }\n\n/* ===== layout: three columns (prototype .main L59-L63); the tracks are set inline from the dragged widths (shell/widths.ts) ===== */\n.br-main { position: relative; display: grid; min-width: 0; flex: 1; min-height: 0; }\n.br-rail, .br-right { background: var(--br-bg); min-height: 0; min-width: 0; display: flex; flex-direction: column; }\n.br-rail { border-right: 1px solid var(--br-line); overflow: hidden; }\n.br-right { border-left: 1px solid var(--br-line); }\n.br-center { display: flex; flex-direction: column; min-width: 0; min-height: 0; }\n/* The column separators: a 6px hit area centred on the boundary; the line shows on hover, keyboard focus or while dragging. */\n.br-handle { position: absolute; top: 0; bottom: 0; width: 6px; margin: 0 -3px; z-index: 5; cursor: col-resize; touch-action: none; outline: none; }\n.br-handle::after { content: ''; position: absolute; top: 0; bottom: 0; left: 2px; width: 2px; background: transparent; transition: background 0.12s; }\n.br-handle:hover::after, .br-handle:focus-visible::after, .br--dragging .br-handle::after { background: var(--br-accent); }\n.br-root.br--dragging, .br-root.br--dragging * { cursor: col-resize; user-select: none; }\n/* #6: a finger is not a mouse pointer — the 6 px hit area is widened on coarse pointers (touch), the drawn line stays 2 px. */\n@media (pointer: coarse) { .br-handle { width: 28px; margin: 0 -14px; } .br-handle::after { left: 13px; } }\n/* A folded pane leaves this strip; the whole strip opens the pane again. */\n.br-edge { display: flex; justify-content: center; align-items: flex-start; padding: 13px 0; min-height: 0; background: var(--br-bg); border: 0; color: var(--br-text4); }\n.br-edge--rail { border-right: 1px solid var(--br-line); }\n.br-edge--right { border-left: 1px solid var(--br-line); }\n.br-edge:hover { color: var(--br-text); background: var(--br-layer1); }\n\n/* ===== connection banner (F19 / F21) ===== */\n.br-conn { display: flex; align-items: center; gap: 10px; padding: 4px 14px; background: var(--br-layer2); border-bottom: 1px solid var(--br-line); }\n.br-conn__error { color: var(--br-text4); margin-left: auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n/* The primitive Toast only has a success tone; this marker restores the room's red error treatment at its body portal. */\n[role=\"alert\"]:has([data-bot-rooms-toast-error]) {\n  --dsw-alias-toast-label: #ffb3b3;\n  --dsw-alias-state-warn-label: #f25a5a;\n  border: 1px solid rgba(242, 90, 90, 0.6);\n}\n\n/* ===== shared bits ===== */\n.br-h1 { font-size: 18px; font-weight: 600; margin: 0; letter-spacing: 0.2px; white-space: nowrap; flex: none; }\n.br-meta { color: var(--br-text4); font-size: 12px; white-space: nowrap; }\n.br-dim { color: var(--br-text4); }\n.br-empty { color: var(--br-text4); margin: 6px 8px; font-size: 12px; }\n.br-placeholder { flex: 1; display: flex; align-items: center; justify-content: center; color: var(--br-text4); }\n.br-btn { background: var(--br-layer2); border: 1px solid var(--br-line2); border-radius: var(--br-rs); padding: 5px 10px; color: var(--br-text2); }\n.br-btn:hover:not(:disabled) { background: var(--br-layer3); }\n.br-btn.primary, .br-btn--primary { background: var(--br-accent); border-color: transparent; color: #fff; }\n.br-btn--primary:hover:not(:disabled) { background: #6793ff; }\n.br-btn.ghost, .br-btn--ghost { background: transparent; border-color: transparent; }\n.br-btn--ghost:hover:not(:disabled) { background: var(--br-hover); }\n.br-btn.sm, .br-btn--sm { padding: 3px 8px; font-size: 12px; }\n.br-ava { width: 20px; height: 20px; border-radius: 50%; background: var(--br-layer3); display: inline-flex; align-items: center; justify-content: center; font-size: 11px; flex: none; color: #0d1f14; }\n\n/* ===== left rail: one tab bar (「房间 | Bots」, the right column's) over one list (prototype L61, L76-L92) ===== */\n/* The active tab's creation form is the tab bar's last item: its 「＋」 button sits at the end, the open form wraps under the tabs. */\n.br-tabs--rail { flex-wrap: wrap; }\n.br-tabs--rail > .br-btn { margin-left: auto; }\n.br-tabs--rail > .br-form { flex: 1 1 100%; min-width: 0; }\n.br-raillist { flex: 1; min-height: 0; overflow-y: auto; padding: 8px 10px 16px; }\n.br-roomlist, .br-botlist { display: flex; flex-direction: column; gap: 2px; }\n/* A room row wraps the select button and its sibling delete button (a button cannot hold a button). */\n.br-roomrow { position: relative; display: flex; }\n.br-room { position: relative; display: block; flex: 1 1 auto; min-width: 0; width: auto; text-align: left; padding: 8px 32px 8px 10px; border: 0; border-radius: var(--br-rs); background: transparent; color: var(--br-text); }\n.br-room:hover { background: var(--br-hover); }\n.br-roomrow--on .br-room { background: var(--br-layer2); }\n.br-room b { display: block; font-weight: 500; }\n.br-room small { color: var(--br-text4); display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n/* The unread dot sits left of the delete button's slot so the two never overlap on hover. */\n.br-room .br-dot { position: absolute; right: 28px; top: 12px; width: 6px; height: 6px; border-radius: 50%; background: var(--br-accent); }\n/* Design 002: the delete button shows on row hover or keyboard focus, like .br-msg__quote. */\n.br-room__del { position: absolute; right: 4px; top: 50%; transform: translateY(-50%); display: inline-flex; align-items: center; padding: 3px 5px; line-height: 1; color: var(--br-text3); opacity: 0; transition: opacity 0.12s; }\n.br-roomrow:hover .br-room__del, .br-room__del:focus-visible { opacity: 1; }\n.br-room__del:hover:not(:disabled) { color: var(--br-red); }\n.br-btn--danger { background: var(--br-red); border-color: transparent; color: #fff; }\n.br-btn--danger:hover:not(:disabled) { background: #ff7373; }\n.br-bot { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 10px; border: 0; border-radius: var(--br-rs); background: transparent; color: var(--br-text2); text-align: left; }\n.br-bot:hover:not(:disabled) { background: var(--br-hover); }\n/* Agent tag (external kinds only) sits right, before the light; never shrinks or wraps the row. */\n.br-bot__agent { margin-left: auto; flex: none; font-size: 10px; white-space: nowrap; }\n.br-state { display: inline-flex; align-items: center; flex: none; margin-left: auto; }\n/* StateDot supplies the dot shapes; these rules keep the room's original per-light palette (violet / amber / blue). */\n.br-state[data-bot-rooms-light=\"waiting\"] [data-state=\"warning\"] { color: var(--br-violet); }\n.br-state[data-bot-rooms-light=\"thinking\"] [data-state=\"ongoing\"] { color: var(--br-amber); }\n.br-state[data-bot-rooms-light=\"workerRunning\"] [data-state=\"done\"] { color: var(--br-blue); }\n\n/* ===== room header + stream + composer (prototype L92-L100, L113-L115, L142-L151) ===== */\n.br-roomhd { display: flex; align-items: center; gap: 10px; padding: 12px 18px; border-bottom: 1px solid var(--br-line); white-space: nowrap; }\n.br-seg { margin-left: auto; display: inline-flex; background: var(--br-layer1); border: 1px solid var(--br-line); border-radius: var(--br-rs); padding: 2px; font-size: 12px; flex: none; white-space: nowrap; }\n.br-seg__opt { padding: 3px 9px; border-radius: 4px; color: var(--br-text3); }\n.br-seg__opt--on { background: var(--br-layer3); color: var(--br-text); }\n.br-stream { flex: 1; overflow-y: auto; padding: 18px 20px 8px; display: flex; flex-direction: column; gap: 14px; }\n.br-composer { padding: 10px 20px 16px; border-top: 1px solid var(--br-line); }\n.br-box { display: flex; gap: 8px; align-items: flex-end; background: var(--br-layer1); border: 1px solid var(--br-line2); border-radius: var(--br-r); padding: 8px 8px 8px 12px; }\n.br-box:focus-within { border-color: rgba(86, 134, 254, 0.6); }\n.br-box textarea { flex: 1; background: transparent; border: 0; outline: 0; resize: none; color: var(--br-text); min-height: 22px; max-height: 120px; padding: 2px 0; }\n.br-hint { color: var(--br-text4); font-size: 11px; margin-top: 6px; display: flex; gap: 12px; }\n\n/* ===== right column: tab bar + tab bodies (prototype L153-L172), shared with the better-sidebar tab ===== */\n.br-tabs { display: flex; padding: 10px 6px 0; border-bottom: 1px solid var(--br-line); white-space: nowrap; overflow: hidden; }\n.br-tabs__tab { display: inline-flex; align-items: center; padding: 6px 5px; font-size: 12px; color: var(--br-text3); background: transparent; border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px; }\n.br-tabs__tab--on { color: var(--br-text); border-color: var(--br-accent); }\n/* What a hidden list still says on its tab: the unread rooms count, and the most urgent bot light (shell/botLight.ts). */\n.br-tabs__badge { margin-left: 5px; padding: 0 5px; border-radius: 999px; background: var(--br-accent); color: #fff; font-size: 10px; font-weight: 600; line-height: 14px; }\n.br-tabs__tab .br-state { margin-left: 5px; }\n.br-pane { flex: 1; min-height: 0; display: flex; flex-direction: column; }\n.br-tab { display: flex; flex-direction: column; flex: 1; min-height: 0; font: 13px/1.5 var(--br-font); color: var(--br-text); }\n.br-tab__head { display: flex; align-items: center; gap: 8px; padding: 10px 12px 6px; font-weight: 600; font-size: 13px; border-bottom: 1px solid var(--br-line); }\n.br-tab__title { flex: 1; }\n.br-tab__badge { background: var(--br-layer3); color: var(--br-amber); border-radius: 999px; padding: 0 7px; font-size: 11px; font-weight: 600; }\n.br-tab__count { background: var(--br-layer3); color: var(--br-text3); border-radius: 999px; padding: 0 7px; font-size: 11px; font-weight: 500; }\n.br-tab__body { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 8px; }\n.br-items, .br-members { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }\n.br-item { display: flex; align-items: center; gap: 8px; border: 1px solid var(--br-line); background: var(--br-layer1); border-radius: var(--br-r); padding: 8px 10px; font-size: 12px; }\n.br-item__num { color: var(--br-text4); font-family: var(--br-mono); font-size: 11px; flex: none; }\n.br-item__title { flex: 1; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.br-badge { font-size: 10px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--br-line2); color: var(--br-text3); white-space: nowrap; text-transform: capitalize; }\n.br-badge--working { color: var(--br-amber); border-color: rgba(247, 173, 49, 0.5); }\n.br-badge--needs_you { color: var(--br-violet); border-color: rgba(167, 139, 250, 0.5); }\n.br-badge--done { color: var(--br-green); border-color: rgba(78, 209, 126, 0.5); }\n.br-badge--waiting { color: var(--br-blue); border-color: rgba(77, 147, 248, 0.5); }\n.br-roomdefault { display: flex; flex-direction: column; gap: 4px; border: 1px dashed var(--br-line2); border-radius: var(--br-rs); padding: 8px 10px; font-size: 12px; }\n.br-roomdefault__label { color: var(--br-text4); font-size: 11px; }\n/* The member row: a head grid (avatar / name / remove button, dirs spanning it) stacked above the room-permission control, which then spans the whole row. */\n.br-member { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--br-line); background: var(--br-layer1); border-radius: var(--br-r); padding: 8px 10px; font-size: 12px; }\n/* Head tracks are packed left: the tab also renders in the wider better-sidebar column (≈ 680 px), where a `1fr` name track pushed the remove button to the far edge. */\n.br-member__head { display: grid; grid-template-columns: 20px minmax(0, max-content) auto; justify-content: start; gap: 4px 8px; align-items: center; min-width: 0; }\n/* The remove button sits on the name row (`grid-row: 1`: auto-placement would put it after the spanning dirs row); without an explicit column the 20px avatar column squeezed it onto one glyph per line (real-machine smoke). */\n.br-member__head > .br-btn { grid-column: 3; grid-row: 1; justify-self: end; white-space: nowrap; }\n.br-member__name { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n/* 「移出」 reads as a button, not as part of the name it sits beside (seen in acceptance: the ghost style was taken for missing). */\n.br-member__remove { color: var(--br-text3); border-color: var(--br-line2); background: var(--br-layer2); }\n.br-member__remove:hover:not(:disabled) { color: var(--br-red); border-color: rgba(242, 90, 90, 0.6); background: rgba(242, 90, 90, 0.08); }\n.br-member__dirs { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px; }\n.br-path { font-size: 11px; color: var(--br-text3); background: var(--br-layer2); border: 0; border-radius: 4px; padding: 1px 6px; font-family: var(--br-mono); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }\n.br-path:hover { color: var(--br-text); background: var(--br-layer3); }\n\n/* ---- S3 panel: forms, stream, cards, editor, toasts ---- */\n.br-root { position: relative; }\n/* Tab bodies keep their own positioning context for any in-panel overlay. */\n.br-tab { position: relative; }\n.br-form { display: flex; flex-direction: column; gap: 6px; padding: 8px; margin: 6px 0; border: 1px solid var(--br-line); border-radius: var(--br-r); background: var(--br-layer1); }\n.br-form__row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }\n.br-form__label { font-size: 11px; color: var(--br-text3); margin-top: 4px; }\n.br-input { width: 100%; background: var(--br-bg); border: 1px solid var(--br-line2); border-radius: var(--br-rs); padding: 5px 8px; color: var(--br-text); resize: vertical; }\n.br-input:focus { outline: 0; border-color: rgba(86, 134, 254, 0.6); }\n.br-input--sm { width: auto; padding: 3px 6px; font-size: 12px; }\n.br-checks { display: flex; flex-wrap: wrap; gap: 6px 10px; }\n.br-check { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; cursor: pointer; }\n.br-seg--input .br-seg__opt { cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }\n.br-complete { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 6px; }\n.br-complete__opt { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: var(--br-layer2); border: 1px solid var(--br-line2); }\n.br-hint--warn { color: var(--br-amber); }\n.br-msgs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }\n.br-msg { display: flex; gap: 10px; align-items: flex-start; }\n.br-msg--human { flex-direction: row-reverse; }\n.br-msg__body { max-width: 78%; background: var(--br-layer1); border: 1px solid var(--br-line); border-radius: var(--br-r); padding: 8px 12px; min-width: 0; }\n.br-msg > .br-msg__human { max-width: 78%; min-width: 0; }\n.br-msg__meta { display: flex; gap: 8px; align-items: baseline; font-size: 11px; color: var(--br-text3); margin-bottom: 4px; }\n.br-msg__md {\n  min-width: 0;\n  white-space: normal;\n  --dsw-font-markdown-base: 400 13px/1.55 var(--br-font);\n  --dsw-font-markdown-base-strong: 600 13px/1.55 var(--br-font);\n  --dsw-font-markdown-code: 12px/1.5 var(--br-mono);\n  --dsw-font-markdown-code-block: 12px/1.55 var(--br-mono);\n  --dsw-font-markdown-code-font-family: var(--br-mono);\n  --dsw-font-markdown-h1: 600 18px/1.35 var(--br-font);\n  --dsw-font-markdown-h2: 600 16px/1.4 var(--br-font);\n  --dsw-font-markdown-h3: 600 15px/1.4 var(--br-font);\n  --dsw-font-markdown-h4: 600 14px/1.4 var(--br-font);\n  --dsw-font-markdown-table: 400 12.5px/1.45 var(--br-font);\n  --dsw-font-markdown-table-head: 600 12.5px/1.45 var(--br-font);\n  --dsw-font-xs-13: 400 13px/1.5 var(--br-font);\n  --ds-font-family-code: var(--br-mono);\n  --ds-transition-duration: 0.12s;\n  --ds-ease-in-out: ease;\n}\n.br-msg__md > div > :first-child { margin-top: 0; }\n.br-msg__md > div > :last-child { margin-bottom: 0; }\n.br-sys { text-align: center; font-size: 11px; color: var(--br-text4); padding: 2px 0; }\n/* Design 004 §4.5: the fold row (one ghost button for every post at or below the clear point) and the clear divider\n   (a rule on both sides of the sentence; without the time the sentence stands alone, same shape). */\n.br-fold { text-align: center; }\n.br-fold .br-btn { color: var(--br-text3); }\n.br-fold .br-btn:hover:not(:disabled) { color: var(--br-text); }\n.br-divider { display: flex; align-items: center; gap: 10px; font-size: 11px; color: var(--br-text4); white-space: nowrap; }\n.br-divider::before, .br-divider::after { content: ''; flex: 1; border-top: 1px solid var(--br-line2); }\n.br-divider .br-btn { color: var(--br-text3); padding: 0 6px; font-size: 11px; }\n.br-divider .br-btn:hover:not(:disabled) { color: var(--br-text); }\n.br-thinking { display: flex; align-items: center; gap: 8px; font-size: 12px; padding: 6px 0; }\n/* Design 008 §4.3: the turn activity block (running) and the summary line above a reply / turn notice share the head\n   toggle and the step list. The marks live under .br-activity__steps only — the worker card renders the same\n   br-steps__* class names without CSS and keeps its look. The state is also said in a visually hidden span. */\n.br-activity { display: flex; flex-direction: column; gap: 2px; font-size: 12px; padding: 2px 0; }\n.br-activity__head { display: flex; align-items: center; gap: 6px; max-width: 100%; padding: 2px 6px; border: 0; border-radius: var(--br-rs); background: transparent; color: var(--br-text2); text-align: left; overflow-wrap: anywhere; }\n.br-activity__head:not(.br-activity__head--plain):hover { background: var(--br-hover); color: var(--br-text); }\n/* A ring with no tool line has nothing to expand: the same head text, without the toggle's hover or chevron. */\n.br-activity__head--plain { cursor: default; }\n.br-activity__dot { color: var(--br-accent2); flex: none; }\n.br-activity__chevron { color: var(--br-text4); flex: none; font-size: 10px; }\n/* #27: the running block's head row — the toggle and 「停止」 are siblings (never a button inside a button); the head\n   takes the width, the stop button stays at the right edge. The placeholder row (.br-thinking) gets the same button\n   pushed to its right edge. */\n.br-activity__row { display: flex; align-items: center; gap: 4px; max-width: 100%; }\n.br-activity__row > .br-activity__head { flex: 1 1 auto; min-width: 0; }\n.br-activity__stop { flex: none; }\n.br-thinking > .br-activity__stop { margin-left: auto; }\n/* Design 011 §4.5: the 「分叉 n」 badge leads a fork turn's head (running or summary); same accent as the round badge. */\n.br-activity .br-badge--fork { flex: none; color: var(--br-accent2); border-color: rgba(122, 170, 255, 0.5); }\n.br-activity__steps { list-style: none; padding-left: 22px; }\n/* A 120-unit unbroken detail (a path, a URL) must wrap inside the column, like the head does. */\n.br-activity__steps > li { position: relative; overflow-wrap: anywhere; }\n.br-activity__steps > li::before { position: absolute; left: -14px; }\n.br-activity__steps .br-steps__running::before { content: \"▸\" / \"\"; color: var(--br-amber); }\n.br-activity__steps .br-steps__done::before { content: \"✓\" / \"\"; color: var(--br-green); }\n.br-activity__steps .br-steps__failed::before { content: \"✕\" / \"\"; color: var(--br-red); }\n.br-activity--summary .br-activity__head { color: var(--br-text3); font-size: 11px; margin-bottom: 4px; }\n.br-activity--summary .br-activity__steps { text-align: left; margin-bottom: 4px; }\n.br-sys .br-activity { align-items: center; }\n.br-sys .br-activity__head { margin: 0; }\n.br-sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }\n.br-ava--sm { width: 18px; height: 18px; font-size: 10px; }\n/* HoverCard content portals under body, so it carries literal colors instead of --br-* variables. */\n.br-botcard { display: flex; flex-direction: column; gap: 3px; min-width: 160px; max-width: 260px; color: #f9fafb; font-size: 12px; line-height: 1.45; }\n.br-botcard__kind { color: #adb2b8; font-size: 11px; }\n.br-botcard__dir { color: #cfd3d6; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; overflow-wrap: anywhere; }\n.br-badge--failed, .br-badge--unknown { color: var(--br-red); border-color: rgba(242, 90, 90, 0.5); }\n.br-badge--canceled { color: var(--br-text4); }\n.br-badge--pending, .br-badge--open, .br-badge--running { color: var(--br-amber); border-color: rgba(247, 173, 49, 0.5); }\n.br-badge--allowed, .br-badge--answered, .br-badge--done { color: var(--br-green); border-color: rgba(78, 209, 126, 0.5); }\n.br-badge--rejected, .br-badge--expired, .br-badge--cancelled, .br-badge--terminated, .br-badge--unavailable { color: var(--br-red); border-color: rgba(242, 90, 90, 0.5); }\n.br-card { max-width: 92%; background: var(--br-layer1); border: 1px solid var(--br-line2); border-radius: var(--br-r); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }\n.br-card__head { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 12px; }\n.br-card__tool { font-family: var(--br-mono); font-size: 12px; color: var(--br-accent2); }\n.br-card__actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }\n.br-card__q { display: flex; flex-direction: column; gap: 6px; font-size: 12px; }\n/* S2: the AskUserQuestion header chip above a question (the agent's own short label). */\n.br-card__qhead { font-size: 11px; letter-spacing: 0.02em; }\n.br-card__task { font-size: 12px; }\n.br-steps { margin: 0; padding-left: 18px; font-size: 11px; display: flex; flex-direction: column; gap: 3px; }\n.br-item__line { display: flex; gap: 6px; align-items: center; }\n/* Overview card (prototype .item: top line / 完成标准 / links / ask), stacked — no inputs live here. */\n.br-item { flex-direction: column; align-items: stretch; gap: 4px; }\n.br-item__meta { display: flex; gap: 4px 10px; align-items: center; flex-wrap: wrap; }\n.br-items__hint { margin: 0; font-size: 11px; }\n.br-item__links { display: flex; flex-wrap: wrap; gap: 4px; }\n.br-lk { font-size: 11px; color: var(--br-text3); background: var(--br-layer2); border: 0; border-radius: 4px; padding: 1px 6px; font-family: var(--br-mono); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.br-item__ask { font-size: 12px; color: var(--br-text3); }\n.br-item__ask--open { color: var(--br-violet); }\n.br-link { background: transparent; border: 0; padding: 0; color: inherit; font: inherit; text-decoration: underline; }\n/* System notice with a command: the button sits after the prose (F31 / F26). */\n.br-sys .br-btn { margin-left: 8px; }\n/* Design 009: the receipt's result line (「 · 已通知 …」) after a notice text; a dispatcher who was not told is a warning. */\n.br-sys__receipt[data-state='failed'], .br-sys__receipt[data-state='absent'], .br-card__receipt[data-state='failed'], .br-card__receipt[data-state='absent'] { color: var(--br-amber); }\n/* The post a 「在消息流作答」 link scrolled to (prototype goAsk: violet edge for a moment). */\n.br-flash { outline: 1px solid var(--br-violet); outline-offset: 2px; border-radius: var(--br-r); }\n.br-editor { display: flex; flex-direction: column; min-height: 0; }\n/* In the narrow right column the pause label shrank to one glyph per line (real-machine smoke): the head wraps instead. */\n.br-editor .br-tab__head { flex-wrap: wrap; }\n.br-editor .br-tab__head .br-input { flex: 1 1 120px; min-width: 0; }\n.br-editor .br-check { white-space: nowrap; }\n.br-editor .br-tab__body { display: flex; flex-direction: column; gap: 6px; }\n.br-editor__soul, .br-editor__memory { font-size: 12px; }\n.br-tabs__tab[aria-selected=\"true\"] { border-bottom-color: var(--br-accent); }\n\n/* Backend binding of a bot (create form + editor): label, kind, then command / args for cli-acp. */\n.br-agent { display: flex; flex-direction: column; gap: 4px; }\n.br-agent textarea { resize: vertical; }\n/* S6: the refused-flags line under the args box names long flags; it must wrap inside the rail, never widen it. */\n.br-agent__args-hint { font-size: 11px; line-height: 1.4; overflow-wrap: anywhere; }\n/* A kind's option text is long; without these the select's intrinsic width pushes the create form past the rail (it then scrolls sideways). */\n.br-agent select { min-width: 0; max-width: 100%; }\n.br-item-group { display: flex; flex-direction: column; gap: 5px; min-width: 0; }\n.br-item-group__head { display: flex; align-items: center; gap: 4px; color: var(--br-text3); font-size: 12px; }\n.br-item-group__head .br-link { text-decoration: none; min-width: 22px; min-height: 24px; }\n.br-item-group__head .br-item-group__count:hover { text-decoration: underline; }\n.br-item-group__count { font-weight: 500; }\n.br-item-group__progress { margin-left: auto; }\n.br-item-group__title { font-size: 12px; color: var(--br-text2); padding-left: 26px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.br-items--tree { gap: 5px; }\n.br-item--nested { margin-left: calc(var(--br-depth, 1) * 14px); border-left: 2px solid var(--br-accent2); }\n.br-item__branch { color: var(--br-accent2); font-size: 11px; flex: none; }\n.br-item__from { font-size: 11px; }\n.br-item-group [data-bot-rooms-item-status=\"canceled\"] { opacity: .65; }\n.br-item__actions { display: flex; justify-content: flex-end; color: var(--br-text3); }\n.br-item__actions .br-link { min-height: 22px; }\n.br-item__actions .br-link:hover { color: var(--br-red); }\n.br-item-group .br-link:not(:disabled) { cursor: pointer; }\n.br-lk--handoff, .br-lk--dispatch, .br-badge--items { color: var(--br-accent2); }\n.br-lk--clickable { cursor: pointer; transition: background-color .15s ease, outline-color .15s ease; }\n.br-lk--clickable:hover { background: var(--br-layer3); text-decoration: underline; }\n.br-badge--items { display: inline-block; margin: 2px 6px 4px 0; border-color: currentColor; }\n.br-badge--catchup { cursor: pointer; color: var(--br-text3); }\n.br-badge--catchup:hover { color: var(--br-text); border-color: var(--br-line3); }\n.br-turnchips { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-start; }\n.br-catchup { margin-top: 4px; }\n.br-catchup__text { margin: 6px 0 0; padding: 8px 10px; max-height: 260px; overflow: auto; white-space: pre-wrap; word-break: break-word; font: 12px/1.5 var(--br-mono, ui-monospace, monospace); color: var(--br-text3); background: var(--br-layer1); border: 1px solid var(--br-line); border-radius: 6px; }\n\n/* ---- the 「设置」 tab: two titled sections (working directory, members) ---- */\n.br-set { display: flex; flex-direction: column; gap: 6px; padding-bottom: 10px; margin-bottom: 4px; border-bottom: 1px solid var(--br-line); }\n.br-set:last-child { border-bottom: 0; margin-bottom: 0; padding-bottom: 0; }\n.br-set__title { font-size: 12px; font-weight: 600; color: var(--br-text2); display: flex; align-items: center; gap: 6px; }\n.br-set .br-form { margin: 0; }\n/* A label row with a button at its end (the editor's working-directory label and its 「选择目录…」). */\n.br-form__label--row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 0; }\n.br-form__label--row .br-btn { color: var(--br-accent2); padding: 2px 6px; }\n\n/* ---- permission settings: the bot editor's section and the member row's control share these ---- */\n.br-perm { display: flex; flex-direction: column; gap: 4px; min-width: 0; }\n/* The default state is the point of the rule, so it is said out loud and framed (not a dim caption). */\n.br-perm__unset { font-size: 12px; color: var(--br-text2); padding: 6px 8px; border: 1px dashed var(--br-line2); border-left: 2px solid var(--br-accent); border-radius: var(--br-rs); overflow-wrap: anywhere; }\n.br-perm__current, .br-perm__kind-note, .br-perm__unsaved, .br-perm__effective { font-size: 11px; overflow-wrap: anywhere; }\n.br-perm__effective { color: var(--br-text3); }\n/* A select's intrinsic width is its longest option: in the narrow column the row wraps instead of widening. */\n.br-perm__row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; min-width: 0; }\n.br-perm__label { font-size: 11px; color: var(--br-text3); flex: none; }\n.br-perm__select { min-width: 0; max-width: 100%; }\n.br-perm__mode { display: flex; align-items: center; gap: 6px; min-width: 0; }\n.br-perm__mode .br-perm__select { flex: 1 1 auto; }\n.br-perm__icon { display: inline-flex; align-items: center; flex: none; color: var(--br-text3); }\n.br-perm__allow { width: 100%; font: 11px/1.4 var(--br-mono); resize: vertical; }\n.br-perm .br-hint { margin-top: 0; }\n.br-hint--danger { color: var(--br-red); }\n/* Below the member head: the full width of the row, in the narrow column and in the sidebar alike. */\n.br-member__perm { padding-top: 6px; border-top: 1px solid var(--br-line); }\n\n/* ---- worker card: the worker's approval cards hang inside its progress card ---- */\n.br-card__approvals { display: flex; flex-direction: column; gap: 6px; }\n.br-card__approvals .br-card { max-width: none; background: var(--br-bg); }\n/* Design 009: the nested worker-failed line (outcome + reason + whether the bot was told); a reason can carry a long path. */\n.br-card__receipt { font-size: 11px; overflow-wrap: anywhere; }\n\n/* ---- design 010: follow-up rounds ---- */\n/* The state badge and the round badge sit together on the right of the head. */\n.br-card__badges { display: flex; gap: 6px; align-items: center; flex-shrink: 0; }\n.br-badge--round { color: var(--br-accent2); border-color: rgba(122, 170, 255, 0.5); }\n/* A round after the first hangs under its lineage visually (indent + a vertical line) — a class, never a DOM move (分歧六). */\n.br-card--round { margin-left: 18px; border-left: 2px solid rgba(122, 170, 255, 0.45); padding-left: 10px; }\n/* 「上一轮」: the in-place panel on round n−1 (task, outcome, report body, jump); the report is bounded text that may hold paths. */\n.br-card__prev { display: flex; flex-direction: column; gap: 6px; }\n.br-card__prevpanel { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; font-size: 12px; padding: 6px 8px; border-left: 2px solid var(--br-line2); border-radius: var(--br-rs); background: var(--br-bg); }\n.br-card__prevpanel .br-dim { display: flex; gap: 6px; align-items: center; }\n.br-card__report { font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 240px; overflow-y: auto; }\n\n/* 「引用」: a bot reply's quote button sits at the end of its meta line and shows on hover or keyboard focus. */\n.br-msg__quote { opacity: 0; transition: opacity 0.12s; }\n/* The quote row under a message or a card (user request 2026-12-18): right-aligned, its own line. */\n.br-msg__foot { display: flex; justify-content: flex-end; margin-top: 4px; }\n.br-msg__foot--inline { display: inline-flex; margin: 0 0 0 8px; vertical-align: middle; }\n.br-msg--card .br-msg__foot { margin-top: 6px; }\n.br-msg:hover .br-msg__quote, .br-msg__quote:focus-visible { opacity: 1; }\n/* The quote block on a post (who + one-line excerpt; a click jumps back) and the composer's quote bar share one look. */\n.br-quote, .br-quotebar { display: flex; gap: 6px; align-items: center; max-width: 100%; padding: 3px 8px 3px 10px; font-size: 11px; text-align: left; color: var(--br-text3); background: var(--br-layer2); border: 0; border-left: 2px solid var(--br-accent); border-radius: 0 var(--br-rs) var(--br-rs) 0; }\n.br-quote { margin: 0 0 6px; cursor: pointer; }\n.br-quote:hover { color: var(--br-text); }\n.br-quotebar { margin-bottom: 6px; padding: 4px 8px 4px 10px; }\n.br-quote__excerpt, .br-quotebar__text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.br-quote__excerpt { flex: 0 1 auto; }\n.br-quotebar__text { flex: 1; }\n\n/* ---- delete (design 002): the danger entry at the editor's bottom and the confirm layer over the panel ---- */\n.br-editor__danger { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--br-line); display: flex; justify-content: flex-end; }\n/* `.br-root` is the positioning context; the layer covers the whole panel (above the toasts, which only matter once it is gone). */\n.br-confirm { position: absolute; inset: 0; z-index: 20; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.45); }\n.br-confirm__box { display: flex; flex-direction: column; gap: 6px; width: min(360px, 90%); padding: 14px 16px; background: var(--br-layer2); border: 1px solid var(--br-line2); border-radius: var(--br-r); box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5); }\n.br-confirm__title { font-weight: 600; overflow-wrap: anywhere; }\n.br-confirm__body { font-size: 12px; color: var(--br-text2); }\n.br-confirm__actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }\n" } } })
});

//# sourceMappingURL=client.js.map