// 地图、Wiki 点位与资料库的名称格式不同。只返回随包交付的固定文件名。
const costumes = new Set(['tagilla', 'killa', 'sanitar', 'shturman', 'reshala', 'glukhar',
  'kaban', 'kollontay', 'knight', 'zryachiy', 'shadow-of-tagilla', 'partisan',
  'cultist-priest', 'the-wedge', 'rogue', 'raider', 'black-div', 'af']);
const aliases = new Map(Object.entries({
  wedge: 'the-wedge', '邪教徒': 'cultist-priest', '游荡者': 'rogue', '掠夺者': 'raider',
  '俄军哨塔守卫': 'af', '黑色军团': 'black-div',
}));
export function bossKey(name) {
  const key = String(name || '').trim().toLowerCase().replace(/[ _]+/g, '-');
  return costumes.has(key) ? key : aliases.get(key);
}
export function bossCostume(name) {
  const costume = bossKey(name);
  // 部分 Wiki 点位是任务名，不能冒充某个 Boss。用任务专用的林瞳阳图标兜底。
  return costume ? `cos_${costume}.png` : 'cos_task.png';
}
