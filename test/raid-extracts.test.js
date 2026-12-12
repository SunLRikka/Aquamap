'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getRaidExtractBox, recognizeRaidExtracts } = require('../src/raid-extracts');

const extracts = [
  { id: 'gate', name: '3号门', aliases: ['Gate 3'] },
  { id: 'gas', name: '老加油站', conditions: '需要绿色烟雾' },
  { id: 'road', name: '河畔之路（信号弹）' },
  { id: 'closed', name: '庭院大门' },
  { id: 'dup1', name: '铁路撤离点' },
  { id: 'dup2', name: '铁路撤离点' },
];
const line = (text, x, y, w = 104, confidence = 0.97) => ({ text, confidence, box: [[x, y], [x+w, y], [x+w, y+18], [x, y+18]] });

function paint(pixels, width, x, y, [b,g,r]) {
  for (let dy = 2; dy < 16; dy++) {
    for (let dx = 3; dx < 96; dx += 4) pixels.set([b,g,r,255], ((y + dy) * width + x + dx) * 4);
  }
}

test('整图 ROI 只请求一次，颜色、中文后缀和独立状态列均可识别', async () => {
  const width = 1000, height = 600;
  const pixels = Buffer.alloc(width * height * 4);
  paint(pixels, width, 821, 32, [47, 219, 63]);
  paint(pixels, width, 821, 61, [226, 229, 228]);
  const lines = [line('寻找撤离点', 790, 7), line('EXFIL01３号门', 821, 32), line('老加油站', 821, 61),
    line('河畔之路 ？？？？', 795, 90), line('庭院大门', 790, 119), line('已关闭', 900, 119, 70)];
  let calls = 0;
  const got = await recognizeRaidExtracts({ width, height, pixels, extracts, ocrBox: async box => {
    calls++;
    assert.deepEqual(box, getRaidExtractBox(width, height));
    assert.deepEqual(box, { x: 658, y: 0, w: 342, h: 400 });
    return { text: lines.map(row => row.text).join('\n'), lines };
  } });
  assert.equal(calls, 1);
  assert.deepEqual(got, [{ id: 'gate', status: 'available' }, { id: 'gas', status: 'conditional' },
    { id: 'road', status: 'conditional' }, { id: 'closed', status: 'unavailable' }]);
});

test('裁剪小图按本地像素和坐标判色，独立的 EXFIL 编号可以锚定单个名称', async () => {
  const width = 420, height = 180, x = 290, y = 77;
  const pixels = Buffer.alloc(width * height * 4);
  paint(pixels, width, x, y, [35, 42, 216]);
  const lines = [line('EXFIL 01', 218, y, 60), line('Gate 3', x, y)];
  assert.deepEqual(await recognizeRaidExtracts({ width, height, origin: {x: 1920, y: 15}, pixels, extracts, ocrBox: async box => {
    assert.deepEqual(box, {x: 0, y: 0, w: width, h: height});
    return { lines };
  } }), [{ id: 'gate', status: 'unavailable' }]);
});

test('略微越过裁剪边界的 OCR 四点框在判色前截回像素范围', async () => {
  const width = 1000, height = 600;
  const pixels = Buffer.alloc(width * height * 4);
  paint(pixels, width, 658, 20, [34, 213, 35]);
  const read = x => recognizeRaidExtracts({ width, height, pixels, extracts,
    ocrBox: async () => ({ lines: [line('撤离点01 3号门', x, 20, 125)] }) });
  assert.deepEqual(await read(657), [{ id: 'gate', status: 'available' }]);
  assert.deepEqual(await read(655), []);
});

test('拒绝单个裸名称、低置信行、名字子串、重复歧义与越界行', async () => {
  const width = 420, height = 180;
  const pixels = Buffer.alloc(width * height * 4);
  paint(pixels, width, 270, 20, [35, 212, 46]);
  const lines = [line('3号门', 270, 20), line('EXFIL01 老加油站 可撤离', 260, 48, 140, 0.61),
    line('EXFIL02 前往老加油站 可撤离', 255, 72, 150), line('EXFIL03 铁路撤离点 可撤离', 255, 98, 150),
    line('EXFIL04 庭院大门 可撤离', 320, 130, 150)];
  const input = { width, height, origin: { x: 10, y: 10 }, pixels, extracts };
  assert.deepEqual(await recognizeRaidExtracts({ ...input, ocrBox: async () => ({ lines }) }), []);
  assert.deepEqual(await recognizeRaidExtracts({ ...input, ocrBox: async () => ({ text: 'EXFIL01 3号门 可撤离' }) }), []);
});

test('海关中文列表允许分开的编号和点名，弱色有条件项保持保守，转移点整段不进入撤离结果', async () => {
  const width = 420, height = 400;
  const pixels = Buffer.alloc(width * height * 4);
  const bunker = 'eed82bd27cacd23d8a82d7d72525d6fa55ced535';
  const customs = [
    { id: 'car', name: '宿舍载具撤离点', condition: '需要支付车费' },
    { id: bunker, name: 'ZB-013', condition: '需要钥匙' },
    { id: 'unrelated', name: 'ZB-1011' },
    { id: 'rail', name: '铁路通道（信号弹）' },
    { id: 'coop', name: '地下室锅炉房（合作撤离）' },
    { id: 'transit', name: '储备站' },
    { id: 'weak', name: '十字路口' },
  ];
  const lines = [line('找到撤离点', 42, 5), line('撤离点01 宿舍载具撤离点 ??:??:??', 20, 35, 240),
    line('撤离点02 ZB-1013 已开放', 20, 68, 180), line('撤离点03 十字路口', 20, 101, 180),
    line('撤离点05', 20, 134, 104), line('铁路通道（信号弹）', 130, 135, 170),
    line('撤离点06 地下室锅炉房（合作撤离)', 20, 167, 210),
    line('转移点01', 20, 200), line('储备站 已开放', 132, 200), line('转移点02 前往工厂', 20, 231)];
  paint(pixels, width, 20, 35, [226, 229, 228]);
  paint(pixels, width, 20, 200, [32, 120, 246]);
  const input = { width, height, origin: { x: 0, y: 0 }, pixels, ocrBox: async () => ({ lines }) };
  assert.deepEqual(await recognizeRaidExtracts({ ...input, extracts: customs }), [
    { id: 'car', status: 'conditional' }, { id: bunker, status: 'available' },
    { id: 'rail', status: 'conditional' }, { id: 'coop', status: 'conditional' },
  ]);
  assert.deepEqual(await recognizeRaidExtracts({ ...input, extracts: [{ id: 'other-map', name: 'ZB-013' }] }), []);
});


test('海关七点含同名阵营点、储备站铁路别名与远侧状态列，普通截图不生成替换结果', async () => {
  const maps = require('../src/maps-data');
  maps.load(require.resolve('../data/maps-dump.json'));
  const { extracts } = maps.getByKey('customs');
  const width = 2560, height = 1440;
  const pixels = Buffer.alloc(width * height * 4);
  const rows = [line('找到撤离点', 1861, 20), line('撤离点01 宿舍载具撤离点', 1810, 96, 260), line('??:??:??', 2398, 101),
    line('撤离点02 ZB-1013', 1810, 167, 220), line('撤离点03 ZB-1011', 1811, 237, 210),
    line('撤离点04 老加油站', 1809, 305, 210), line('??:??:??', 2396, 306),
    line('撤离点05', 1811, 374), line('通往储备站的铁路', 1961, 380, 200),
    line('撤离点06', 1811, 446), line('铁路通道（信号弹）', 1961, 448, 220),
    line('撤离点07地下室锅炉房（合作撤离）', 1809, 513, 400), line('转移点01 前往储备站', 1809, 585),
    line('转移点02', 1811, 664), line('老加油站 已关闭', 1944, 664, 200)];
  for (const row of [rows[3], rows[4], rows[8]]) paint(pixels, width, ...row.box[0], [224, 225, 224]);
  const input = { width, height, pixels, extracts, ocrBox: async () => ({ lines: rows }) };
  const resolve = result => result.map(({ id, status }) => {
    const { name, faction } = extracts.find(point => point.id === id);
    return [name, faction, status];
  });
  const entries = await recognizeRaidExtracts(input);
  assert.deepEqual(resolve(entries).map(([name, , status]) => [name, status]), [
    ['宿舍载具撤离点', 'conditional'], ['ZB-013', 'conditional'], ['ZB-1011', 'available'],
    ['老加油站', 'conditional'], ['通往军事基地的铁路', 'available'], ['铁路通道（信号弹）', 'conditional'],
    ['地下室锅炉房（合作撤离）', 'conditional'],
  ]);
  assert.deepEqual(resolve(entries).slice(2, 4).map(row => row[1]), ['pmc', 'pmc']);
  assert.deepEqual(resolve(await recognizeRaidExtracts({ ...input, faction: 'scav' })).slice(2, 4).map(row => row[1]), ['scav', 'scav']);
  assert.deepEqual(await recognizeRaidExtracts({ ...input, ocrBox: async () => ({ lines: [{ ...rows[4], text: 'ZB-1011' }] }) }), []);
});

test('全图撤离与转移名称分表核对，包含中文译名和明确阵营', () => {
  const md = require('../src/maps-data');
  const { nameIndex, matchName, recognizeTransits } = require('../src/raid-extracts');
  md.load(require.resolve('../data/maps-dump.json'));
  for (const { detail } of md.get().maps) {
    for (const e of detail.extracts) {
      assert.equal(matchName(e.name, nameIndex(detail.extracts, e.faction))?.extract.id, e.id, detail.name + '/' + e.name);
    }
    for (const t of detail.transits) {
      assert.deepEqual(recognizeTransits([{ text: '转移点01' + t.description }], detail.transits), [t.id]);
    }
  }
  for (const [map, alias, name] of [['海岸线','海关之路','通往海关的路'], ['灯塔','海岸线之路','通往海岸线的路'],
    ['海关','走私者的地堡 (ZB-1012)','走私者地堡 (ZB-1012)'], ['实验室','医疗电梯','医疗区电梯'],
    ['立交桥','Emercom 检查点','EMERCOM 检查站'], ['储备站','仓库密闭门','库房密闭门']]) {
    const list = md.get().maps.find(m => m.name === map).detail.extracts;
    assert.equal(matchName(alias, nameIndex(list))?.extract.name, name);
  }
});

test('海岸线七行，亮色天空、同名阵营、缺字、错字及拆分转移行', async () => {
  const md = require('../src/maps-data');
  md.load(require.resolve('../data/maps-dump.json'));
  const { extracts, transits } = md.getByKey('shoreline');
  const width = 615, height = 720, pixels = Buffer.alloc(width * height * 4);
  const names = ['通往北方的路（载具撤离点）', '通往海关的路', '铁路桥', '通住灯塔的路', '私者之路（合作撤离点）', '码头的船', '攀岩者之路'];
  const lines = [line('找到撤离点', 42, 5)];
  names.forEach((name, i) => {
    const y = 64 + i * 52;
    lines.push(line(i === 3 ? '撤离点D4' : '撤离点0' + (i + 1), 50, y), line(name, 160, y));
    if (i === 1) for (let n = y; n < y + 18; n++) pixels.fill(230, (n * width + 160) * 4, (n * width + 260) * 4);
    else paint(pixels, width, 160, y, [222,225,224]);
  });
  lines.push(line('转移点01', 50, 470), line('1前往灯塔', 146, 470));
  let transit;
  const input = { width, height, origin: { x: 0, y: 0 }, pixels, extracts, transits, onTransits: ids => { transit = ids; }, ocrBox: () => ({ lines }) };
  const results = await recognizeRaidExtracts(input);
  assert.equal(results.length, 7);
  assert.deepEqual(transit, [transits.find(t => t.description === '前往灯塔').id]);
  assert.equal(extracts.find(e => e.id === results[1].id).faction, 'pmc');
  const scav = await recognizeRaidExtracts({ ...input, faction: 'scav' });
  assert.equal(extracts.find(e => e.id === scav[1].id).faction, 'scav');
});
