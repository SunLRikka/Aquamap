'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { healthReactions, createHealthCycle, PARTS } = require('../src/health-page');
const { readHealthPage } = require('../src/health-page-reader');
const { readDigits } = require('../src/health-digits');

const hp = (id, current, max = PARTS[id]?.[1]) => ({ id, current, max });
const reaction = item => healthReactions([item])[0];

test('七个部位、三档上限和吃喝差分都能到达，插画文件完整且不重复', () => {
  const art = new Set();
  function check(item, expected) {
    assert.equal(item.art, 'page-' + expected);
    const bytes = fs.readFileSync(path.join(__dirname, '../renderer/mascots', item.art + '.png'));
    assert.equal(bytes.readUInt32BE(16), 224);
    assert.equal(bytes.readUInt32BE(20), 224);
    assert.equal(bytes[25], 6);
    art.add(require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
  }
  for (const [id, [name, normal, part]] of Object.entries(PARTS)) {
    const black = reaction(hp(id, 0));
    check(black, part);
    assert.ok(black.label.includes(name + '损毁'));
    assert.equal(reaction(hp(id, normal)), undefined);
    assert.equal(reaction(hp(id, 2)).art, black.art);
  }
  check(reaction(hp('rightArm', 28)), 'heart');
  check(reaction({ id: 'stomach', state: 'red' }), 'shock');
  for (const [max, tier] of [[46, 'low'], [45, 'mid'], [27, 'high']]) {
    const full = reaction(hp('leftArm', max, max));
    check(full, 'limit-' + tier);
    assert.ok(full.label.includes(`${max}/60`));
    check(reaction(hp('leftArm', max - 1, max)), 'repair-' + tier);
    check(reaction(hp('leftArm', 1, max)), 'damage-' + tier);
  }
  for (const [id, prefix, normal] of [['water', 'water', 'drink'], ['energy', 'food', 'eat']]) {
    check(reaction(hp(id, 31, 100)), normal);
    for (const [current, state] of [[30, 'low'], [10, 'mid'], [0, 'empty']]) {
      check(reaction(hp(id, current, 100)), prefix + '-' + state);
    }
  }
  const combined = healthReactions([{ ...hp('water', 95, 100), x: 280, y: 900 }, { ...hp('energy', 110, 110), x: 480, y: 900 }]);
  assert.equal(combined.length, 1);
  assert.equal(combined[0].x, 380);
  assert.equal(combined[0].span, 200);
  check(combined[0], 'full');
  assert.equal(art.size, 27);
});

test('紧急程度优先，同档按剩余比例，普通吃喝不挤占异常提示', () => {
  const readings = [hp('leftArm', 27, 27), hp('energy', 0, 110), hp('water', 100, 100), hp('rightLeg', 0),
    hp('stomach', 6), hp('head', 7), hp('chest', 1)];
  assert.deepEqual(healthReactions(readings).map(a => a.id), ['chest', 'head', 'energy', 'rightLeg', 'stomach', 'leftArm']);
  assert.equal(reaction(hp('energy', 11, 110)).art, 'page-food-mid');
  assert.equal(reaction(hp('water', 23)).art, 'page-water-low');
  assert.equal(reaction(hp('rightArm', 61, 61)), undefined);
  assert.equal(reaction(hp('chest', 75, 75)), undefined);
  assert.deepEqual(healthReactions([hp('water', -1), hp('energy', 201), hp('unknown', 1), hp('leftLeg', 1, 0)]), []);
  assert.equal(reaction({ id: 'rightLeg', state: 'black' }).label, '右腿损毁');
});

test('轮换按部位而非下标，跳过恢复项，新增或再恶化的紧急状态重新优先', () => {
  const cycle = createHealthCycle();
  let fileCreatedAt = 100;
  const select = (...list) => cycle.next(healthReactions(list), { fileCreatedAt: fileCreatedAt += 1000 })?.id;
  const arm = hp('leftArm', 0), leg = hp('leftLeg', 0), water = hp('water', 9), food = hp('energy', 0);
  assert.equal(select(arm, leg, water), 'leftArm');
  assert.equal(select(leg, water), 'leftLeg');
  assert.equal(select(leg, water, food), 'energy');
  assert.equal(select(leg, water, food), 'water');
  assert.equal(select(leg, water, food), 'energy');
  assert.equal(select(hp('energy', 19), arm, water), 'leftArm');
  assert.equal(select(food, arm, water), 'energy');
  assert.equal(select(), undefined);
  assert.equal(select(food, water), 'energy');
});

test('间隔达到 15 秒、时间回退、切战局、地图或模式都重新开始', () => {
  const items = healthReactions([hp('leftLeg', 0), hp('rightArm', 0)]);
  for (const changed of [{ fileCreatedAt: 16000 }, { fileCreatedAt: 900 }, { session: 'new' },
    { map: 'new' }, { mode: 'new' }, { startedAt: 1 }]) {
    const cycle = createHealthCycle();
    assert.equal(cycle.next(items, { fileCreatedAt: 1000 }), items[0]);
    assert.equal(cycle.next(items, { fileCreatedAt: 2000, ...changed }), items[0]);
  }
  const cycle = createHealthCycle();
  cycle.next(items, { fileCreatedAt: 1000 });
  assert.equal(cycle.next(items, { fileCreatedAt: 15999 }), items[1]);
});

// 独立手绘的 7×10 点阵，避免用游戏字体、解包图或用户截图作为测试依赖。
const font = {
  0: [62, 65, 67, 69, 73, 73, 81, 97, 65, 62],
  1: [8, 24, 40, 8, 8, 8, 8, 8, 8, 62],
  3: [127, 2, 4, 8, 30, 1, 1, 1, 1, 126],
  5: [127, 64, 64, 64, 126, 1, 1, 1, 1, 126],
  6: [63, 64, 64, 64, 126, 65, 65, 65, 65, 62],
  8: [62, 65, 65, 65, 62, 65, 65, 65, 65, 62],
  '/': [1, 2, 2, 4, 8, 8, 16, 32, 32, 64],
};
function drawText(text) {
  return Array.from({ length: 10 }, (_, row) => [...text].flatMap(c =>
    Array.from({ length: c === '1' ? 6 : 8 }, (_, i) => font[c][row] & ((c === '1' ? 32 : 64) >> i) ? 255 : 0)).slice(0, -1));
}
const positions = { head: [457, 224], chest: [328, 322], rightArm: [162, 402], leftArm: [494, 402],
  rightLeg: [207, 564], leftLeg: [447, 564], stomach: [328, 402] };
function fakePage(parts) {
  const width = 1920, height = 1080, pixels = Buffer.alloc(width * height * 4);
  for (const [id, { text, fill = 1, cross = false, shift = 0 }] of Object.entries(parts)) {
    const [cx, cy] = positions[id];
    const plot = (x, y, color) => pixels.writeUInt32LE(color, ((cy + shift + y) * width + cx + x) * 4);
    for (let y = -4; y <= 4; y++) for (let x = -61; x < -61 + 122 * fill; x++) plot(x, y, 0xff009900);
    if (cross) for (let y = -3; y <= 3; y++) {
      plot(55 + y, y, 0xff990000);
      plot(55 - y, y, 0xff990000);
    }
    if (text) drawText(text).forEach((row, y) => row.forEach((v, x) =>
      plot(x - Math.floor(row.length / 2), y - 5, v ? 0xffffffff : 0xff000000)));
  }
  return { width, height, pixels };
}
const healthy = { head: { text: '35/35' }, chest: { text: '85/85' }, rightArm: { text: '60/60' }, leftArm: { text: '60/60' } };

test('要求可信斜线、合法上限和足够的同排版血条，拒绝杂图和无效帧', () => {
  assert.equal(readDigits(drawText('666'), 'hp'), null);
  assert.equal(readDigits(drawText('35/35'), 'hp').max, 35);
  assert.equal(readDigits(drawText('/115'), 'max').max, 115);
  assert.equal(readDigits(drawText('110'), 'max'), null);
  assert.equal(readDigits(drawText('/60'), 'max'), null);
  assert.equal(readHealthPage(fakePage({ ...healthy, chest: { text: '35/35' } })), null);
  assert.equal(readHealthPage({ width: 1920, height: 1080, pixels: Buffer.alloc(4) }), null);
  assert.equal(readHealthPage(fakePage({})), null);
  assert.equal(readHealthPage(fakePage({ ...healthy, leftArm: { text: '60/60', shift: 18 } })), null);
  assert.equal(readHealthPage(fakePage({ ...healthy, leftArm: { text: '60/60', fill: .1 } })), null);
  assert.equal(readHealthPage(fakePage({ ...healthy, leftArm: { text: '60/60', fill: 0 } })), null);
});

test('补给数字成对读取，两种布局都按固定槽位圈选，个位数不向右挤到上限', () => {
  for (const [waterEnd, energyEnd, cy] of [[330, 519, 900], [399, 548, 906]]) {
    const frame = fakePage(healthy);
    function drawSupply(end, value) {
      drawText(value).forEach((row, y) => row.forEach((v, x) => {
        if (!v) return;
        const start = (cy - 10 + 2 * y) * frame.width + end + 2 * (x - row.length);
        for (const offset of [0, 1, frame.width, frame.width + 1]) {
          frame.pixels.writeUInt32LE(value === '0' ? 0xffed4935 : 0xff69c6f2, 4 * (start + offset));
        }
      }));
    }
    drawSupply(waterEnd, '30');
    assert.equal(readHealthPage(frame).length, 4);
    drawSupply(energyEnd, '0');
    for (const [end, limit] of [[waterEnd, '/100'], [energyEnd, '/110']]) {
      drawText(limit).forEach((row, y) => row.forEach((v, x) => {
        if (v) frame.pixels.writeUInt32LE(0xff979f9f, 4 * ((cy + y) * frame.width + end + 3 + x));
      }));
    }
    const supplies = readHealthPage(frame).slice(4);
    assert.deepEqual(supplies.map(s => [s.id, s.current, s.max, s.y]),
      [['water', 30, 100, cy], ['energy', 0, 110, cy]]);
    assert.ok(Math.abs(supplies[0].x + 26 - waterEnd) <= 1);
    assert.equal(supplies[1].x - supplies[0].x, energyEnd - waterEnd);
    assert.deepEqual(healthReactions(supplies).map(a => a.art), ['page-food-empty', 'page-water-low']);
  }
});

test('从原始 BGRA 读出手术上限和受伤坐标，数字缺失的空槽只凭叉号报损毁', () => {
  const frame = fakePage({ ...healthy, leftArm: { text: '30/30' }, rightLeg: { cross: true, fill: 0 },
    stomach: { text: '6/60', fill: .1 }, leftLeg: { fill: 0 } });
  const readings = readHealthPage(frame);
  assert.ok(readings);
  assert.deepEqual(healthReactions(readings).map(a => [a.id, a.art]), [
    ['rightLeg', 'page-shock'], ['stomach', 'page-damage-low'], ['leftArm', 'page-limit-mid'],
  ]);
  const stomach = readings.find(r => r.id === 'stomach');
  assert.ok(Math.abs(stomach.x - 328) < 2 && Math.abs(stomach.y - 402) < 2);
  const broken = { cross: true, fill: 0 };
  assert.equal(readHealthPage(fakePage({ head: healthy.head, chest: healthy.chest, rightArm: broken, leftArm: broken })).length, 4);
});

test('150% DPI 和超宽屏偏移仅换算一次，单张贴纸与标框避开所有血量数字', () => {
  let render, shown;
  const element = () => ({ style: {}, children: [], append(child) { this.children.push(child); },
    classList: { add() {} }, replaceChildren(fragment) { shown = fragment.children; } });
  const document = { getElementById: element, createDocumentFragment: element, createElement: element };
  const window = { devicePixelRatio: 1.5, api: { onBackpackValue(fn) { render = fn; } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/backpack-value-grid.js'), 'utf8'), { document, window });
  for (const [id, [x, y]] of Object.entries({ ...positions, water: [310, 900], energy: [510, 900] })) {
    const alert = { ...reaction(hp(id, 0)), x, y };
    const payload = { status: 'health', imageSize: { width: 1920, height: 1080 }, gridLayout: { offset: { x: 320, y: 12 } },
      alerts: [alert, alert], display: { mascotHealth: true } };
    render(payload);
    assert.equal(shown.length, 2);
    const [badge, target] = shown;
    assert.equal(badge.children[0].src, `./mascots/${alert.art}.png`);
    assert.equal(badge.children[1].textContent, alert.label);
    assert.equal(target.className, 'health-target');
    const px = css => parseFloat(css) * 1.5;
    assert.ok(Math.abs(px(target.style.left) + px(target.style.width) / 2 - 320 - x) < .01);
    assert.ok(Math.abs(px(target.style.top) + px(target.style.height) / 2 - 12 - y) < .01);
    const top = px(badge.style.top) - 12, size = px(badge.style.width), center = px(badge.style.left) - 320 + size / 2;
    for (const [cx, cy] of Object.values(positions)) {
      assert.ok(Math.abs(center - cx) > 112 || top >= cy + 6 || top + size * 1.25 < cy - 6, id);
    }
    render({ ...payload, display: { mascotHealth: false } });
    assert.equal(shown.length, 0);
  }
});
