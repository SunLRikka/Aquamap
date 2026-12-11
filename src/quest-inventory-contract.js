'use strict';

/**
 * 独立存档形状为 {version: 1, byMode: {regular: {}, pve: {}, pvps: {}}}。
 * 每个模式按 itemId 保存持有量，值为非负整数。
 *
 * quest({mode, questId}) -> {mode, questId, items: [{itemId, name, questCount, totalRequired, held, remaining}]}
 * adjust({mode, itemId, delta: +1 | -1}) -> {mode, itemId, held}
 * changed 事件携带与成功的 adjust 相同的结果。
 * 为防止切换模式后写错存档，主进程必须在写入前拒绝 mode 与当前模式不符的 UI 请求。
 *
 * 后端（src/quest-inventory.js）同步 API：
 *   createQuestInventoryStore(userDataDir) -> {prepare, read, adjust}
 *   prepare({legacyUserDataDir, legacyUserDataDirs} = {}) -> {backupDir: string | null}
 *     在主进程首次迁移、写入 settings/annotations/state 或库存之前调用；
 *     legacyUserDataDir 或 legacyUserDataDirs 数组仅传入可能迁移的旧源。备份及暂存位于 <userData>/backups 下，含 manifest.json 和按来源编号的原字节文件。全部来源的三类原文件均不存在时返回 backupDir: null，下次再判断。
 *     失败抛异常，调用方必须阻止迁移及上述写入。
 *   read() -> {version:1, byMode:{regular:{},pve:{},pvps:{}}}
 *     缺失视为空存档；坏文件抛异常，禁止覆盖。
 *   adjust({mode,itemId,delta}) -> {mode,itemId,held}
 *     完成备份及原子持久化后返回。失败抛异常，调用方不发 changed 事件。
 *
 * 后端需求投影（同一模块）：
 *   questInventoryFor({dump,tasks,mode,questId,doneIds,inventory,itemNameById}) -> quest 返回值
 *   taskNeedSummaryFor({dump,tasks,mode,itemId,doneIds,inventory}) -> {rows,totalRequired,held,remaining}
 *     rows 为未完成任务的原始需求及可确定 questId，库存充足时仍保留。
 *   remainingTaskNeedsFor({dump,tasks,mode,itemId,doneIds,inventory}) -> [{name,trader,count,fir,questId?}]
 *   dump 为 requirements-dump，tasks 为合并补录后的任务数组，doneIds 为当前模式已完成任务 ID 数组或 Set，
 *   inventory 为 read() 返回值，itemNameById 为可选 (itemId) => string。
 *   mode 必须传真实模式（pvps 库存及进度单独存；仅需求数据复用 regular）。
 *   两个投影使用同一未完成需求汇总扣库存；remainingTaskNeedsFor 可直接交给 summarizeNeeds。
 *   藏身处继续走既有过滤流程。
 */
const MODES = Object.freeze(['regular', 'pve', 'pvps']);

function emptyQuestInventory() {
  return { version: 1, byMode: { regular: {}, pve: {}, pvps: {} } };
}

module.exports = Object.freeze({
  QUEST_INVENTORY_FILENAME: 'quest-inventory.json',
  IPC_QUEST_INVENTORY_QUEST: 'quest-inventory:quest',
  IPC_QUEST_INVENTORY_ADJUST: 'quest-inventory:adjust',
  IPC_QUEST_INVENTORY_CHANGED: 'quest-inventory:changed',
  MODES,
  emptyQuestInventory,
});
