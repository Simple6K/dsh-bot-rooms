/**
 * Quantified constraints (design 1.3). Every queue bound, retry cap and size limit lives here so
 * host guards and client validators read one number.
 */
export const LIMITS = {
  roomsMax: 50,
  membersPerRoomMax: 10,
  botsMax: 30,
  postTextMax: 16_000,
  postBytesMax: 64 * 1024,
  catchUpMax: 24_000,
  catchUpWindow: 40,
  /** A quote's one-line preview, on the post and in the composer (code units). */
  quoteExcerptMax: 120,
  /** The quoted reply as a turn body repeats it, cut from the tail (code units). */
  quoteTextMax: 2_000,
  soulMax: 8_000,
  memoryDeltaMax: 4_000,
  skillsListMax: 2_000,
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
  summaryTimeoutMs: 8_000,
  summaryMaxTokens: 2048,
  summaryInputMaxBytes: 4096,
  itemTitleMax: 200,
  itemDescriptionMax: 20_000,
  itemTextMax: 8_000,
  askQuestionsMax: 5,
  askOptionsMax: 8,
  /** One `permission.allow` rule (e.g. `Bash(git:*)`) and the most rules one setting holds; the host guard and the wire schema read the same numbers. */
  permissionRuleMaxChars: 200,
  permissionAllowMax: 50,
  askOpenTimeoutMs: 30_000,
  /** ask card write retries, driven by the items pump (design 1.3, C10). */
  askWriteRetryDelaysMs: [5_000, 15_000, 45_000] as const,
  /**
   * Design 008 K1: the SILENCE budget of a delivered turn — no activity signal for this long (and no tool
   * call open) ends it `failed 'timeout'`. No longer a wall clock: the ceiling is `turnWallMaxMs`.
   */
  turnRunMaxMs: 2 * 3600_000,
  turnAttemptsMax: 3,
  /** Design 008 K2: the absolute ceiling of one delivery (per attempt, a human's pause excluded); `Config.turns.maxWallMs` overrides it. The session-capacity wait (design 003 #8, K11) is bounded by the same number. */
  turnWallMaxMs: 6 * 3600_000,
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
  workerRetireWaitMs: 10_000,
  memoryQueueMax: 16,
  memoryRetryDelaysMs: [1_000, 3_000, 9_000] as const,
  mailRetryMax: 5,
  mailBackoffMs: [30_000, 60_000, 120_000] as const,
  itemsPumpBatchMax: 50,
  storageRetryDelaysMs: [100, 300, 900] as const,
  /** F3 / F4: retries of a retryable backend open (also what a startup replay waits between tries). */
  backendOpenRetryDelaysMs: [2_000, 6_000] as const,
  /** F17: startup replays in flight at once (design 5.2). The replay's own retry delays are `backendOpenRetryDelaysMs`. */
  replayConcurrencyMax: 8,
  progressCoalesceMs: 1_000,
  sinkStatusErrorMaxPerMinute: 5,
  commandsEvictCount: 1_000,
  commandsEvictMs: 24 * 3600_000,
  sseReconnectMax: 50,
  sseReconnectMinMs: 1_000,
  sseReconnectMaxMs: 30_000,
  retryAbsoluteMax: 5,
} as const

export type Limits = typeof LIMITS
