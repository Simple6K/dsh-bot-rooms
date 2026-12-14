# ccb-dev：权限模式与「向人提问」通道（2026-12-12 实测）

> 本机：`ccb-dev` = zsh 包装 → `bun ~/Desktop/claude-code/scripts/dev.ts`（Claude Code 2.7.1 源码模式，`CLAUDE_CONFIG_DIR=~/.ccb-dev`）。
> 探测方式：`-p --output-format stream-json --verbose --input-format stream-json`，stdin 写一条 user message。以下均为实际输出，未含任何凭据。

## 1. 权限模式

- flag：`--permission-mode <mode>`，可选 `acceptEdits | bypassPermissions | default | dontAsk | plan | auto`。
- 不传时 `system/init` 报 `permissionMode=default`。
- **决定：不传，保持 default。**

## 2. 「向人提问」（AskUserQuestion）——三种情况

| 情况 | 实测结果 |
|---|---|
| A. 不加任何 flag | 工具存在（init 的 tools 含 `AskUserQuestion`），模型**会调用**；但问题无处可去，`tool_result` 为 `is_error=true`、内容 `<error>Answer questions?</error>`。模型回复「问题没有拿到答案」。stdout 上**没有** `control_request`。 |
| B. `--permission-prompt-tool stdio` | flag 被接受，但行为与 A 相同（无 control_request，模型答 `NO_CHANNEL`）。 |
| C. `--mcp-config <json>` + `--permission-prompt-tool mcp__<server>__<tool>` | **可用**。我们的 MCP 工具收到请求，应答后模型继续。 |

C 的注意事项：flag 的值必须是 MCP 工具**全名**；写短名会报
`Error: MCP tool <name> (passed via --permission-prompt-tool) not found. Available MCP tools: mcp__bot_rooms_prompt__bot_rooms_prompt`。

## 3. 情况 C 的协议（照此实现）

`--mcp-config` 指向的 JSON：

```json
{"mcpServers":{"bot_rooms_prompt":{"type":"stdio","command":"<node>","args":["<server.mjs>"],"env":{…}}}}
```

MCP server 只需实现标准 stdio JSON-RPC 的三步：`initialize` → `notifications/initialized`（不回）→ `tools/list` → `tools/call`。
`tools/list` 返回一个工具（例：`bot_rooms_prompt`，inputSchema `{ tool_name: string, input: object }`）。

ccb-dev 调用 `tools/call` 时，`params.arguments` 的**实测形状**：

```json
{
  "tool_name": "AskUserQuestion",
  "input": {
    "questions": [
      {
        "question": "Red or blue?",
        "header": "Color pick",
        "options": [
          { "label": "Red", "description": "The warm option" },
          { "label": "Blue", "description": "The cool option" }
        ],
        "multiSelect": false
      }
    ]
  },
  "tool_use_id": "call_3e69c5321bd94362a889f288"
}
```

应答（`tools/call` 的 result，文本内容是一段 JSON）：

```json
{ "behavior": "allow", "updatedInput": { "...input 原样": "…", "answers": { "Red or blue?": "Red" } } }
```

- `answers` 的 key = 问题原文，value = 所选选项的 `label`（实测有效）。
- 应答后 ccb-dev 侧的 `tool_result` 为：`User has answered your questions: "Red or blue?"="Red". …`，模型据此继续（实测回复 `You picked red.`）。
- 拒绝：`{ "behavior": "deny", "message": "…" }`（本轮未对 AskUserQuestion 实测拒绝分支；对其它权限请求的形状按同名字段推断，**标为推断**）。

## 4. 对产品的影响

- 「向人提问」在非交互模式下**开箱不可用**，必须由我们提供通道（情况 C）。这与 Orca 的做法同源（Orca 经 SDK 的 control request 做同一件事）。
- 通道不改权限模式、不增减工具，只是让问题有地方落地：问题 → 房间里的提问卡 → 人点选 → 应答写回。
- 同一通道也会承载其它权限请求（`tool_name` 为别的工具名）：可以选择转成审批卡，或按 default 的行为直接拒绝。
- 每个子进程一个 MCP server 实例；`--mcp-config` 的 JSON 文件含 env（本地 token），须 0600、随子进程生命周期清理，不得进日志。

## 5. 实现后的真机结果（2026-12-12，隔离 profile `bot-rooms`、真实 ccb-dev 2.7.1、S2）

通道：`--mcp-config <0600 私有文件> --permission-prompt-tool mcp__bot_rooms_prompt__bot_rooms_prompt`，MCP 服务为随包 `prompt-server.mjs`，回调 `POST /dsh-bot-rooms/cli/prompt`（子进程自己的 token）。以下均经 `/api/cmd` 与浏览器实际操作得到，日志与系统帖里没有出现任何 token（启动日志 grep 为 0），回合结束后临时目录里没有残留的 mcp-config。

| 场景 | 结果 |
|---|---|
| 「用 AskUserQuestion 问我 Red or blue」 | 房间出现提问卡（author = bot，挂在本回合上，`title` = header `Color`，选项带 description）；API 应答 `answers:['Red'], choices:[['Red']]` → 卡 `answered`；模型回复 `PICKED Red` |
| 两题（第二题 multiSelect） | 卡上两个 header 小标签、多选为 checkbox；浏览器点 Red + Auth + Billing 后提交；模型回复 `GOT Red, Auth, Billing`（CLI 收到的 answers 值为 `"Auth, Billing"`） |
| 「用 Write 工具写一个文件」 | 出现审批卡（`toolName: Write`，`reason: file_path: …`）；API `approval.decide allow` → 卡 `allowed`，文件真的写出；模型回复 `WROTE` |
| 提问卡点「拒绝回答」 | 卡 `cancelled`；模型收到 deny，回复 `NOANSWER` |
| 「用 Bash 跑 echo」 | default 模式下 CLI 自己放行，没有卡（符合预期：只有 CLI 判为 ask 的才进房间） |

截图：`verification/s2-question-card-open.png`、`s2-question-card-answered.png`、`s2-question-card-dismissed.png`、`s2-approval-and-dismissed-question.png`。

## 6. S3 真实 CLI 测试（2026-12-12，`tests/real/`，直接调后端、不经 dsh）

每例用 `/tmp` 下一个新的空目录作 cwd，每回合 ≤ 110 s；任何 ≥ 32 位的 base64 / hex 串在进失败消息前替换成 `[token]`。

| 用例 | 结果（真实 ccb-dev 2.7.1） |
|---|---|
| ① 首轮 `Reply with exactly: PONG` | 回复 `"PONG"`；`onSession` 恰好一次，id 为 UUID；`backend.result {subtype:'success', isError:false, numTurns:1}` |
| ② 同一 bot 第二轮 `What did I just ask you?` | 第二个子进程 argv 含 `--resume <①的 id>`；回复 `You asked me to reply with exactly "PONG".`；`onSession` 不再被调（init 的 id 未变） |
| ③ SOUL `You always end replies with the word MARLO.` | SOUL 位于 `--append-system-prompt` 头部；回复 `"Hi everyone — I'm Marlo, … in this room.\n\nMARLO"`。另一轮试跑答成 `"Hello from Marlo — happy to be in the room."`（模型把 Marlo 当名字、没把 MARLO 放句尾）——真实模型服从人设是高概率而非确定，用例对最后一个词断言、最多 3 个有界回合 |
| ④ 「用 AskUserQuestion 问我 red or blue」 | `sink.onQuestion` 收到 1 个问题、options 为 `Red` / `Blue`、`toolName: 'AskUserQuestion'`；`prompt` 动词在真 loopback socket 上收到请求；sink 选第一项 → 最终回复 `"I picked Red"` |

ws acp（`tests/real/ws-acp.test.ts`）：`initialize` / `session/new` / `session/load` / `session/resume` 都成立；回合在本机跑不了——未登录时 ws 对 `authenticate`（ACP 1.4：无 `type` 的 authMethods 即 agent 方法）回 `-32603 "Authentication not implemented"`，且 MIDEA 构建要从内网取模型白名单。两条都 `skip` 并印原因，详见 `DECISIONS.md` S3-6。

## 7. 权限设置 flag（实测，2026-12-12）

目的：给「权限设置」`{ mode?, allow? }`（`shared/protocol/permission.ts`）确定真实的 flag 写法与各 mode 的语义。本机 `ccb-dev` = Claude Code 2.7.1（源码 `~/Desktop/claude-code`，`2b7408ab`），`--help` 取自真实输出；源码行号指向该检出。**真实调用 3 次**（上限 3 次），每次一个极短提示、`-p --output-format stream-json --verbose`、`/tmp/ccb-probe/c<N>` 下的空目录、≤ 150 s；下表只有解析后的字段（init 的 `permissionMode`、`tool_use` 的工具名、`result.permission_denials`、文件是否落盘），没有凭据。标「源码」的条目是读源码得到的，标「推断」的条目既没跑也没有逐行追到。

### 7.1 `--permission-mode`

- `--help` 原文：`--permission-mode <mode>  Permission mode to use for the session (choices: "acceptEdits", "bypassPermissions", "default", "dontAsk", "plan", "auto")`——与 §1 一致；协议枚举 `AGENT_PERMISSION_MODES` 照此写。
- **`bypassPermissions` 不需要同时给 `--allow-dangerously-skip-permissions`**（实测）：

| 调用 | flag | 结果 |
|---|---|---|
| ① | `--permission-mode bypassPermissions` | init `permissionMode=bypassPermissions`；`Write` 直接执行；stdout 上没有 `control_request`；`permission_denials: []`；`a.txt` 落盘 |
| ② | ① + `--allow-dangerously-skip-permissions` | 与 ① 完全相同 |

- 原因（源码）：`initialPermissionModeFromCLI`（`src/utils/permissions/permissionSetup.ts:689-811`）把 CLI 的 `--permission-mode` 直接放进候选并取第一个合法值；`initializeToolPermissionContext`（`:872-931`）里 `isBypassPermissionsModeAvailable = true`，根本不读 `allowDangerouslySkipPermissions`。那个 flag 只影响交互态「把 bypass 作为可选项」与 root 检查（`src/setup.ts:401-404`、`src/interactiveHelpers.tsx:265`）。它仍可能被用户自己的 settings `permissions.disableBypassPermissionsMode: 'disable'` 或服务端开关压回 `default`（源码 `:778-791`，未实测）——即「下发 bypass」不保证一定生效，但不会报错。
- SDK 的参数说明写着「`bypassPermissions` … (requires allowDangerouslySkipPermissions)」（`src/entrypoints/sdk/coreSchemas.ts:351`），那是 SDK 入口的 `canUseTool` 约定；对 CLI 旗标，2.7.1 的实际行为是上表的 ①（不需要）。
- **结论：后端只下发 `--permission-mode <mode>`；永不下发 `--dangerously-skip-permissions` / `--allow-dangerously-skip-permissions`**（这两个仍在 `CLAUDE_STREAM_JSON_REFUSED_FLAGS` 里，手写进启动参数照样被拒）。

### 7.2 `--allowedTools`

- `--help` 原文：`--allowedTools, --allowed-tools <tools...>  Comma or space-separated list of tool names to allow (e.g. "Bash(git:*) Edit")`。
- 分隔与写法（源码 `parseToolListFromCLI`，`permissionSetup.ts:813-869`）：对**每个 argv 元素**逐字符切分，括号外的逗号和空格都是分隔符，括号内两者都是字面量；随后 `permissionRuleValueFromString` 归一旧工具名（如 `Task` → `Agent`）。所以一条规则 = 工具名 + 可选的一对括号说明：`Edit`、`Write`、`Bash(git:*)`、`Bash(git commit:*)`（括号内的空格安全）、`Read(//srv/app/**)`。
- 实测（调用 ③）：新 git 仓库里 `--permission-mode dontAsk --allowedTools "Bash(git:*),Edit"`（**一个 argv 元素、逗号连接**），提示：依次 ① 用 Bash 跑 `git status --short` ② 用 Write 建 `notes.txt` ③ 回复 DONE。结果：init `permissionMode=dontAsk`；`Bash` 执行、`Write` 被拒；模型改用 shell 写文件（`printf … > notes.txt`）**也被拒**；`permission_denials: ["Write","Bash"]`；没有 `control_request`；`notes.txt` 未落盘。→ 逗号连接的串被正确切成两条规则，`Bash(git:*)` 没有退化成整条 `Bash`（否则 shell 写入会放行），`Edit` 也没有放宽 `Write`。
- **推断（未实测）**：一条 allow 规则把「本来要问」变成「直接放行」——③ 里 `git status` 本身就是 CLI 自动放行的，不能证明是规则起的作用；源码上 CLI 的规则与磁盘规则一并进入 `initializeToolPermissionContext`。worker 权限通道那一轮接上后请在真机上补一次（例如 `--allowedTools "Write"` + 写文件应无卡、文件落盘）。
- **结论：后端把 `allow` 用逗号连接成恰好一个 argv 元素传给 `--allowedTools`**；因此协议在入口拒绝括号不配对、含控制字符、以 `-` 开头的规则（`PERMISSION_RULE_RE`），其余写法原样交给 CLI。不给 `--tools` / `--disallowedTools`（那是收紧，不是设置）。

### 7.3 各 mode 的语义

| mode | 语义 | 依据 |
|---|---|---|
| `default` | CLI 自己判：安全工具放行，其余 ask。print 模式下没有提问工具的 ask 即拒绝（I 轮实测，§I-6） | 已实测 |
| `acceptEdits` | 自动接受文件编辑，其余照 default 仍会 ask | SDK 参数说明（`src/entrypoints/sdk/coreSchemas.ts:349-350`），未实测 |
| `plan` | 只读规划：不改文件，给出计划 | 未实测 |
| `dontAsk` | 任何 ask 一律变成 deny，发生在 `hasPermissionsToUseTool` 的**最后一步**，「不能被前面的早返回绕过」 | 实测（调用 ③）+ 源码 `permissions.ts:502-516` |
| `auto` | 由分类器代替人做判断（`permissions.ts:517` 起），受 `TRANSCRIPT_CLASSIFIER` 开关与 auto 门控约束，门控不过则回落 `default` 并给通知；分类器不可批的安全检查在无提示通道时直接拒绝 | 源码 `permissionSetup.ts:730-740,806-808`，未实测 |
| `bypassPermissions` | 跳过全部权限检查 | 实测（① ②） |

- 产品含义：设置了 `mode` / `allow` 之后，CLI 自己就不再就这些事发问，房间里自然不出卡；没设置的（默认态）什么都不传，agent 用它自己本地的配置（ccb-dev 即 `default`）。
- **未验（留给 worker 权限通道那一轮）**：各 mode 与我们的 `--permission-prompt-tool` 通道相遇时的行为——尤其 `dontAsk` 下 ask 是先到提问工具还是先被改成 deny（源码注释说在最后一步、不可绕过，但提问工具的调用点没有逐行追到，**标为推断**：`dontAsk` 下即使有通道也是拒绝、不出卡）；`auto` 在无 TTY 的子进程里是否可用。
