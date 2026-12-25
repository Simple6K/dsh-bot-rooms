/**
 * Error codes crossing the Facade / HTTP boundary (design 3.4 failure semantics, A5).
 * Facade methods throw `BotRoomsError`; host/api maps the code to an HTTP status and `{code}` body.
 */
export const ERROR_CODES = [
  // Mentions / posting
  'MentionInvalid',
  'MentionAmbiguous',
  'TextTooLong',
  'HistoryUnreadable',
  'GlobalTurnQueueFull',
  'RoomQueueFull',
  // Rooms / members
  'RoomNotFound',
  'RoomFull',
  'TooManyRooms',
  'NotMember',
  'RoomNameTaken',
  // Bots
  'BotNotFound',
  'NameTaken',
  'TooManyBots',
  'BotInRoom',
  // Posts / cards
  'PostNotFound',
  'PostTooLarge',
  'InvalidCardTransition',
  // Turns / handoff
  'TurnNotFound',
  'InternalError',
  'NotAddressee',
  'AlreadyAnswered',
  // Approvals
  'UnknownApproval',
  'AlreadyResolved',
  'DuplicateApproval',
  'AlreadyDecided',
  // Turn question cards (S2)
  'UnknownQuestion',
  // Items
  'ItemNotFound',
  'ItemClosed',
  'NotOwner',
  'ItemHasOpenWork',
  'AskClosed',
  // Dispatch / workers
  'UnknownDispatch',
  'AlreadyReported',
  'InvalidOutcome',
  'TooManyWorkers',
  /** Design 010 D5: the follow-up lineage already has `workers.followUpRoundsMax` rounds; start a new task. */
  'FollowUpLimit',
  'NotYourRepo',
  'NoDefaultWorkingDir',
  'WorktreeFailed',
  // Bots / memory / home
  'MemoryWriteFailed',
  'SoulTooLong',
  'BackendUnavailable',
  // Transport / infrastructure
  'badToken',
  'unauthorized',
  'storageUnavailable',
  'invalidRequest',
  'internal',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

/** HTTP status per code; anything not listed is a 400 (design 3.4 `host/api` HTTP row). */
const STATUS: Partial<Record<ErrorCode, number>> = {
  badToken: 401,
  unauthorized: 401,
  RoomNotFound: 404,
  PostNotFound: 404,
  BotNotFound: 404,
  TurnNotFound: 404,
  ItemNotFound: 404,
  UnknownDispatch: 404,
  UnknownApproval: 404,
  UnknownQuestion: 404,
  TextTooLong: 413,
  PostTooLarge: 413,
  SoulTooLong: 413,
  RoomQueueFull: 429,
  GlobalTurnQueueFull: 429,
  TooManyWorkers: 429,
  FollowUpLimit: 429,
  NameTaken: 409,
  RoomNameTaken: 409,
  BotInRoom: 409,
  TooManyRooms: 429,
  TooManyBots: 429,
  AlreadyResolved: 409,
  AlreadyDecided: 409,
  DuplicateApproval: 409,
  AlreadyAnswered: 409,
  AlreadyReported: 409,
  ItemClosed: 409,
  ItemHasOpenWork: 409,
  AskClosed: 409,
  InvalidCardTransition: 409,
  storageUnavailable: 503,
  BackendUnavailable: 503,
  internal: 500,
  InternalError: 500,
}

export function httpStatusOf(code: ErrorCode): number {
  return STATUS[code] ?? 400
}

/** Error body carried by every non-2xx API response: `{code, message?}`. */
export interface ErrorBody {
  readonly code: ErrorCode
  readonly message?: string | undefined
}

export function errorBody(code: ErrorCode, message?: string): ErrorBody {
  return message === undefined ? { code } : { code, message }
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value)
}

/** The only error type Facade implementations throw; `code` selects the HTTP status and client toast. */
export class BotRoomsError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, message?: string) {
    super(message === undefined ? code : `${code}: ${message}`)
    this.name = 'BotRoomsError'
    this.code = code
  }
}
