# 015 · Codex 房间成员

沿用 BotBackend 和现有外部绑定，新增 `codex`。DSH 通过 subprocess 启动本机 `codex app-server`，使用 stdio 上的 v2 请求、通知与反向请求。按本机 CLI 的 `app-server generate-ts --experimental` 核对协议。

- 主线每次投递启动一个进程，用 (bot, room) 的 thread id 续接，重新读取 SOUL 和 MEMORY。分叉在 open 时从主线 thread/fork，不写主线记录。派工使用独立工作树和独立 thread，续活可恢复前轮。
- 复用房间已有 CLI 请求 schema 和 dispatcher，通过 Codex dynamicTools 调用。宿主固定身份，按成员和 worker 分开暴露工具，不把房间令牌传给模型进程。
- 固定本地 stdio，workspace-write 沙箱与 on-request 审批。命令和文件审批经房间卡片，普通选项经提问卡。未知请求拒绝，worker 不提问。
- 旧记录无需迁移。回退到旧插件前先换绑 Codex 成员，旧版枚举无法识别新种类。

| 情况 | 处理 |
| --- | --- |
| CLI 缺失、握手超时、协议错误 | 结束子进程，明确报错 |
| 线程已丢失 | 仅明确找不到时开新线程并记日志，worker 改用 fresh 简报 |
| 分叉被拒 | 交给现有调度器排队 |
| 取消、卸载、进程退出 | 终止对应运行，释放请求和计时器，worker 结束由原派工模块结算 |
| 只有中间输出或回合失败 | 不发布中间发言，按失败路径处理 |
