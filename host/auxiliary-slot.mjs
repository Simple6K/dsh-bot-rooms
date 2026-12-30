/**
 * The settings UI requires a Loader namespace matching the task. Forward dsh's live slot
 * unchanged when installed. Older hosts can still resolve this bundle row without that peer.
 * Use async ESM `import()` rather than sync `require()` so concurrent Cordis plugin imports
 * never trip Node 24's `ERR_REQUIRE_ESM_RACE_CONDITION` on `@deepseek-ai/dsh-auxiliary-model/slot`.
 */
let slot
try {
  slot = await import('@deepseek-ai/dsh-auxiliary-model/slot')
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND' && error?.code !== 'MODULE_NOT_FOUND' && error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error
}
export const name = slot?.name ?? 'bot-rooms-inactive-slot'
export const inject = slot?.inject ?? []
export const Config = slot?.Config
export const apply = slot?.apply ?? (() => {})
