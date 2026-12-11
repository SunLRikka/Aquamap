const assert = require('node:assert/strict');
const test = require('node:test');
const { TRADER_IDS } = require('../renderer/common/player-state');
const { parseTraderStatusOcr } = require('../src/trader-status-ocr');

test('trader OCR reads Chinese labels, fullwidth symbols, Roman levels and signed standing', () => {
  const result = parseTraderStatusOcr('角色等级：３４\r\n机械师\r\n忠诚度等级：Ⅲ\r\n声望：−０．３２');
  assert.equal(result.pmcLevel, 34);
  assert.deepEqual(result.traders, [{ traderId: TRADER_IDS.mechanic, level: 3, standing: -.32 }]);
});

test('trader OCR handles named rows and decimal commas', () => {
  const result = parseTraderStatusOcr('PMC Level: 100\nPrapor LL2, Reputation +0,35\nTherapist Loyalty Level IV\nTherapist Standing 0.00');
  assert.equal(result.pmcLevel, 100);
  assert.deepEqual(result.traders, [
    { traderId: TRADER_IDS.prapor, level: 2, standing: .35 },
    { traderId: TRADER_IDS.therapist, level: 4, standing: 0 },
  ]);
});

test('trader OCR leaves detached fields unassigned when the screenshot names multiple traders', () => {
  const result = parseTraderStatusOcr('Prapor\nTherapist\nLL 2\nRep: 0.42');
  assert.deepEqual(result.traders, [{ traderId: null, level: 2, standing: .42 }]);
});

test('trader OCR omits conflicting and invalid fields and ignores spending totals', () => {
  const result = parseTraderStatusOcr('PMC Level 4\nPMC Level 47\nPrapor LL1\nPrapor LL3\nPrapor Standing -0.13\n金额 2000000');
  assert.equal(result.pmcLevel, null);
  assert.deepEqual(result.traders, [{ traderId: TRADER_IDS.prapor, level: null, standing: -.13 }]);
  assert.deepEqual(parseTraderStatusOcr('Loyalty Level 8\nRep 0.12.3\nPMC Level 101').traders, []);
  assert.deepEqual(parseTraderStatusOcr(null), { pmcLevel: null, traders: [], text: '' });
});

test('portrait crops supplement whole OCR and leave ambiguous values for review', async () => {
  const { recognizeTraderStatusCrops } = require('../src/trader-status-ocr');
  const resolution = { width: 1920, height: 1080 };
  const calls = [];
  const result = await recognizeTraderStatusCrops({
    ...resolution,
    fullText: 'PMC Level 14\nPrapor\nTherapist\nLL 2',
    readBox: async box => {
      calls.push(box);
      assert.ok(box.x + box.w <= resolution.width && box.y + box.h <= resolution.height);
      return calls.length === 1 ? 'Therapist LL 2\nRep 0.20' : 'Therapist LL 3';
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(result.pmcLevel, 14);
  assert.deepEqual(result.traders, [
    { traderId: null, level: 2, standing: null },
    { traderId: TRADER_IDS.therapist, level: null, standing: 0.2 },
  ]);
});

test('portrait crop errors preserve whole OCR', async () => {
  const { recognizeTraderStatusCrops } = require('../src/trader-status-ocr');
  const fullText = 'Prapor LL 1';
  const result = await recognizeTraderStatusCrops({
    width: 1920, height: 1080, fullText, readBox: async () => { throw new Error('worker unavailable'); },
  });
  assert.deepEqual(result, parseTraderStatusOcr(fullText));
});

test('单张总览按头像列关联独立的 LL 标记、好感和右上等级', async () => {
  const { recognizeTraderStatusCrops } = require('../src/trader-status-ocr');
  const line = (text, x, y) => ({ text, box: [[x - 5, y - 4], [x + 5, y - 4], [x + 5, y + 4], [x - 5, y + 4]] });
  const lines = [line('Prapor', 200, 135), line('Therapist', 330, 135), line('Skier', 460, 135),
    line('II', 183, 90), line('III', 313, 90), line('I', 443, 90),
    line('0.25', 195, 150), line('0.41', 325, 150), line('−0.11', 455, 150), line('33', 1130, 42)];
  const result = await recognizeTraderStatusCrops({ width: 1200, height: 700, lines });
  assert.equal(result.pmcLevel, 33);
  assert.deepEqual(result.traders.map(row => [row.level, row.standing]), [[2, 0.25], [3, 0.41], [1, -0.11]]);
});

test('retries incomplete columns and PMC header independently even with complete traders already detected', async () => {
  const { recognizeTraderStatusCrops } = require('../src/trader-status-ocr');
  const names = ['Prapor', 'Therapist', 'Fence', 'Skier', 'Peacekeeper', 'Mechanic', 'Ragman', 'Jaeger', 'Ref'];
  const xFor = i => 210 + i * 190;
  const line = (text, x, y) => ({ text, box: [[x - 6, y - 5], [x + 6, y - 5], [x + 6, y + 5], [x - 6, y + 5]] });
  const lines = names.flatMap((name, i) => [line(name, xFor(i), 203),
    ...(i === 4 ? [] : [line(['I', 'II', 'III', 'IV'][i % 4], xFor(i) - 18, 135)]),
    ...(i === 6 ? [] : [line((i / 10).toFixed(2), xFor(i), 226)])]);
  const retried = [];
  const result = await recognizeTraderStatusCrops({ width: 1920, height: 1080, lines,
    fullText: 'Prapor LL I Standing 0.00', readBox: async box => {
      const center = box.x + box.w / 2;
      const i = names.findIndex((_, index) => Math.abs(xFor(index) - center) < 8);
      retried.push(i);
      if (i === 4) return 'L L : I\n0.40';
      if (i === 6) return 'Ⅲ\n0,60';
      return '角色 等級\n47';
    } });
  assert.deepEqual(retried, [4, 6, -1]);
  assert.equal(result.pmcLevel, 47);
  assert.deepEqual(result.traders, Object.values(TRADER_IDS).map((traderId, i) => ({ traderId, level: i % 4 + 1, standing: i / 10 })));
});

test('recovers a missed internal caption only when the isolated crop confirms a new trader', async () => {
  const { recognizeTraderStatusCrops } = require('../src/trader-status-ocr');
  const line = (text, x, y) => ({ text, box: [[x - 6, y - 5], [x + 6, y - 5], [x + 6, y + 5], [x - 6, y + 5]] });
  const lines = ['Prapor', 'Therapist', null, 'Skier', 'Peacekeeper', 'Mechanic'].flatMap((name, i) =>
    name ? [line(name, 160 + i * 120, 140), line('II', 160 + i * 120, 115), line('0.25', 160 + i * 120, 160)] : []);
  lines.push(line('57', 1120, 40));
  for (const text of ['Fence\nIII\n0.67', 'II\n0.67', 'Mechanic\nII\n0.67']) {
    const result = await recognizeTraderStatusCrops({ width: 1200, height: 700, lines, readBox: async box => {
      assert.ok(box.x < 400 && box.x + box.w > 400);
      return text;
    } });
    assert.equal(result.pmcLevel, 57);
    assert.deepEqual(result.traders.find(row => row.traderId === TRADER_IDS.fence), text.startsWith('Fence')
      ? { traderId: TRADER_IDS.fence, level: 3, standing: 0.67 } : undefined);
  }
});
