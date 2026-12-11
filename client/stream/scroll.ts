/**
 * Scroll the stream to a post and flash it (prototype `goAsk`): the target of the items overview's
 * 「在消息流作答」 link. The post is looked up by its `data-bot-rooms-post` mark (an attribute scan,
 * so no selector escaping); the stream may still be rendering the room, so the lookup repeats on a
 * timer for a bounded number of rounds and reports `false` instead of waiting forever.
 */
const FLASH_MS = 1200
const ROUND_MS = 20
const MAX_ROUNDS = 50

export function findPostElement(postId: string): HTMLElement | undefined {
  for (const element of document.querySelectorAll<HTMLElement>('[data-bot-rooms-post]')) {
    if (element.getAttribute('data-bot-rooms-post') === postId) return element
  }
  return undefined
}

/** `true` when the post was found and scrolled to; `false` after `MAX_ROUNDS` without it. */
export async function scrollToPost(postId: string): Promise<boolean> {
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const target = findPostElement(postId)
    if (target !== undefined) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      target.classList.add('br-flash')
      setTimeout(() => { target.classList.remove('br-flash') }, FLASH_MS)
      return true
    }
    await new Promise<void>((resolve) => { setTimeout(resolve, ROUND_MS) })
  }
  return false
}
