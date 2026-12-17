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
  handoffDepthMax: 3,
  workersPerBotMax: 3,
  workersGlobalMax: 8,
  /**
   * Design 003 R0: sessions (one per bot per room) open at once, plugin-wide; past it the least recently
   * used idle one is closed (it resumes from its stored id next time), and a turn waits only while every
   * session is busy. The plugin config `sessions.maxOpen` overrides it; 0 there = no limit.
   */
  sessionsOpenMax: 10,
  itemsMax: 500,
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
  turnRunMaxMs: 30 * 60_000,
  turnAttemptsMax: 3,
  workerRunMaxMs: 2 * 3600_000,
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
