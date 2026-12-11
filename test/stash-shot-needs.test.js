'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { requiresFirOnly } = require('../src/stash-shot-needs');

test('仓库智能过滤只在所有当前需求均需 FIR 时使用带√数量', () => {
  const fir = { count: 2, fir: true }, ordinary = { count: 3, fir: false };
  assert.equal(requiresFirOnly([fir, { count: 1, foundInRaid: true }], []), true);
  assert.equal(requiresFirOnly([], [fir]), true);
  assert.equal(requiresFirOnly([fir, ordinary], []), false);
  assert.equal(requiresFirOnly([fir], [ordinary]), false);
  assert.equal(requiresFirOnly([fir, { count: 0 }], []), true);
  assert.equal(requiresFirOnly([], []), false);
});
