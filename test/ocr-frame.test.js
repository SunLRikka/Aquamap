'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getOcrFrameLayout, getRaidExtractBox, prepareOcrFrame, centerOcrFrame, prepareTraderOcrFrame, mapOcrBox } = require('../src/ocr-frame');

const resolutions = [
  { width: 1920, height: 1080, scaledWidth: 1920, canvas: 1920, offsetX: 0, hud: [1305, 0, 615, 561] },
  { width: 2560, height: 1440, scaledWidth: 1920, canvas: 1920, offsetX: 0, hud: [1740, 0, 820, 748] },
  { width: 3840, height: 2160, scaledWidth: 1920, canvas: 1920, offsetX: 0, hud: [2610, 0, 1230, 1122] },
  { width: 2560, height: 1080, scaledWidth: 2560, canvas: 1920, offsetX: 320, hud: [1945, 0, 615, 561] },
  { width: 3440, height: 1440, scaledWidth: 2580, canvas: 1920, offsetX: 330, hud: [2620, 0, 820, 748] },
  { width: 1920, height: 1200, scaledWidth: 1728, canvas: 1728, offsetX: 0, hud: [1237, 0, 683, 623] },
];

function createImage(width, height, operations) {
  return {
    getSize: () => ({ width, height }),
    resize(size) {
      operations.push(['resize', size.width, size.height]);
      return createImage(size.width, size.height, operations);
    },
    crop(box) {
      operations.push(['crop', box.x, box.y, box.width, box.height]);
      return createImage(box.width, box.height, operations);
    },
  };
}

for (const { width, height, scaledWidth, canvas, offsetX, hud } of resolutions) {
  test(width + '×' + height + ' 撤离区域贴右上角，归一化后的宽高固定', () => {
    const layout = getOcrFrameLayout(width, height);
    const [x, y, w, h] = hud;
    assert.deepEqual(getRaidExtractBox(width, height), { x, y, w, h });
    assert.equal(x + w, width);
    assert.deepEqual(getRaidExtractBox(layout.scaledWidth, layout.height), {
      x: scaledWidth - 615, y: 0, w: 615, h: 561,
    });
    const operations = [];
    const source = createImage(width, height, operations);
    const frame = prepareOcrFrame(source);
    assert.deepEqual(frame.getSize(), { width: scaledWidth, height: 1080 });
    assert.deepEqual(operations, height === 1080 ? [] : [['resize', scaledWidth, 1080]]);
    if (height === 1080) assert.equal(frame, source);
  });

  test(width + '×' + height + ' 商人与背包使用居中画布，窄屏不拉伸', () => {
    assert.deepEqual(getOcrFrameLayout(width, height, true), { scaledWidth, height: 1080, offsetX, canvasWidth: canvas });
    const operations = [];
    const source = createImage(width, height, operations);
    const frame = prepareOcrFrame(source, true);
    assert.deepEqual(frame.getSize(), { width: canvas, height: 1080 });
    const expected = height === 1080 ? [] : [['resize', scaledWidth, 1080]];
    if (offsetX) expected.push(['crop', offsetX, 0, canvas, 1080]);
    assert.deepEqual(operations, expected);
    if (!expected.length) assert.equal(frame, source);
  });
}

test('背包边缘在原画布定位，测得的网格框统一映射到 1080p', () => {
  const reference = { x: 880, y: 516, w: 124, h: 63 };
  for (const { width, height } of resolutions) {
    const operations = [];
    const source = centerOcrFrame(createImage(width, height, operations)).getSize();
    const target = { width: Math.round(source.width * 1080 / height), height: 1080 };
    const scale = height / 1080;
    const box = Object.fromEntries(Object.entries(reference).map(([key, value]) => [key, Math.round(value * scale)]));
    assert.deepEqual(mapOcrBox(box, source, target), reference);
    const offset = Math.round((width - source.width) / 2);
    assert.deepEqual(operations, offset ? [['crop', offset, 0, source.width, height]] : []);
  }
});

test('16:10 商人画布保留原像素，以等宽补边对齐固定槽位', () => {
  const width = 1728, height = 1080, pad = 96;
  const pixels = Buffer.alloc(width * height * 4, 0xe1);
  const original = { getSize: () => ({ width, height }), toBitmap: () => pixels };
  const frame = prepareTraderOcrFrame(original, (bytes, size) => ({ bytes, size }));
  assert.deepEqual(frame.size, { width: 1920, height: 1080 });
  for (const y of [0, 539, 1079]) {
    const row = frame.bytes.subarray(y * 1920 * 4, (y + 1) * 1920 * 4);
    assert.deepEqual(row.subarray(0, pad * 4), Buffer.alloc(pad * 4));
    assert.deepEqual(row.subarray(pad * 4, (width + pad) * 4), Buffer.alloc(width * 4, 0xe1));
    assert.deepEqual(row.subarray((width + pad) * 4), Buffer.alloc(pad * 4));
  }
});

test('缩小后的单像素边缘裁剪仍落在有效画布内', () => {
  assert.deepEqual(mapOcrBox({ x: 3839, y: 2159, w: 1, h: 1 },
    { width: 3840, height: 2160 }, { width: 1920, height: 1080 }),
  { x: 1919, y: 1079, w: 1, h: 1 });
});
