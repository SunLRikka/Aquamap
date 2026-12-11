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
    assert.deepEqual(box, { x: 600, y: 0, w: 400, h: 204 });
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
