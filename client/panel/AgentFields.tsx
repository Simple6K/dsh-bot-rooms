/**
 * The backend selector of a bot (decision 4 「bot 只绑 agent」 — never a model): the built-in dsh
 * agent loop, or an external CLI agent over ACP (`cli-acp`: a start command plus one argument per
 * line). Controlled: the create form and the editor own the draft (`agentDraft.ts`), this only
 * edits it. Before this the `cli-acp` kind was reachable through a bare `POST /cmd` only.
 */
import type { ReactNode } from 'react'
import type { BotRoomsTranslate } from '../locale.ts'
import { agentRefOf, BUILTIN_AGENT, type AgentDraft } from './agentDraft.ts'

export function AgentFields(props: { readonly draft: AgentDraft; readonly onChange: (next: AgentDraft) => void; readonly t: BotRoomsTranslate }): ReactNode {
  const { draft } = props
  return (
    <div className="br-agent" data-bot-rooms-agent={draft.kind}>
      <div className="br-form__label">{props.t('editor.backend')}</div>
      <select
        className="br-input br-input--sm"
        value={draft.kind}
        data-bot-rooms-agent-kind=""
        onChange={(event) => { props.onChange(event.target.value === 'cli-acp' ? { kind: 'cli-acp', command: draft.command, argsText: draft.argsText } : BUILTIN_AGENT) }}
      >
        <option value="dsh-agent">{props.t('editor.backend.dsh-agent')}</option>
        <option value="cli-acp">{props.t('editor.backend.cli-acp')}</option>
      </select>
      {draft.kind === 'cli-acp' ? (
        <>
          <input
            className="br-input br-input--sm"
            value={draft.command}
            placeholder={props.t('editor.command')}
            data-bot-rooms-agent-command=""
            onChange={(event) => { props.onChange({ ...draft, command: event.target.value }) }}
          />
          <textarea
            className="br-input br-input--sm"
            rows={2}
            value={draft.argsText}
            placeholder={props.t('editor.args')}
            onChange={(event) => { props.onChange({ ...draft, argsText: event.target.value }) }}
          />
          {agentRefOf(draft) === undefined ? <div className="br-hint br-hint--warn" data-bot-rooms-agent-reason="command">{props.t('editor.needCommand')}</div> : null}
        </>
      ) : null}
    </div>
  )
}
