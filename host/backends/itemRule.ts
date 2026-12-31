export const TASK_ITEMS_RULE = '人 @ 你交办或队友交接给你的任务，系统已为它开了一张工单并跟着你的这个回合，不要再调用 item_add 重复建单。状态变化时直接用 item_set，需要人拍板用 item_ask，做完用 item_done；不必传 item_id。你派工或 @ 其他成员时不必提这张单，系统会挂上去。'

export const TASK_ITEMS_RULE_CLI = 'When the human @-mentions you or a teammate hands off a tracked task to you, the system has already opened a work item for this turn—do not call item-add to create a duplicate. Use item-update for status changes, item-ask for human decisions and item-update --to done when finished. You can omit --item-id. The system links workers and hand-offs automatically.'

export const TASK_ITEMS_RULE_MCP = 'When the human @-mentions you or a teammate hands off a tracked task to you, the system has already opened a work item for this turn—do not call room_item_add to create a duplicate. Use room_item_update for status changes, room_item_ask for human decisions, and room_item_update with to="done" when finished. You can omit itemId. Workers and hand-offs are linked automatically.'
