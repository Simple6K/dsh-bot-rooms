/**
 * The one domain declaration (design ADR-3: storage-domain, per-record layout, version 1, ten tables).
 * `name` must match dsh `UNIT_NAME_RE` = /^[a-z][a-z0-9_]*$/ (`packages/storage/storage/src/backend.ts:10`),
 * so the package name `dsh-bot-rooms` becomes `dsh_bot_rooms` (closes design Q5).
 */
import { STORAGE_DOMAIN, STORAGE_DOMAIN_VERSION } from '../../shared/protocol/constants.ts'
import { defineStorageDomain, storageTable } from './kv-adapter.ts'
import {
  AllowlistRecordSchema, BackendRecordSchema, BotRecordSchema, CommandRecordSchema, DispatchRecordSchema,
  ItemRecordSchema, MailRecordSchema, PostChunkRecordSchema, RoomRecordSchema, TurnRecordSchema,
} from './records.ts'
import type {
  AllowlistRecord, BackendRecord, BotRecord, CommandRecord, DispatchRecord, ItemRecord, MailRecord,
  PostChunkRecord, RoomRecord, TurnRecord,
} from './records.ts'

export const STORAGE_DOMAIN_NAME = STORAGE_DOMAIN.replaceAll('-', '_')

export const STORAGE_TABLES = [
  'bots', 'commands', 'rooms', 'posts', 'turns', 'mails', 'items', 'dispatches', 'allowlist', 'backends',
] as const
export type StorageTableName = (typeof STORAGE_TABLES)[number]

export const botRoomsSpec = defineStorageDomain({
  name: STORAGE_DOMAIN_NAME,
  version: STORAGE_DOMAIN_VERSION,
  /** One document per record: a post chunk (≈ 100 KB) or a turn never rewrites the rest of the unit. */
  layout: 'per-record',
  tables: {
    bots: storageTable<string, BotRecord>(BotRecordSchema),
    commands: storageTable<string, CommandRecord>(CommandRecordSchema),
    rooms: storageTable<string, RoomRecord>(RoomRecordSchema),
    posts: storageTable<string, PostChunkRecord>(PostChunkRecordSchema),
    turns: storageTable<string, TurnRecord>(TurnRecordSchema),
    mails: storageTable<string, MailRecord>(MailRecordSchema),
    items: storageTable<string, ItemRecord>(ItemRecordSchema),
    dispatches: storageTable<string, DispatchRecord>(DispatchRecordSchema),
    allowlist: storageTable<string, AllowlistRecord>(AllowlistRecordSchema),
    backends: storageTable<string, BackendRecord>(BackendRecordSchema),
  },
})

export type BotRoomsSpec = typeof botRoomsSpec
