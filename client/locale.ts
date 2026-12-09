/**
 * Dictionary namespace `botRooms` (zh + en, the two baseline locales) and its translate type.
 * Shared by the main panel and both tab bodies; the typed registration rejects a missing key.
 */
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

/** Keys of namespace `botRooms`; zh / en list exactly these. */
export type BotRoomsLocaleKey =
  | 'panel' | 'tab.items' | 'tab.members'
  | 'shell.newRoom' | 'shell.bots' | 'shell.newBot' | 'shell.pickRoom' | 'shell.noRooms' | 'shell.noBots'
  | 'shell.noMessages' | 'shell.streamTodo' | 'shell.composerPlaceholder' | 'shell.composerHint' | 'shell.send'
  | 'shell.memberCount' | 'shell.replyModeHint' | 'shell.mode.mentions' | 'shell.mode.bot' | 'shell.mode.all'
  | 'shell.connecting' | 'shell.reconnecting' | 'shell.reconnect' | 'shell.failed'
  | 'shell.noItems' | 'shell.openItems' | 'shell.roomDefault' | 'shell.noRoomDefault' | 'shell.useRoomDefault' | 'shell.noWorkingDir'
  | 'shell.todo'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Panel, tab and shell copy. */
    'botRooms': BotRoomsLocaleKey
  }
}

/** Translate function bound to the namespace (same shape as `TranslateNS<'botRooms'>`). */
export type BotRoomsTranslate = (key: BotRoomsLocaleKey, params?: Record<string, unknown>) => string

/** Dictionary namespace owned by this plugin. */
export const NS = 'botRooms'

/** Panel, tab and shell copy; placeholders name what the later slices add. */
export const DICTIONARY = {
  zh: {
    'panel': '机器人房间',
    'tab.items': 'Bot 工单',
    'tab.members': '成员',
    'shell.newRoom': '＋ 房间',
    'shell.bots': 'Bots',
    'shell.newBot': '＋ 新建',
    'shell.pickRoom': '选择左侧房间开始群聊',
    'shell.noRooms': '还没有房间',
    'shell.noBots': '还没有 Bot',
    'shell.noMessages': '还没有消息',
    'shell.streamTodo': '消息流渲染在后续切片接入（已缓存 {count} 帖）',
    'shell.composerPlaceholder': '发帖，@名字 唤醒成员…',
    'shell.composerHint': '代码用 ``` 包住，@ 不会被解析',
    'shell.send': '发送',
    'shell.memberCount': '{count} 个成员',
    'shell.replyModeHint': '没人被 @ 时，这帖唤醒谁',
    'shell.mode.mentions': '只回被@的',
    'shell.mode.bot': '指定成员',
    'shell.mode.all': '全员',
    'shell.connecting': '连接中…',
    'shell.reconnecting': '重连中（第 {attempt}/{max} 次）',
    'shell.reconnect': '点击重连',
    'shell.failed': '连接已断开：重试 50 次后停止',
    'shell.noItems': '暂无工单',
    'shell.openItems': '{count} 个开放工单',
    'shell.roomDefault': '房间默认路径',
    'shell.noRoomDefault': '未设房间默认路径',
    'shell.useRoomDefault': '用房间默认',
    'shell.noWorkingDir': '无工作目录',
    'shell.todo': '此功能在后续切片接入',
  },
  en: {
    'panel': 'Bot Rooms',
    'tab.items': 'Bot items',
    'tab.members': 'Members',
    'shell.newRoom': '+ Room',
    'shell.bots': 'Bots',
    'shell.newBot': '+ New',
    'shell.pickRoom': 'Pick a room on the left to start',
    'shell.noRooms': 'No rooms yet',
    'shell.noBots': 'No bots yet',
    'shell.noMessages': 'No messages yet',
    'shell.streamTodo': 'The message stream arrives in a later slice ({count} posts cached)',
    'shell.composerPlaceholder': 'Post, @name to wake members…',
    'shell.composerHint': 'Wrap code in ``` to keep @ literal',
    'shell.send': 'Send',
    'shell.memberCount': '{count} members',
    'shell.replyModeHint': 'Who wakes when nobody is @-mentioned',
    'shell.mode.mentions': 'Mentioned only',
    'shell.mode.bot': 'Designated member',
    'shell.mode.all': 'Everyone',
    'shell.connecting': 'Connecting…',
    'shell.reconnecting': 'Reconnecting (attempt {attempt}/{max})',
    'shell.reconnect': 'Reconnect',
    'shell.failed': 'Disconnected: stopped after 50 attempts',
    'shell.noItems': 'No items',
    'shell.openItems': '{count} open items',
    'shell.roomDefault': 'Room default path',
    'shell.noRoomDefault': 'No room default path',
    'shell.useRoomDefault': 'Uses room default',
    'shell.noWorkingDir': 'No working directory',
    'shell.todo': 'Arrives in a later slice',
  },
} as const satisfies Record<'zh' | 'en', Record<BotRoomsLocaleKey, string>>
