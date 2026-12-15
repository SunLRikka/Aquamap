'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const names = require('../renderer/common/display-names');
const { attachMapGuides } = require('../src/wiki-guides');

test('译名文本可往返，使用稳定键，且可切换回原名', t => {
  t.after(() => names.setNameScheme());
  const task = { id: 'example', name: '新手上路', wiki: 'https://escapefromtarkov.fandom.com/wiki/First_in_Line' };
  const place = names.placeKey('customs', '宿舍');
  const text = ['boss/reshala = 沙拉哥', 'task/example = 第一课', place + ' = 宿舍楼'].join('\n');
  const config = names.readNameSchemes({ active: '小队', schemes: [{ name: '小队', text }] });
  assert.deepEqual(config, { active: '小队', schemes: [{ name: '小队', text }] });
  names.setNameScheme(config);
  assert.equal(names.bossName('reshala'), '沙拉哥');
  assert.equal(names.taskName(task), '第一课');
  assert.equal(names.locationName('customs', '宿舍'), '宿舍楼');
  names.setNameScheme({ ...config, active: 'original' });
  assert.equal(names.bossName('reshala'), 'Reshala');
  assert.equal(names.bossName('cultist-priest'), 'Cultist Priest');
  assert.equal(names.taskName(task), 'First in Line');
  assert.equal(names.mapName('customs', '海关', 'customs'), 'Customs');
  assert.equal(names.locationName('customs', '宿舍'), '宿舍');
});

test('译名解析拒绝重复、控制字符、HTML 和越界输入', () => {
  for (const text of ['boss/reshala = <a>', 'boss/reshala = a\u202eb', 'boss/reshala = ' + '塔'.repeat(49),
    'boss/reshala = a\nboss/reshala = b', 'boss/reshala = ' + 'a'.repeat(160001)]) {
    assert.throws(() => names.parseNameEntries(text));
  }
  assert.equal(names.parseNameEntries('boss/reshala = ' + '😀'.repeat(48)).size, 1);
  assert.throws(() => names.parseNameEntries(Array.from({ length: 1001 }, (_, i) => `task/${i} = 名`).join('\n')));
});

test('撤离截图保留原始 Wiki 地图和标记来源', async () => {
  const { wikiLinks } = await import('../renderer/common/wiki-links.js');
  const id = '55f2d3fd4bdc2d5f408b4567';
  const marker = '6a9d3d7308b21ba019c37001';
  const position = { x: 1, y: 2, z: 3 };
  const exit = { name: '3号门', position };
  const wikiEn = 'https://escapefromtarkov.fandom.com/wiki/Factory#Extractions';
  attachMapGuides({ id, extracts: [exit] }, [{ id: marker, position, kind: 'extract', name: exit.name, wikiEn }]);
  const wikiZh = 'https://www.eftarkov.com/map/' + id + '?marker=' + marker;
  assert.equal(exit.wikiDetails.wikiZh, wikiZh);
  assert.deepEqual(wikiLinks({ zh: exit.wikiDetails.wikiZh, en: exit.wikiDetails.wikiEn, sourcesOnly: true })
    .map(link => link.url), [wikiZh, wikiEn]);
});
