'use strict';

/**
 * Phase 2 任务日志本地诊断契约（供主进程及渲染层接线）。
 * QuestLogWatcher 保留现有 constructor(root, onEvents, onStatus, log)。
 * 新增本地 EventEmitter 接口：watcher.on(QUEST_LOG_DIAGNOSTIC_EVENT, onDiagnostic)，
 * onDiagnostic(snapshot) 接收完整快照，仅在快照内容变化时触发。
 * watcher.getDiagnosticSnapshot() 同步返回当前快照的独立副本，
 * 可在 start() 前及任意时刻读取；诊断回调不替代现有 onEvents / onStatus。
 *
 * snapshot = {
 *   state: 'waiting' | 'watching' | 'blocked' | 'recovered' | 'error' | 'stopped',
 *   session: string | null,       // 会话目录 basename
 *   filePath: string | null,      // 正在跟随的日志文件绝对路径
 *   lastReadAt: number | null,   // 成功读取时的 Unix 毫秒（Date.now()）
 *   lastEvent: {questId, status, dt} | null,
 *   lastError: {code, operation} | null,
 * }
 * waiting：尚无会话或通知文件；watching：文件可正常跟随；
 * blocked：权限/占用等可重试异常（例如 EACCES、EPERM、EBUSY）；
 * error：其他诊断错误；recovered：此前异常已恢复，lastError 清空；
 * recovered 保留至下一次有效状态变化；stopped：监听停止。
 * lastError.code 为错误码字符串，operation 为操作标识字符串，均不携带原始异常文本。
 * lastEvent 是最近一次成功解析并去重的任务事件的投影，status 沿用
 * quest-events.js 的 started / completed / failed，dt 为 Unix 秒或 null。
 * 会话或根目录变更时清空旧会话读/事件信息；无当前文件时 filePath 为 null。
 * 不包含通知正文、奖励、原始记录；本地诊断不进入房间协议。
 * 会话时间排序复用 require('./log-watcher').sessionDirTime(name, dirFull)，
 * 返回 {timestamp: 毫秒, version: string|null} 或 null，按 timestamp 降序。
 */
const QUEST_LOG_DIAGNOSTIC_EVENT = 'diagnostic';
const QUEST_LOG_STATES = Object.freeze({
  WAITING: 'waiting',
  WATCHING: 'watching',
  BLOCKED: 'blocked',
  RECOVERED: 'recovered',
  ERROR: 'error',
  STOPPED: 'stopped',
});

function emptyQuestLogDiagnostic() {
  return {
    state: QUEST_LOG_STATES.WAITING,
    session: null,
    filePath: null,
    lastReadAt: null,
    lastEvent: null,
    lastError: null,
  };
}

function questLogDiagnosticEvent(event) {
  return { questId: event.questId, status: event.status, dt: event.dt ?? null };
}

module.exports = Object.freeze({
  QUEST_LOG_DIAGNOSTIC_EVENT,
  QUEST_LOG_STATES,
  emptyQuestLogDiagnostic,
  questLogDiagnosticEvent,
});
