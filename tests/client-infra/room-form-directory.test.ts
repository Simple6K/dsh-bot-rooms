/**
 * #5: the new-room form takes the room's working directory at creation (typed or picked with dsh's directory picker,
 * the one 「设置」 uses) and sends it on `room.create`'s existing `defaultWorkingDir`. Source pins — the form needs
 * `window`; the real click-through is on a real client (`VERIFICATION.md`「#5」).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { CommandDtoSchema } from '../../shared/protocol/commands.ts'
import { DICTIONARY, type BotRoomsLocaleKey } from '../../client/locale.ts'

const forms = readFileSync(new URL('../../client/panel/CreateForms.tsx', import.meta.url), 'utf8')
const shell = readFileSync(new URL('../../client/shell/Shell.tsx', import.meta.url), 'utf8')
const roomFormStart = forms.indexOf('export function NewRoomForm')
const nextExport = forms.indexOf('\nexport ', roomFormStart + 1)
const roomForm = forms.slice(roomFormStart, nextExport > 0 ? nextExport : undefined)

test('#5: the wire already carries it — room.create takes an optional defaultWorkingDir and nothing else changed', () => {
  const base = { commandId: 'cmd-00001', type: 'room.create', name: 'r' }
  assert.equal(CommandDtoSchema.safeParse(base).success, true, 'absent stays valid (no directory chosen)')
  assert.equal(CommandDtoSchema.safeParse({ ...base, defaultWorkingDir: '/repos/alpha' }).success, true)
  assert.equal(CommandDtoSchema.safeParse({ ...base, defaultWorkingDir: '' }).success, true, 'an empty string is a value on the wire; the form does not send one')
})

test('#5: the form has the field, the picker is dsh\'s own and only when the host offers it, the value rides room.create only when set, and the shell passes ctx down', () => {
  assert.match(roomForm, /readonly ctx\?: Pick<Context, 'get'> \| undefined/u, 'the form takes the host context for the picker')
  assert.match(roomForm, /const canPick = props\.ctx !== undefined && hasDirectoryPicker\(props\.ctx\)/u)
  assert.match(roomForm, /const picked = await pickDirectory\(props\.ctx\)/u, 'dsh\'s directory picker, the one 「设置」 uses')
  assert.match(roomForm, /notify\(props\.t\('toast\.pickDirectoryFailed'\), 'error'\)/u)
  assert.match(roomForm, /data-bot-rooms-room-directory=""[\s\S]*?<input className="br-input" value=\{workingDir\}/u, 'a typed path lands in the input')
  assert.match(roomForm, /\{canPick \? <button[\s\S]*?data-bot-rooms-pick-directory=""[\s\S]*?\{props\.t\('settings\.pickDirectory'\)\}<\/button> : null\}/u, 'no picker service → no button')
  assert.match(roomForm, /\.\.\.\(workingDir\.trim\(\) === '' \? \{\} : \{ defaultWorkingDir: workingDir\.trim\(\) \}\)/u, 'sent only when set, trimmed')
  assert.match(roomForm, /setWorkingDir\(''\)/u, 'reset after a created room')
  assert.match(shell, /<NewRoomForm t=\{props\.t\} ctx=\{props\.ctx\} \/>/u)
  assert.match(shell, /<LeftRail\n\s+t=\{props\.t\}\n\s+ctx=\{props\.ctx\}\n/u, 'the rail forwards the context')
  for (const key of ['form.workingDir', 'settings.pickDirectory', 'toast.pickDirectoryFailed'] as const satisfies readonly BotRoomsLocaleKey[]) {
    assert.equal(typeof DICTIONARY.zh[key], 'string', key)
    assert.equal(typeof DICTIONARY.en[key], 'string', key)
  }
  assert.equal(DICTIONARY.zh['form.workingDir'], '工作目录（可选；成员 bot 在这里干活）')
})
