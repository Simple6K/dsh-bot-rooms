import type { ItemDto, PostDto } from '../../shared/protocol/dto.ts'
import { ITEM_OPEN_STATUSES } from '../../shared/protocol/enums.ts'

export interface ItemGroup {
  readonly sourcePostId: string | undefined
  readonly seq: number | undefined
  readonly items: readonly ItemDto[]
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
