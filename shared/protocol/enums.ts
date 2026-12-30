/**
 * Protocol-model status enumerations (design 2.3). Each of the four model layers keeps its own
 * literal union; `tests/protocol` asserts the sets are equal (I15). Every array is frozen and
 * paired with its union so exhaustive checks (`exhaustive`) stay compile-time safe.
 */
export const REPLY_MODES = ['mentions', 'bot', 'all'] as const
export type ReplyMode = (typeof REPLY_MODES)[number]

export const AUTHOR_KINDS = ['human', 'bot', 'system'] as const
export type AuthorKind = (typeof AUTHOR_KINDS)[number]

export const POST_KINDS = ['message', 'system', 'card'] as const
export type PostKind = (typeof POST_KINDS)[number]

export const CARD_TYPES = ['approval', 'question', 'worker'] as const
export type CardType = (typeof CARD_TYPES)[number]

export const APPROVAL_CARD_STATES = ['pending', 'allowed', 'rejected', 'cancelled', 'unavailable'] as const
export type ApprovalCardState = (typeof APPROVAL_CARD_STATES)[number]

export const QUESTION_CARD_STATES = ['open', 'answered', 'expired', 'cancelled'] as const
export type QuestionCardState = (typeof QUESTION_CARD_STATES)[number]

export const WORKER_CARD_STATES = ['running', 'done', 'failed', 'terminated', 'unknown'] as const
export type WorkerCardState = (typeof WORKER_CARD_STATES)[number]

/** Card state as the flat union the wire carries (design 2.4: `card.state`). */
export const CARD_STATES = [
  ...APPROVAL_CARD_STATES, ...QUESTION_CARD_STATES, ...WORKER_CARD_STATES,
] as const
export type CardState = (typeof CARD_STATES)[number]

export const ITEM_LINK_TYPES = ['dispatch', 'pr', 'url', 'file', 'handoff'] as const
export type ItemLinkType = (typeof ITEM_LINK_TYPES)[number]
export const ITEM_TITLE_SOURCES = ['first-line', 'model'] as const
export type ItemTitleSource = (typeof ITEM_TITLE_SOURCES)[number]

export const TURN_STATES = ['reserved', 'delivered', 'done', 'failed', 'cancelled', 'unknown'] as const
export type TurnState = (typeof TURN_STATES)[number]
/** Terminal turn states: no further transition leaves them. */
export const TURN_TERMINAL_STATES = ['done', 'failed', 'cancelled'] as const

/** `handoff_failed` / `worker_failed` (design 009): system-triggered receipt turns for the direct dispatcher — never produced by a post. */
export const TRIGGER_KINDS = ['post', 'handoff', 'handoff_result', 'wake', 'handoff_failed', 'worker_failed'] as const
export type TriggerKind = (typeof TRIGGER_KINDS)[number]

export const ITEM_STATUSES = ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled'] as const
export type ItemStatus = (typeof ITEM_STATUSES)[number]
export const ITEM_OPEN_STATUSES = ['planned', 'working', 'waiting', 'needs_you'] as const
export const ITEM_CLOSED_STATUSES = ['done', 'canceled'] as const

export const ITEM_EVENT_KINDS = [
  'made', 'edited', 'status', 'commented', 'linked', 'reassigned', 'wait_ended',
] as const
export type ItemEventKind = (typeof ITEM_EVENT_KINDS)[number]

export const ASK_STATES = ['opening', 'open', 'failed'] as const
export type AskState = (typeof ASK_STATES)[number]

export const DISPATCH_STATES = ['running', 'succeeded', 'failed', 'unknown'] as const
export type DispatchState = (typeof DISPATCH_STATES)[number]

export const MAIL_STATES = ['owed', 'sent', 'failed'] as const
export type MailState = (typeof MAIL_STATES)[number]

export const PEER_MAIL_TYPES = ['handoff', 'handoff_result'] as const
export type PeerMailType = (typeof PEER_MAIL_TYPES)[number]

/** Agent kinds that run as a local child process (one spawn spec: command + args); each is its own row everywhere. */
export const EXTERNAL_AGENT_KINDS = ['cli-acp', 'claude-code', 'ccb-dev', 'codex', 'antigravity'] as const
export type ExternalAgentKind = (typeof EXTERNAL_AGENT_KINDS)[number]

/** Claude Code–family kinds (stream-json protocol): one backend serves both, `kind` is only a parameter. */
export const CLAUDE_STREAM_JSON_KINDS = ['claude-code', 'ccb-dev'] as const
export type ClaudeStreamJsonKind = (typeof CLAUDE_STREAM_JSON_KINDS)[number]

/**
 * S6: start flags a Claude Code–family kind refuses (both `--flag value` and `--flag=value`): each one would make the CLI skip
 * the permission prompt tool, so the room would never see an approval or question card for that bot again. The transport never
 * adds them (I2-8); a person who writes one in 「启动参数」 is refused at save time, in the open.
 * Permission settings go through the structured `permission` field only (`shared/protocol/permission.ts`): the
 * editor shows what will be sent, the three-level rule in `shared/domain/permissions.ts` decides it, and the
 * flag spelled by hand in the args stays refused either way.
 */
export const CLAUDE_STREAM_JSON_REFUSED_FLAGS: readonly string[] = Object.freeze([
  '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--permission-mode', '--allowedTools', '--allowed-tools', '--settings',
])

/**
 * Permission modes a Claude Code–family CLI takes on `--permission-mode` (ccb-dev 2.7.1 `--help`,
 * `docs/ref/evidence/ccb-dev-prompt-channel.md` 「权限设置 flag（实测）」). The stream-json backend sends the
 * effective mode as this literal; every other kind may store one but is not sent it (this round).
 */
export const AGENT_PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'dontAsk', 'auto', 'bypassPermissions'] as const
export type AgentPermissionMode = (typeof AGENT_PERMISSION_MODES)[number]

/**
 * Transport and permission flags `antigravity` owns itself: `acp` / `--stdio` / `--login` / `--worker` belong to the ACP
 * transport, and `--dangerously-skip-permissions` / `--mode` / `--sandbox` come only from the structured `permission` setting.
 */
export const ANTIGRAVITY_REFUSED_FLAGS: readonly string[] = Object.freeze([
  'acp', '--dangerously-skip-permissions', '--mode', '--sandbox', '--stdio', '--login', '--worker',
])

/** Agent kinds whose permission settings (`mode` / `allow`) the backend sends on the start command or session handshake. */
export const PERMISSION_SETTINGS_KINDS = [...CLAUDE_STREAM_JSON_KINDS, 'antigravity'] as const

export const AGENT_KINDS = ['dsh-agent', ...EXTERNAL_AGENT_KINDS] as const
export type AgentKind = (typeof AGENT_KINDS)[number]

/** Default start command of an external kind; the editor pre-fills it and a person may override it. */
export const AGENT_DEFAULT_COMMANDS: Readonly<Record<ExternalAgentKind, string>> = Object.freeze({
  'cli-acp': '',
  codex: 'codex',
  antigravity: 'agy',
  'claude-code': 'claude',
  'ccb-dev': 'ccb-dev',
})

export const BACKEND_KINDS = ['dsh-agent', 'cli-acp', 'claude-code', 'ccb-dev', 'codex', 'antigravity'] as const
export type BackendKind = (typeof BACKEND_KINDS)[number]

/** dsh's closed four-value outcome (dsh/docs/subsystems/approval.md:21). */
export const APPROVAL_OUTCOMES = ['allowed-once', 'rejected', 'cancelled', 'unavailable'] as const
export type ApprovalOutcome = (typeof APPROVAL_OUTCOMES)[number]

/** What a human picks on an approval card. */
export const APPROVAL_DECISIONS = ['allow', 'reject'] as const
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number]

/**
 * How a follow-up round continues its task (design 010 R2, chosen by the bot): `resume` = the previous round's worker
 * session is resumed with the revision as its next message; `fresh` = a new session briefed with a pointer and the revision.
 */
export const FOLLOW_UP_MODES = ['resume', 'fresh'] as const
export type FollowUpMode = (typeof FOLLOW_UP_MODES)[number]

export const ACTOR_KINDS = ['bot', 'human', 'system'] as const
export type ActorKind = (typeof ACTOR_KINDS)[number]

export const BOT_LIGHTS = ['idle', 'thinking', 'workerRunning', 'waiting', 'error'] as const
export type BotLight = (typeof BOT_LIGHTS)[number]

/** Persistent and derived resources a change event can name (design 4.2 `kind=`). */
export const RESOURCE_KINDS = ['post', 'item', 'turn', 'bot', 'room', 'dispatch'] as const
export type ResourceKind = (typeof RESOURCE_KINDS)[number]
