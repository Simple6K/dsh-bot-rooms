/**
 * The backend selector of a bot (decision 4 「bot 只绑 agent」 — never a model): one option per agent
 * kind (`AGENT_KIND_LIST`), in a fixed order — the built-in dsh agent loop, Codex, Claude Code, CCB Dev,
 * an ACP CLI. An external kind shows a start command (pre-filled with that kind's default by
 * `agentDraftOfKind`) plus one argument per line. Controlled: the create form and the editor own the
 * draft (`agentDraft.ts`), this only edits it.
 */
import type { ReactNode } from 'react'
import type { BotRoomsTranslate } from '../locale.ts'
import { ANTIGRAVITY_REFUSED_FLAGS, CLAUDE_STREAM_JSON_REFUSED_FLAGS } from '../../shared/protocol/enums.ts'
import { agentDraftOfKind, agentRefOf, AGENT_KIND_LIST, CHATGPT_MAC_CODEX, isAgentKind, isExternalAgentKind, type AgentDraft } from './agentDraft.ts'

export function AgentFields(props: { readonly draft: AgentDraft; readonly onChange: (next: AgentDraft) => void; readonly t: BotRoomsTranslate }): ReactNode {
  const { draft } = props
  return (
    <div className="br-agent" data-bot-rooms-agent={draft.kind}>
      <div className="br-form__label">{props.t('editor.backend')}</div>
      <select
        className="br-input br-input--sm"
        value={draft.kind}
        data-bot-rooms-agent-kind=""
        onChange={(event) => {
          // Only a listed kind is accepted; anything else leaves the draft as it is.
          if (isAgentKind(event.target.value)) props.onChange(agentDraftOfKind(event.target.value, draft))
        }}
      >
        {AGENT_KIND_LIST.map((kind) => <option key={kind} value={kind} data-bot-rooms-agent-option={kind}>{props.t(`editor.backend.${kind}`)}</option>)}
      </select>
      {/* One description per kind, shown for the selection: the two Claude Code kinds read apart here. */}
      <div className="br-dim" data-bot-rooms-agent-hint={draft.kind}>{props.t(`editor.backendHint.${draft.kind}`)}</div>
      {isExternalAgentKind(draft.kind) ? (
        <>
          <input
            className="br-input br-input--sm"
            value={draft.command}
            placeholder={props.t('editor.command')}
            data-bot-rooms-agent-command=""
            onChange={(event) => { props.onChange({ ...draft, command: event.target.value }) }}
          />
          {draft.kind === 'codex' ? (
            <button type="button" className="br-btn br-btn--sm" onClick={() => props.onChange({
              ...draft, command: CHATGPT_MAC_CODEX,
            })}>{props.t('editor.codexMac')}</button>
          ) : null}
          <textarea
            className="br-input br-input--sm"
            rows={2}
            value={draft.argsText}
            placeholder={props.t('editor.args')}
            onChange={(event) => { props.onChange({ ...draft, argsText: event.target.value }) }}
          />
          {/* S6 / 016: the host refuses these at save time; saying so here spares a person the error. */}
          {draft.kind === 'claude-code' || draft.kind === 'ccb-dev' ? (
            <div className="br-dim br-agent__args-hint" data-bot-rooms-agent-args-hint={draft.kind}>{props.t('editor.argsRefused', { flags: CLAUDE_STREAM_JSON_REFUSED_FLAGS.join(', ') })}</div>
          ) : draft.kind === 'antigravity' ? (
            <div className="br-dim br-agent__args-hint" data-bot-rooms-agent-args-hint={draft.kind}>{props.t('editor.antigravityArgsRefused', { flags: ANTIGRAVITY_REFUSED_FLAGS.join(', ') })}</div>
          ) : null}
          {agentRefOf(draft) === undefined ? <div className="br-hint br-hint--warn" data-bot-rooms-agent-reason="command">{props.t('editor.needCommand')}</div> : null}
        </>
      ) : null}
    </div>
  )
}
