/**
 * Naming prefixes shared by host and client (design A1.1 #1, ADR-11).
 * Tab ids use `dsh-bot-rooms:` per the product rules; the main panel id is the bare package name.
 */
export const PACKAGE_NAME = 'dsh-bot-rooms'

/** storage-domain name (design ADR-3; must match dsh UNIT_NAME_RE — Q5). */
export const STORAGE_DOMAIN = 'dsh-bot-rooms'

/** storage-domain `version`; fields are only ever added with zod `.default()` (ADR-3). */
export const STORAGE_DOMAIN_VERSION = 1

export const API_PREFIX = '/dsh-bot-rooms/api'
export const CLI_PREFIX = '/dsh-bot-rooms/cli'
export const TOOL_NAME_PREFIX = 'bot-rooms_'
export const LOG_PREFIX = 'bot-rooms.'

/** Better-sidebar tab ids (decision 3). */
export const TAB_ITEMS_ID = 'dsh-bot-rooms:items'
export const TAB_MEMBERS_ID = 'dsh-bot-rooms:members'
export const TAB_ITEMS_ORDER = 40
export const TAB_MEMBERS_ORDER = 41
/** Minimum better-sidebar service version the tabs registration accepts (design 3.3). */
export const BETTER_SIDEBAR_MIN_VERSION = '0.33.0'

/** Main panel: one keyed `main` slot plus a `sidebar.panellist` row of the same id (design 3.3). */
export const MAIN_PANEL_ID = 'bot-rooms'
export const MAIN_PANEL_ORDER = 20

/** Posts are chunked at 200 per storage record (design 1.4, I16). */
export const POSTS_PER_CHUNK = 200

/** First-screen and /state tail size (design 1.4). */
export const STATE_POSTS_TAIL = 200

/** Single ring buffer feeding every SSE connection cursor (design 4.4). */
export const EVENT_BUS_RING = 1024

/** Per-connection socket write buffer; a backpressure threshold only, never a resync condition (F20). */
export const SSE_WRITE_BUFFER = 256

/** Milliseconds between SSE keep-alive frames (design S0 verification signal). */
export const SSE_PING_INTERVAL_MS = 2_000
