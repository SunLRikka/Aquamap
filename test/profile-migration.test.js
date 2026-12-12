const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { importProfile } = require('../src/profile-migration');
const { isProtected } = require('../src/update-apply');
const { isPrivateReleasePath } = require('../tools/make-release-zip');

function setup(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sunmap-import-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const side = path.join(root, 'app/SunMap_data'), fallback = path.join(root, 'roaming/SunMap');
  const migrate = (target = side) => importProfile(target, side, fallback, ['settings.json', 'state.json']);
  function seed(file, value) {
    const name = path.join(root, file);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, value);
  }
  return { root, side, fallback, migrate, seed };
}

test('首次导入优先同级档案，保留原件、库存、标注和 Chromium 本地存储，重启不复写', t => {
  const { root, side, migrate, seed } = setup(t);
  seed('roaming/Aquamap/settings.json', 'roaming');
  const files = ['settings.json', 'annotations.json', 'state.json', 'quest-inventory.json', 'hideout-levels.json',
    'Local Storage/leveldb/000003.log', 'backups/quest-inventory-v1/manifest.json', '自定义/标记.json'];
  for (const f of files) seed('app/Aquamap_data/' + f, f);
  for (const f of ['updates/plan.json', 'GPUCache/cache', 'logs/test.log', 'SingletonLock']) seed('app/Aquamap_data/' + f, 'skip');
  assert.equal(migrate(), true);
  for (const f of files) {
    assert.equal(fs.readFileSync(path.join(side, f), 'utf8'), f);
    assert.equal(fs.readFileSync(path.join(root, 'app/Aquamap_data', f), 'utf8'), f);
  }
  for (const f of ['updates', 'GPUCache', 'logs', 'SingletonLock']) assert.equal(fs.existsSync(path.join(side, f)), false);
  seed('app/SunMap_data/settings.json', 'edited');
  assert.equal(migrate(), false);
  assert.equal(fs.readFileSync(path.join(side, 'settings.json'), 'utf8'), 'edited');
});

for (const dir of ['roaming/Aquamap', 'roaming/tarkov-offline-map', 'app/tarkov-offline-map-temp']) {
  test(`只读安装与旧目录兼容：${dir}`, t => {
    const { fallback, migrate, seed } = setup(t);
    seed('app/Aquamap_data/Cache/junk', 'empty shell');
    seed(`${dir}/state.json`, 'saved');
    assert.ok(migrate(fallback));
    assert.equal(fs.readFileSync(path.join(fallback, 'state.json'), 'utf8'), 'saved');
  });
}

test('磁盘写入中断或校验失败时不留下空存档，下一次启动可重试', t => {
  const { root, side, seed, migrate } = setup(t);
  seed('app/Aquamap_data/settings.json', 'saved');
  const copy = t.mock.method(fs, 'copyFileSync', () => { throw Error('disk full'); });
  assert.throws(migrate, /disk full/);
  assert.equal(fs.existsSync(side), false);
  copy.mock.mockImplementation((_, dest) => fs.writeFileSync(dest, 'bad'));
  assert.throws(migrate, /校验失败/);
  assert.deepEqual(fs.readdirSync(path.join(root, 'app')), ['Aquamap_data']);
  copy.mock.restore();
  assert.ok(migrate());
});

test('不跟随旧档案中指向外部的目录链接', t => {
  const { root, side, seed, migrate } = setup(t);
  seed('app/Aquamap_data/settings.json', 'saved');
  seed('external/other', 'private');
  fs.symlinkSync(path.join(root, 'external'), path.join(root, 'app/Aquamap_data/link'), 'junction');
  assert.throws(migrate, /链接/);
  assert.equal(fs.existsSync(side), false);
});

test('新旧数据、迁移暂存和回滚目录均不允许打包或被更新改写', () => {
  for (const dir of ['SunMap_data', 'Aquamap_data', 'tarkov-offline-map-temp', '.sunmap_data.import-123', '.aquamap-update-rollback-abc', '.sunmap-update-rollback-abc']) {
    assert.ok(isProtected(dir + '/user.bin'), dir);
    assert.ok(isPrivateReleasePath(dir + '/user.bin'), dir);
  }
});

test('程序目录位于旧漫游存档内部时阻止递归导入', t => {
  const { root, fallback, seed } = setup(t);
  seed('roaming/Aquamap/settings.json', 'saved');
  const nested = path.join(root, 'roaming/Aquamap/app/SunMap_data');
  assert.throws(() => importProfile(nested, nested, fallback, ['settings.json']), /旧存档之外/);
  assert.equal(fs.existsSync(nested), false);
});
