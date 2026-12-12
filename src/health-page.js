'use strict';

// 只比较本次截图读到的上限，不根据缺血量倒推手术次数。左右按角色自身标注。
const PARTS = {
  head: ['头部', 35, 'head'], chest: ['胸部', 85, 'chest'], stomach: ['腹部', 70, 'stomach'],
  rightArm: ['右臂', 60, 'right-arm'], leftArm: ['左臂', 60, 'left-arm'],
  rightLeg: ['右腿', 65, 'right-leg'], leftLeg: ['左腿', 65, 'left-leg'],
};
const RESET_MS = 15000;

function bodyReaction({ id, current, max, state }) {
  const [name, normal, part] = PARTS[id];
  const vital = id === 'head' || id === 'chest';
  const known = Number.isInteger(current) && Number.isInteger(max) && current >= 0 && current <= max && max > 0;
  const black = known ? current === 0 : state === 'black';
  const ratio = known ? current / max : black ? 0 : state === 'red' ? .25 : 1;
  // 头胸不按可修复部位处理。特殊角色、超出常规上限的读数也不猜测损失。
  const reduced = known && !vital && max < normal;
  const tier = max / normal > .75 ? 'low' : max / normal > .45 ? 'mid' : 'high';
  let art, message, urgency;
  if (black || ratio <= .3 || state === 'red') {
    urgency = vital ? 8 : black ? 6 : 5;
    message = black ? '损毁' : '重伤';
    art = reduced ? `damage-${tier}` : !known ? 'shock' : part;
  } else if (ratio <= .5) {
    urgency = vital ? 5 : 3;
    message = '受伤';
    art = reduced ? `repair-${tier}` : 'heart';
  } else if (reduced) {
    urgency = 2;
    message = '上限降至';
    art = `${current === max ? 'limit' : 'repair'}-${tier}`;
  } else return null;
  const value = urgency === 2 ? ` ${max}/${normal}` : reduced ? ` · 上限 ${max}/${normal}` : known ? ` · ${current}/${max}` : '';
  return { urgency, ratio: urgency === 2 ? max / normal : ratio, art, label: name + message + value };
}

function supplyReaction({ id, current, max }) {
  if (!Number.isInteger(current) || current < 0 || current > 200) return null;
  const water = id === 'water';
  const ratio = current / (Number.isInteger(max) && max >= 80 && max <= 200 && max >= current ? max : 100);
  const urgency = current === 0 ? 7 : ratio <= .1 ? 4 : ratio <= .3 ? 3 : 1;
  const stage = current === 0 ? 'empty' : ratio <= .1 ? 'mid' : 'low';
  const art = urgency === 1 ? (water ? 'drink' : 'eat') : `${water ? 'water' : 'food'}-${stage}`;
  return { urgency, ratio, art, label: `${water ? '水分' : '能量'} ${current}` };
}

function healthReactions(readings) {
  const alerts = [];
  for (const reading of readings) {
    const { id, x, y } = reading;
    const body = Object.hasOwn(PARTS, id);
    if (!body && id !== 'water' && id !== 'energy') continue;
    const reaction = body ? bodyReaction(reading) : supplyReaction(reading);
    if (reaction) alerts.push({ id, x, y, ...reaction, art: `page-${reaction.art}` });
  }
  alerts.sort((a, b) => b.urgency - a.urgency || a.ratio - b.ratio);
  // 有异常就只轮换异常。吃喝充足时两项合并，避免健康页每次截图都播满一轮。
  if (alerts[0]?.urgency > 1) return alerts.filter(a => a.urgency > 1);
  if (alerts.length === 2 && alerts[0].ratio >= .95) {
    const [a, b] = alerts;
    return [{ ...a, id: 'supplies', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.abs(a.x - b.x),
      art: 'page-full', label: '水分和能量充足' }];
  }
  return alerts;
}

// 仅交付有效截图时推进。用部位和已展示的严重程度记进度，治疗后列表缩短也不会跳项。
function createHealthCycle() {
  let last;
  const seen = new Map();
  function reset() { last = null; seen.clear(); }
  function next(alerts, context) {
    const { fileCreatedAt: time, session, startedAt, map, mode } = context;
    if (!alerts.length) { reset(); return null; }
    if (!last || last.session !== session || last.startedAt !== startedAt || last.map !== map || last.mode !== mode ||
        !(time >= last.time && time - last.time < RESET_MS)) reset();
    last = { time, session, startedAt, map, mode };
    for (const [id, urgency] of seen) {
      const active = alerts.find(a => a.id === id);
      if (!active) seen.delete(id);
      else if (active.urgency < urgency) seen.set(id, active.urgency);
    }
    let selected = alerts.find(a => (seen.get(a.id) ?? 0) < a.urgency);
    if (!selected) { seen.clear(); selected = alerts[0]; }
    seen.set(selected.id, selected.urgency);
    return selected;
  }
  return { next, reset };
}

module.exports = { PARTS, healthReactions, createHealthCycle };
