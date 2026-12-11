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
    assert.deepEqual(box, { x: 680, y: 0, w: 320, h: 312 });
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
  paint(pixels, width, 680, 20, [34, 213, 35]);
  const read = x => recognizeRaidExtracts({ width, height, pixels, extracts,
    ocrBox: async () => ({ lines: [line('撤离点01 3号门', x, 20, 125)] }) });
  assert.deepEqual(await read(679), [{ id: 'gate', status: 'available' }]);
  assert.deepEqual(await read(677), []);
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

// Exercise the real main-process capture entry point without Electron or game files.
test('主进程收到 0 个点时保留上一帧撤离列表', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const main = fs.readFileSync(require.resolve('../main.js'), 'utf8');
  const source = main.match(/^async function processRaidExtractCapture\(.*\) \{[\s\S]+?^\}/m)?.[0];
  assert.ok(source);

  let raidExtracts;
  let rows;
  let broadcasts = 0;
  const width = 1000, height = 600;
  const image = { isEmpty: () => false, toBitmap: () => null, getSize: () => ({ width, height }) };
  const capture = vm.runInNewContext(`(${source})`, {
    fs: { promises: { mkdir: async () => {}, mkdtemp: async () => 'temp', writeFile: async () => {}, unlink: async () => {}, rmdir: async () => {} } },
    path, nativeImage: { createFromBuffer: () => image },
    mapsData: { getById: () => ({ extracts }) }, QUEST_SHOT_TMP_ROOT: 'temp', paddleReady: true,
    paddleRequest: async () => JSON.stringify({ lines: rows }), gameForegroundNow: async () => true,
    isCurrentRaidExtractCapture: () => true, recognizeRaidExtracts, appLog: () => {}, raidExtractCapture: null,
    broadcast: patch => { raidExtracts = patch.raidExtracts; broadcasts++; },
  });
  const input = Buffer.from('fake screenshot');
  const job = { mapId: 'map', at: Date.now() };
  rows = [line('撤离点01 3号门 已开放', 725, 20, 225)];
  await capture(job, Promise.resolve(input));
  assert.equal(raidExtracts.entries[0].id, 'gate');
  const lastGood = raidExtracts;
  rows = [line('普通截图', 725, 20)];
  await capture({ ...job }, Promise.resolve(input));
  assert.equal(broadcasts, 1);
  assert.equal(raidExtracts, lastGood);
});
