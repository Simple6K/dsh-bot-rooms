# 房间「issue 修复」· 人设与搭建

> 目标：5 个 bot 把 GitHub 上的开放 issue 自己做完——读 → 建分支 → 改 → 测 → 审 → 合入 `main` → 关 issue 全自动；人只 push、只给界面类 issue 的真机点头。
> 决定（2026-12-25）：全部自动只留 push；维护者独占 `gh`，房间 bypass；界面类等真机点头；3 条并行，顺序维护者排；审查打回 5 次单条升级、main 红全停。

## 阵容

| bot | agent 种类 | 人设 | 拥有 |
|---|---|---|---|
| 🎯 主干维护者 | ccb-dev | `maintainer.md` | `main`、`gh`、工单看板 |
| 🌿 工程师 A / B / C | dsh 自带 agent ×3 | `engineer.md`（三份相同） | 各自的 issue 分支（在自己的会话 worktree 里） |
| 🔍 审查者 | ccb-dev | `reviewer.md` | 别人分支的只读视图 |

## 搭建步骤

1. 插件配置加 `handoffs.depthMax: 32`（放在插件配置里其它键——`sessions.maxOpen`、`turns.maxWallMs` 等——所在的位置，见根目录 README「Plugin config」），⌘Q 重开。**必须**：这个房间的流程是长接力（维护者 → 工程师 → 维护者 → 审查者 → …），默认上限 3 会让第 3 跳之后的 @ 无人被唤（`DECISIONS.md` O）
2. 新建房间「issue 修复」，工作目录 = `dsh-bot-rooms` 仓库根（`main` 所在）；回复模式「仅 @」；权限 `bypassPermissions`
3. 新建 5 个 bot（上表），把对应人设贴进人设框；工程师三个都贴同一份
4. 开场只 @维护者一句：「开始。按人设排期。」——它读 issue、排顺序、@工程师；之后只在它向你汇报（needs_you / 全停）时介入
5. 每轮（三条合入）维护者汇报一次；你 push

## 工程事实（人设里都已写）

- 每个 bot 的会话都在插件建的工作副本里（`<仓库根>/.agents/worktrees/bot-rooms-<bot>-…`），**没有 `node_modules`**：工程师和审查者第一次先 `ln -s <房间目录>/node_modules node_modules`
- 分支从本地 `main` 开：`git checkout -b fix/28-stderr-tail main`；维护者在**房间目录**里 `git merge --no-ff`
- 测试顺序固定：`pnpm typecheck` → `pnpm build`（`tests/scaffold` 读构建出的 `lib/`，必须先建）→ 非真实全量（不带尾点）；**永不** `tests/real`
- 工单 = 这条分支的 PR：planned（分支已建）→ working（有提交）→ needs_you（待审 / 待合 / 待真机）→ done（已合入）

## 不进这个房间

拆 `host/turns/index.ts` 这类重构、push、发版。
