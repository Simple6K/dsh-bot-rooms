import { z } from "zod";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
// shared/protocol/constants.ts
/** storage-domain name (design ADR-3; must match dsh UNIT_NAME_RE — Q5). */
const STORAGE_DOMAIN = "dsh-bot-rooms";
// host/storage/kv-adapter.ts
/** `packages/storage/storage/src/backend.ts:10` — unit and table names; a hyphen is NOT allowed. */
const UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/;
/** `spec.ts:91-93`: declare one table with its zod value schema. */
function storageTable(schema) {
	return { valueSchema: schema };
}
/**
* `spec.ts:107-147`: validate name / version / layout / invalidRecords / table names / null global
* at module load, so a misdeclared spec fails loud before any medium is touched.
*/
function defineStorageDomain(spec) {
	if (!UNIT_NAME_RE.test(spec.name)) throw new Error(`domain name '${spec.name}' must match ${UNIT_NAME_RE}`);
	if (!Number.isInteger(spec.version) || spec.version < 0) throw new Error(`domain '${spec.name}' version must be a non-negative integer, got ${spec.version}`);
	if (spec.layout !== void 0 && spec.layout !== "single" && spec.layout !== "per-record") throw new Error(`domain '${spec.name}' layout must be 'single' or 'per-record', got ${spec.layout}`);
	if (spec.invalidRecords !== void 0 && spec.invalidRecords !== "backup-and-skip") throw new Error(`domain '${spec.name}' invalidRecords must be 'backup-and-skip' when present, got ${spec.invalidRecords}`);
	for (const table of Object.keys(spec.tables)) if (!UNIT_NAME_RE.test(table)) throw new Error(`domain '${spec.name}' table name '${table}' must match ${UNIT_NAME_RE}`);
	if (spec.global !== void 0 && spec.global.schema.safeParse(null).success) throw new Error(`domain '${spec.name}' global schema must not accept null`);
	return spec;
}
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
Object.freeze([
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
Object.freeze([
	"acp",
	"--dangerously-skip-permissions",
	"--mode",
	"--sandbox",
	"--stdio",
	"--login",
	"--worker"
]);
[...CLAUDE_STREAM_JSON_KINDS];
[...EXTERNAL_AGENT_KINDS];
Object.freeze({
	"cli-acp": "",
	codex: "codex",
	antigravity: "agy",
	"claude-code": "claude",
	"ccb-dev": "ccb-dev"
});
const BACKEND_KINDS = [
	"dsh-agent",
	"cli-acp",
	"claude-code",
	"ccb-dev",
	"codex",
	"antigravity"
];
/** What a human picks on an approval card. */
const APPROVAL_DECISIONS = ["allow", "reject"];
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
// host/storage/records-primitives.ts
const id = z.string().min(1);
const ms = z.number().int().nonnegative();
const QuestionRecordSchema = z.object({
	prompt: z.string(),
	options: z.array(z.string()),
	multi: z.boolean().optional(),
	recommended: z.number().int().nonnegative().optional(),
	descriptions: z.array(z.string()).optional(),
	header: z.string().optional()
});
// host/storage/records-items.ts
const ItemLinkRecordSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("dispatch"),
		ref: id,
		title: z.string().optional(),
		state: z.enum([
			"working",
			"completed",
			"failed",
			"stopped",
			"unknown",
			"missing"
		])
	}),
	z.object({
		type: z.literal("pr"),
		ref: id,
		url: z.string().optional()
	}),
	z.object({
		type: z.literal("url"),
		ref: z.string()
	}),
	z.object({
		type: z.literal("handoff"),
		ref: id,
		toBotId: id
	}),
	z.object({
		type: z.literal("file"),
		ref: z.string()
	})
]);
const ItemActorRecordSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("bot"),
		botId: id
	}),
	z.object({ kind: z.literal("human") }),
	z.object({ kind: z.literal("system") })
]);
const ItemMailRecordSchema = z.object({
	state: z.enum(MAIL_STATES),
	attempts: z.number().int().nonnegative(),
	nextAt: ms.optional()
});
const ItemEventRecordSchema = z.object({
	id,
	kind: z.enum(ITEM_EVENT_KINDS),
	actor: ItemActorRecordSchema,
	data: z.record(z.string(), z.unknown()),
	at: ms,
	/** `null` for events that never wake the owner (ADR-8). */
	mail: ItemMailRecordSchema.nullable()
});
const ItemRecordSchema = z.object({
	id,
	/** Human-facing item number, unique within the room; allocated by host/items. */
	number: z.number().int().positive(),
	roomId: id,
	ownerId: id,
	ownerName: z.string(),
	title: z.string(),
	description: z.string().nullable(),
	doneMeans: z.string().nullable(),
	status: z.enum(ITEM_STATUSES),
	sourcePostId: id.optional(),
	titleSource: z.enum(ITEM_TITLE_SOURCES).default("first-line"),
	links: z.array(ItemLinkRecordSchema),
	/** `questions` is kept so a card write that was interrupted (`opening`) can be re-run at startup. */
	ask: z.object({
		state: z.enum(ASK_STATES),
		questionPostId: id.optional(),
		questions: z.array(QuestionRecordSchema).optional()
	}).optional(),
	questionPostId: id.optional(),
	version: z.number().int().nonnegative(),
	lastEventId: id,
	events: z.array(ItemEventRecordSchema),
	createdAt: ms,
	updatedAt: ms,
	closedAt: ms.optional(),
	/** Who closed it; a bot may not reopen what its human canceled (domain itemTransition). */
	closedBy: ItemActorRecordSchema.optional()
});
// host/storage/records.ts
/**
* Persistence model (design 2.3 "持久化模型"): zod schemas + inferred types for the ten tables of
* domain `dsh_bot_rooms`. Fields are only ever ADDED with `.default()` / `.optional()` (ADR-3,
* version stays 1). Each `to*` function is the read-side mapping to the L1 domain model; returning
* the record itself is the compile-time proof that the two shapes agree (no runtime cost).
* Per-record layout makes every record key a path segment, so keys must be `[a-zA-Z0-9_-]+`.
*/
const PermissionSettingsRecordSchema = z.object({
	mode: z.enum(AGENT_PERMISSION_MODES).optional(),
	allow: z.array(z.string().min(1).max(LIMITS.permissionRuleMaxChars)).max(LIMITS.permissionAllowMax).optional()
});
const MemberPermissionRecordSchema = z.union([
	z.object({ inherit: z.literal(true) }),
	z.object({
		inherit: z.literal(false),
		settings: PermissionSettingsRecordSchema
	}),
	z.object({
		inherit: z.literal(false),
		settings: z.never().optional()
	})
]);
const AgentRefRecordSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("dsh-agent") }), ...EXTERNAL_AGENT_KINDS.map((kind) => z.object({
	kind: z.literal(kind),
	command: z.string().min(1),
	args: z.array(z.string())
}))]);
const BotRecordSchema = z.object({
	id,
	/** Case-insensitively unique (I9). */
	name: z.string().min(1),
	avatarColor: z.string(),
	/** Absolute `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/` (decision 13). */
	homeDir: z.string(),
	/** Authoritative working directories (decision 12). */
	workingDirs: z.array(z.string()),
	agent: AgentRefRecordSchema,
	paused: z.boolean(),
	/** The bot-level permission setting; absent = not set (the default). */
	permission: PermissionSettingsRecordSchema.optional()
});
const RoomRecordSchema = z.object({
	id,
	name: z.string().min(1),
	memberIds: z.array(id),
	replyMode: z.enum(REPLY_MODES),
	/** Required when `replyMode='bot'`, absent otherwise (I10). */
	designatedBotId: id.optional(),
	/** Room default path only; never merged into a member's `workingDirs` (I21). */
	defaultWorkingDir: z.string().optional(),
	/** Per member bot id, only the members with an explicit (non-inherit) permission setting; absent when none. */
	memberPermissions: z.record(id, MemberPermissionRecordSchema).optional(),
	/**
	* Design 004 K1: the history clear point (`seq` = the room's `lastSeq` at the commit, 0 for an empty room; `at` = ms).
	* Shape only, no default: a row written before it existed parses unchanged (ADR-3). Never deleted with it — the
	* posts stay, only the catch-up and the client's fold read it.
	*/
	clearPoint: z.object({
		seq: z.number().int().nonnegative(),
		at: ms
	}).optional()
});
const AuthorRecordSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("human") }),
	z.object({
		kind: z.literal("bot"),
		botId: id,
		name: z.string()
	}),
	z.object({ kind: z.literal("system") })
]);
const StepRecordSchema = z.object({
	at: ms,
	text: z.string(),
	state: z.enum([
		"running",
		"done",
		"failed"
	]).optional()
});
const CardRecordSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("approval"),
		state: z.enum(APPROVAL_CARD_STATES),
		/** The pending approval's id (`approval.decide` names it). */
		callId: id.optional(),
		toolName: z.string(),
		reason: z.string().optional(),
		decision: z.enum(APPROVAL_DECISIONS).optional()
	}),
	z.object({
		type: z.literal("question"),
		state: z.enum(QUESTION_CARD_STATES),
		title: z.string(),
		/** S2: a turn question card names its pending question; an item question card has none. */
		callId: id.optional(),
		questions: z.array(QuestionRecordSchema),
		answer: z.array(z.string()).optional()
	}),
	z.object({
		type: z.literal("worker"),
		state: z.enum(WORKER_CARD_STATES),
		task: z.string(),
		branch: z.string().optional(),
		steps: z.array(StepRecordSchema).optional()
	})
]);
/** A human post's quote of a bot reply; shape only, so a record written before it existed still parses (ADR-3). */
const ReplyRefRecordSchema = z.object({
	postId: id,
	/** Absent when the human quotes their own earlier message (ADR-3: only added, old rows carry it). */
	botId: id.optional(),
	name: z.string(),
	excerpt: z.string()
});
/** Design 009 §3 (same shape as the wire's `ReceiptDtoSchema`): what became of telling the direct dispatcher about a failure. */
const ReceiptRecordSchema = z.object({
	botName: z.string(),
	targetName: z.string().optional(),
	state: z.enum([
		"notified",
		"absent",
		"declined",
		"failed",
		"targetGone"
	]),
	detail: z.string().optional()
});
const PostRecordSchema = z.object({
	id,
	roomId: id,
	/** Strictly monotonic within the room, no gaps (I1); allocated by the room executor. */
	seq: z.number().int().positive(),
	author: AuthorRecordSchema,
	kind: z.enum(POST_KINDS),
	text: z.string(),
	createdAt: ms,
	commandId: id.optional(),
	/** The only mutable field after the post lands (I14). */
	card: CardRecordSchema.optional(),
	itemId: id.optional(),
	dispatchId: id.optional(),
	turnOpId: id.optional(),
	/** Only on human message posts that quote a bot's reply; optional so older posts still parse (ADR-3). */
	replyTo: ReplyRefRecordSchema.optional(),
	/** System posts that offer a retry (F31 / F26) or carry a failure receipt (design 009); optional so posts written before either existed still parse (ADR-3). */
	notice: z.discriminatedUnion("kind", [
		z.object({
			kind: z.literal("handoff-incomplete"),
			turnOpId: id
		}),
		z.object({
			kind: z.literal("mail-failed"),
			itemId: id,
			eventId: id
		}),
		z.object({
			kind: z.literal("turn-failed"),
			turnOpId: id,
			receipt: ReceiptRecordSchema.optional()
		}),
		z.object({
			kind: z.literal("turn-cancelled"),
			turnOpId: id,
			receipt: ReceiptRecordSchema
		}),
		z.object({
			kind: z.literal("worker-failed"),
			dispatchId: id,
			receipt: ReceiptRecordSchema
		})
	]).optional()
});
const PostChunkRecordSchema = z.object({
	roomId: id,
	/** 0-based chunk index; `n` holds seqs of posts number 200n … 200n+199 in append order. */
	chunk: z.number().int().nonnegative(),
	posts: z.array(PostRecordSchema)
});
/** Design 009: the two receipt kinds are members of the same union (user-approved, ADR-3: no new table, field or semantics). */
const TurnTriggerRecordSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("post"),
		roomId: id,
		postId: id
	}),
	z.object({
		kind: z.literal("handoff"),
		roomId: id,
		mailId: id,
		fromPostId: id
	}),
	z.object({
		kind: z.literal("handoff_result"),
		roomId: id,
		mailId: id
	}),
	z.object({
		kind: z.literal("wake"),
		roomId: id,
		eventId: id
	}),
	z.object({
		kind: z.literal("handoff_failed"),
		roomId: id,
		mailId: id,
		targetName: z.string(),
		outcome: z.enum(["failed", "cancelled"]),
		error: z.string(),
		attempts: z.number().int().nonnegative(),
		settledAt: ms
	}),
	z.object({
		kind: z.literal("worker_failed"),
		roomId: id,
		dispatchId: id,
		cardPostId: id.optional(),
		outcome: z.enum([
			"failed",
			"cancelled",
			"unknown"
		])
	})
]);
const TurnRecordSchema = z.object({
	operationId: id,
	roomId: id,
	botId: id,
	trigger: TurnTriggerRecordSchema,
	state: z.enum(TURN_STATES),
	attempts: z.number().int().nonnegative(),
	lastAttemptAt: ms.optional(),
	/** Frozen catch-up snapshot; absent for `handoff_result` (I4). */
	context: z.string().optional(),
	contextVersion: z.number().int().nonnegative(),
	/** Accumulated running time; paused while an approval / question card waits (C11). */
	runningMs: ms,
	handoffEvaluated: z.boolean(),
	handedTo: z.array(id),
	depth: z.number().int().nonnegative(),
	createdAt: ms,
	updatedAt: ms,
	/** Failure / cancellation / unknown reason of a terminal or `unknown` turn. */
	error: z.string().optional(),
	/**
	* #1 (user's choice A, 2026-12-26; ADR-3, optional): the turn body of the LAST attempt that was delivered — room
	* rules + catch-up + instruction, as `buildTurnBody` produced it at delivery (I4). Each delivered attempt
	* overwrites it; a retried attempt that never delivers leaves the previous one. Absent on rows from before the
	* field and on turns never delivered.
	*/
	body: z.string().optional()
});
const MailRecordSchema = z.object({
	id,
	type: z.enum(PEER_MAIL_TYPES),
	state: z.enum(MAIL_STATES),
	roomId: id,
	fromBotId: id,
	toBotId: id,
	srcTurnOpId: id,
	/** Set by `handoff.reply` (`accept=true` only marks the mail answered, C13). */
	answered: z.boolean().optional(),
	/** Rejection reason carried by a `handoff_result` mail. */
	reason: z.string().optional(),
	/**
	* #31 (ADR-3, optional): the two bots' names at commit time. A mail is an immutable fact, and a receipt that is
	* written after one of them was removed (`bot.remove` deletes the row before the target's turn ends) would otherwise
	* fall back to the id. Old rows have neither; the host then reads `bots` and falls back to the id as before.
	*/
	fromName: z.string().optional(),
	toName: z.string().optional(),
	createdAt: ms
});
const DispatchRecordSchema = z.object({
	id,
	roomId: id,
	botId: id,
	itemId: id.optional(),
	repo: z.string(),
	task: z.string(),
	branch: z.string(),
	worktreePath: z.string(),
	baseCommit: z.string(),
	state: z.enum(DISPATCH_STATES),
	worker: z.object({
		pid: z.number().int().positive().optional(),
		sessionId: id.optional()
	}),
	progressPostId: id.optional(),
	startedAt: ms,
	settledAt: ms.optional(),
	reason: z.string().optional(),
	/** Design 010 D7 (user-approved, the only storage change): the previous round's dispatch id; absent = round 1. A row without it parses unchanged (ADR-3). */
	followUpOf: id.optional()
});
const AllowlistRecordSchema = z.object({
	botId: id,
	/** Tool names the human approved with "always allow" for this bot. */
	tools: z.array(z.string())
});
const CommandRecordSchema = z.object({
	id,
	at: ms,
	/** The first successful `CommandResult`; only successes are recorded. */
	result: z.json()
});
const BackendRecordSchema = z.object({
	botId: id,
	kind: z.enum(BACKEND_KINDS),
	/**
	* The kind's session id per room (design 003 N2: one session per bot per room). A row written before rooms were
	* bound reads as an empty list; its top-level `sessionId` is that earlier shape and is no longer read or written.
	* Design 011 F6 / §10-1: an entry carries `worktreePath` only for a session born in its own worktree — written with
	* the id in one update; absent = a session from before (cwd = the room directory, never migrated). `sessionId` stays
	* required: there is never a path without a session.
	*/
	sessions: z.array(z.object({
		roomId: id,
		sessionId: id,
		worktreePath: z.string().min(1).optional()
	})).default([]),
	/** Earlier shape (one session per bot); kept so old rows parse, never read by the session code. */
	sessionId: id.optional(),
	/** External CLI subprocess pid (absent for dsh-agent and for kinds that exit per turn). */
	pid: z.number().int().positive().optional(),
	workers: z.array(z.object({
		dispatchId: id,
		sessionId: id.optional(),
		pid: z.number().int().positive().optional()
	}))
});
const botRoomsSpec = defineStorageDomain({
	name: STORAGE_DOMAIN.replaceAll("-", "_"),
	version: 1,
	/** One document per record: a post chunk (≈ 100 KB) or a turn never rewrites the rest of the unit. */
	layout: "per-record",
	tables: {
		bots: storageTable(BotRecordSchema),
		commands: storageTable(CommandRecordSchema),
		rooms: storageTable(RoomRecordSchema),
		posts: storageTable(PostChunkRecordSchema),
		turns: storageTable(TurnRecordSchema),
		mails: storageTable(MailRecordSchema),
		items: storageTable(ItemRecordSchema),
		dispatches: storageTable(DispatchRecordSchema),
		allowlist: storageTable(AllowlistRecordSchema),
		backends: storageTable(BackendRecordSchema)
	}
});
// host/storage/dsh-home.ts
/**
* `$DSH_HOME` resolution and the `data` category path — a local mirror of
* `@deepseek-ai/dsh-home-paths` (`packages/util/home-paths/src/index.ts:127-137` `resolveDshHome`,
* `:211-214` `dshPath`), which is not declared in package.json yet. Precedence: explicit path,
* non-blank `$DSH_HOME`, then `~/.dsh`. Read lazily so tests can point the env at a temp dir.
*/
const DSH_HOME_ENV = "DSH_HOME";
const DSH_HOME_DIR_NAME = ".dsh";
function expandHomePath(path) {
	if (path === "~") return homedir();
	if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
	return path;
}
/** Blank / whitespace-only `$DSH_HOME` counts as unset (never resolves to the cwd). */
function resolveDshHome(env = process.env) {
	const fromEnv = env[DSH_HOME_ENV];
	const selected = fromEnv !== void 0 && fromEnv.trim().length > 0 ? fromEnv : join(homedir(), DSH_HOME_DIR_NAME);
	return resolve(expandHomePath(selected));
}
// host/storage/atomic.ts
/**
* Crash-durable whole-file replacement for the bot home directory (design 1.5 "writeAtomic").
* Mirrors dsh's JSON backend publish protocol (`packages/storage/storage-json/src/atomic.ts:24-56`):
* same-directory temp `.<uuid>.tmp` opened `wx` (0o600) → write → fsync → rename → fsync the
* directory on POSIX; on any failure the temp file is removed and the error rethrown. dsh's
* exported `writeFileAtomic` (`@deepseek-ai/dsh-atomic-write`) is not a declared dependency and
* skips fsync, so the storage-json protocol is reproduced here.
*/
/** Durably replace `path` with `data`; the parent directory must exist. */
async function writeAtomicText(path, data) {
	const tmp = join(dirname(path), `.${randomUUID()}.tmp`);
	try {
		const handle = await open(tmp, "wx", 384);
		try {
			await handle.writeFile(data, "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		await rename(tmp, path);
		await fsyncDirectory(dirname(path));
	} catch (error) {
		await rm(tmp, { force: true });
		throw error;
	}
}
async function fsyncDirectory(path) {
	if (process.platform === "win32") return;
	const handle = await open(path, "r");
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}
export { botRoomsSpec, resolveDshHome, writeAtomicText };
