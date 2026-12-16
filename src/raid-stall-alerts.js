'use strict';

const STACK_WINDOW_MS = 5000;

const STALL_MESSAGES = {
  precipitation: '检测到物资池 100% 卡死（降水初始化空引用），直接 Alt+F4 重启游戏重连即可恢复',
  matching: '检测到匹配阶段异常（Invalid matching operation），本次匹配已卡住/中止，建议取消或重排',
};

class RaidStallAlerts {
  constructor() {
    this.reset();
  }

  reset() {
    this.phase = 'matching';
    this.reported = new Set();
    this.nullReferenceAt = -Infinity;
    this.precipitationAt = -Infinity;
  }

  feed(line, event, at, live) {
    switch (event?.type) {
      case 'matching-start':
      case 'profile-selected':
        this.reset();
        break;
      case 'game-created':
        this.phase = 'created';
        break;
      case 'game-pooled':
        this.phase = 'pooled';
        break;
      case 'game-spawned':
      case 'game-started':
        this.phase = 'running';
        this.reported.clear();
        this.nullReferenceAt = -Infinity;
        this.precipitationAt = -Infinity;
        break;
    }
    if (!live) return null;

    let kind;
    if (this.phase === 'matching' && /Invalid matching operation/i.test(line)) {
      kind = 'matching';
    } else if (this.phase === 'pooled') {
      if (/\bNullReferenceException\b/i.test(line)) this.nullReferenceAt = at;
      if (/\bConfigurePrecipitation\b/i.test(line)) this.precipitationAt = at;
      if (Math.abs(at - this.nullReferenceAt) <= STACK_WINDOW_MS &&
          Math.abs(at - this.precipitationAt) <= STACK_WINDOW_MS) kind = 'precipitation';
    }
    if (!kind || this.reported.has(kind)) return null;
    this.reported.add(kind);
    return { type: 'raid-stall', kind, message: STALL_MESSAGES[kind] };
  }
}

module.exports = { RaidStallAlerts };
