'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('主地图人物箭头保留基准尺寸并限制远近缩放', async () => {
  const { positionMarkerSize } = await import('../renderer/common/map-view.js');
  for (const base of [7, 23]) {
    assert.equal(positionMarkerSize(base, 1, 1), base);
    assert.equal(positionMarkerSize(base, 100, 1), base * 1.12);
    assert.equal(positionMarkerSize(base, 0.001, 1), base * 0.82);
  }
});

test('玩家与队友的倍率在主图和雷达均生效', async () => {
  const { positionMarkerSize } = await import('../renderer/common/map-view.js');
  for (const mini of [false, true]) {
    for (const base of [5, 9, 7, 23]) {
      for (const zoom of [0.1, 1, 10]) {
        const normal = positionMarkerSize(base, zoom, 1, mini);
        if (mini) assert.equal(normal, base);
        assert.equal(positionMarkerSize(base, zoom, 0.6, mini), normal * 0.6);
        assert.equal(positionMarkerSize(base, zoom, 1.5, mini), normal * 1.5);
      }
    }
  }
});
