/**
 * The settings UI requires a Loader namespace matching the task. Forward dsh's live slot
 * unchanged when installed. Older hosts can still resolve this bundle row without that peer.
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
let entry
try {
  entry = require.resolve('@deepseek-ai/dsh-auxiliary-model/slot')
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND' && error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error
}
const slot = entry && require(entry)
export const name = slot?.name ?? 'bot-rooms-inactive-slot'
export const inject = slot?.inject ?? []
export const Config = slot?.Config
export const apply = slot?.apply ?? (() => {})
