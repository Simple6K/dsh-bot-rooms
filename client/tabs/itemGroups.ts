import type { ItemDto, ItemLinkDto, PostDto } from '../../shared/protocol/dto.ts'
import { ITEM_OPEN_STATUSES } from '../../shared/protocol/enums.ts'

export interface ItemGroup {
  readonly sourcePostId: string | undefined
  readonly seq: number | undefined
  readonly items: readonly ItemDto[]
}

export interface ItemTreeNode {
  readonly item: ItemDto
  readonly depth: number
  readonly fromBotId: string | undefined
  readonly sameTitleAsParent: boolean
}

export interface GroupSummary {
  readonly title: string
  readonly done: number
  readonly canceled: number
  readonly total: number
  readonly allClosed: boolean
}

export interface JumpTarget {
  readonly postId: string
  readonly seq: number | undefined
  readonly kind: 'reply' | 'source' | 'targetReply' | 'notice' | 'sourceReply' | 'dispatch'
}

export function groupItemsBySource(items: readonly ItemDto[], posts: readonly Pick<PostDto, 'id' | 'seq'>[]): ItemGroup[] {
  const seqs = new Map(posts.map(p => [p.id, p.seq]))
  const byPost = new Map<string, ItemDto[]>()
  const manual: ItemGroup[] = []
  for (const item of items) {
    const id = item.sourcePostId
    if (id === undefined) manual.push({ sourcePostId: undefined, seq: undefined, items: [item] })
    else {
      const group = byPost.get(id) ?? []
      group.push(item)
      byPost.set(id, group)
    }
  }
  manual.sort((a, b) => b.items[0]!.updatedAt - a.items[0]!.updatedAt)
  const groups = [...byPost].map(([sourcePostId, items]) => ({ sourcePostId, seq: seqs.get(sourcePostId), items }))
  return [...groups.sort((a, b) => (b.seq ?? -1) - (a.seq ?? -1)), ...manual]
}

const counts = new WeakMap<readonly ItemDto[], ReadonlyMap<string, number>>()
export function itemCountIndexByPost(items: readonly ItemDto[]): ReadonlyMap<string, number> {
  const cached = counts.get(items)
  if (cached) return cached
  const index = new Map<string, number>()
  for (const { sourcePostId: id } of items) {
    if (id !== undefined) index.set(id, (index.get(id) ?? 0) + 1)
  }
  counts.set(items, index)
  return index
}

export function cancelActionOf(item: ItemDto) {
  if (item.sourcePostId === undefined || !ITEM_OPEN_STATUSES.some(status => status === item.status)) return undefined
  return { type: 'item.transition', itemId: item.id, to: 'canceled' } as const
}

function stripMentionPrefix(title: string, ownerName?: string): string {
  let text = title.trim()
  if (ownerName && ownerName.trim().length > 0) {
    const escaped = ownerName.trim().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    text = text.replace(new RegExp(`^(?:@${escaped}[\\s,，:：、]+)+`, 'iu'), '')
  }
  return text.trim() || title.trim()
}

function normalizeTitle(title: string, ownerName?: string): string {
  return stripMentionPrefix(title, ownerName).replace(/\s+/gu, ' ').toLowerCase()
}

function handoffParentBotOf(item: ItemDto): string | undefined {
  const made = item.events[0]
  if (made?.kind !== 'made' || made.actor.kind !== 'bot' || !made.actor.botId || made.actor.botId === item.ownerId) return undefined
  return made.actor.botId
}

/** Build a cycle-safe DFS progression tree inside a `sourcePostId` group using `made.actor.botId`. */
export function buildGroupTree(items: readonly ItemDto[]): readonly ItemTreeNode[] {
  const sorted = [...items].sort((a, b) => a.number - b.number)
  const byOwner = new Map<string, ItemDto>()
  for (const item of sorted) if (!byOwner.has(item.ownerId)) byOwner.set(item.ownerId, item)

  const childrenOf = new Map<string, ItemDto[]>()
  const roots: ItemDto[] = []
  const parentOf = new Map<string, ItemDto>()
  for (const item of sorted) {
    const fromBotId = handoffParentBotOf(item)
    const parent = fromBotId === undefined ? undefined : byOwner.get(fromBotId)
    if (parent && parent.id !== item.id) {
      parentOf.set(item.id, parent)
      const list = childrenOf.get(parent.id) ?? []
      list.push(item)
      childrenOf.set(parent.id, list)
    } else {
      roots.push(item)
    }
  }

  const out: ItemTreeNode[] = []
  const visited = new Set<string>()
  const visit = (item: ItemDto, depth: number, parent?: ItemDto) => {
    if (visited.has(item.id)) return
    visited.add(item.id)
    const fromBotId = handoffParentBotOf(item)
    const sameTitleAsParent = parent !== undefined
      && normalizeTitle(item.title, item.ownerName) === normalizeTitle(parent.title, parent.ownerName)
    out.push({ item, depth, fromBotId, sameTitleAsParent })
    for (const child of childrenOf.get(item.id) ?? []) visit(child, depth + 1, item)
  }
  for (const root of roots) visit(root, 0)
  // Any disconnected cycle falls back to depth 0 in number order.
  for (const item of sorted) if (!visited.has(item.id)) visit(item, 0, parentOf.get(item.id))
  return out
}

export function groupSummaryOf(group: ItemGroup): GroupSummary {
  const tree = buildGroupTree(group.items)
  const roots = tree.filter(n => n.depth === 0).map(n => n.item)
  const lead = roots.find(i => i.titleSource === 'model') ?? roots[0] ?? group.items[0]
  const title = lead ? stripMentionPrefix(lead.title, lead.ownerName) : ''
  const done = group.items.filter(i => i.status === 'done').length
  const canceled = group.items.filter(i => i.status === 'canceled').length
  const total = group.items.length
  const allClosed = total > 0 && done + canceled === total
  return { title, done, canceled, total, allClosed }
}

/** Resolve the most useful stream message to jump to for an item: its owner's latest reply post, else `sourcePostId`. */
export function resolveItemJump(
  item: ItemDto,
  posts: readonly Pick<PostDto, 'id' | 'seq' | 'kind' | 'author' | 'turnOpId'>[],
): JumpTarget | undefined {
  const ops: string[] = []
  for (let i = item.events.length - 1; i >= 0; i -= 1) {
    const op = item.events[i]?.data?.turnOpId
    if (typeof op === 'string' && !ops.includes(op)) ops.push(op)
  }
  if (item.sourcePostId !== undefined && handoffParentBotOf(item) === undefined) {
    const rootOp = `turn:${item.sourcePostId}:${item.ownerId}`
    if (!ops.includes(rootOp)) ops.push(rootOp)
  }
  for (const op of ops) {
    const reply = posts.find(p => p.turnOpId === op && p.kind === 'message' && p.author.kind === 'bot' && p.author.botId === item.ownerId)
    if (reply) return { postId: reply.id, seq: reply.seq, kind: 'reply' }
  }
  if (item.sourcePostId !== undefined) {
    const src = posts.find(p => p.id === item.sourcePostId)
    return { postId: item.sourcePostId, seq: src?.seq, kind: 'source' }
  }
  return undefined
}

/** Resolve the stream post for a hand-off link chip: target reply → system hand-off notice → asker's reply. */
export function resolveHandoffJump(
  link: Extract<ItemLinkDto, { type: 'handoff' }>,
  posts: readonly Pick<PostDto, 'id' | 'seq' | 'kind' | 'author' | 'turnOpId'>[],
): JumpTarget | undefined {
  const targetOp = `turn:mail:${link.ref}`
  const targetReply = posts.find(p => p.turnOpId === targetOp && p.kind === 'message' && p.author.kind === 'bot')
  if (targetReply) return { postId: targetReply.id, seq: targetReply.seq, kind: 'targetReply' }
  const notice = posts.find(p => p.turnOpId === targetOp && p.kind === 'system')
  if (notice) return { postId: notice.id, seq: notice.seq, kind: 'notice' }
  const suffix = `:${link.toBotId}`
  if (link.ref.endsWith(suffix)) {
    const srcOp = link.ref.slice(0, -suffix.length)
    const srcReply = posts.find(p => p.turnOpId === srcOp && p.kind === 'message')
    if (srcReply) return { postId: srcReply.id, seq: srcReply.seq, kind: 'sourceReply' }
  }
  return undefined
}

/** Resolve the worker progress card post for a dispatch link chip. */
export function resolveDispatchJump(
  dispatchId: string,
  posts: readonly Pick<PostDto, 'id' | 'seq' | 'dispatchId'>[],
): JumpTarget | undefined {
  const card = posts.find(p => p.dispatchId === dispatchId)
  return card ? { postId: card.id, seq: card.seq, kind: 'dispatch' } : undefined
}
