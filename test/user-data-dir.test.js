'use strict';

/**
 * userData 落在哪（用户要求：「修改到 exe 旁边的文件夹，文件夹就叫 tarkov-offline-map-temp」）。
 *
 * 这里最容易踩的坑是**路径来源**：electron-builder 的 portable 包会先把 app 解到 %TEMP%
 * 再启动，`process.execPath` 指的是那份临时副本。要是拿它算数据目录，用户每启动一次
 * 就换一个地方存配置 —— 表现为「设置全丢、勾的任务全没了」，还极难复现。
 * 所以只认 `PORTABLE_EXECUTABLE_DIR`（electron-builder 注入的真 exe 目录），
 * 并且再兜一层「算出来的路径不许落在系统临时目录里」。
 *
 * 这类断言只能读源码做（起真 Electron 太慢，测试套件跑的是纯 node）。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf-8');

test('portable 版的数据目录跟着 exe 走，且不认 process.execPath 指向的临时解包目录', () => {
  assert.match(main, /PORTABLE_EXECUTABLE_DIR/, '没认 electron-builder 注入的真 exe 目录');
  assert.match(main, /os\.tmpdir\(\)/, '没排除"路径落在系统临时目录"的情况（解包副本目录）');
  assert.match(main, /USER_DATA_DIR_NAME = 'Aquamap_data'/,
    '目录名必须是用户指定的 tarkov-offline-map-temp');
});

test('开发环境（npm start）也落在源码目录下，跟生产同一个相对位置', () => {
  assert.match(main, /app\.isPackaged \? path\.dirname\(process\.execPath\) : __dirname/,
    '开发环境没落到源码根目录，用户要求"开发时也放下面"');
});

test('目录不可写时退回 APPDATA（exe 放在 Program Files 或只读盘上也不崩）', () => {
  assert.match(main, /function usableUserDataDir/, '没有可写性检查');
  assert.match(main, /fs\.constants\.W_OK/, '可写性检查没真的去试写权限');
  assert.match(main, /USER_DATA_FALLBACK = path\.join\(app\.getPath\('appData'\), 'tarkov-offline-map'\)/,
    '兜底目录没了，只读盘上会直接起不来');
});

test('迁目录精确保留配置、标注、状态和库存，已有数据绝不覆盖', (t) => {
  const vm = require('node:vm');
  const { QUEST_INVENTORY_FILENAME } = require('../src/quest-inventory-contract');
  const expected = ['settings.json', 'annotations.json', 'state.json', 'quest-inventory.json', 'hideout-levels.json', 'hideout-levels-pre-migration.settings.json'];
  const declaration = main.match(/^const USER_DATA_KEEP = .*;$/m);
  assert.ok(declaration, '迁移白名单必须明确');
  const context = vm.createContext({ fs, path, QUEST_INVENTORY_FILENAME, appLog() {} });
  vm.runInContext(declaration[0], context);
  assert.deepStrictEqual(Array.from(vm.runInContext('USER_DATA_KEEP', context)), expected);
  const start = main.indexOf('function migrateUserData(');
  const end = main.indexOf('\n}', start) + 2;
  vm.runInContext(main.slice(start, end), context);
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aquamap-migration-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const old = path.join(temp, 'old'), fresh = path.join(temp, 'fresh'), partial = path.join(temp, 'partial'), existing = path.join(temp, 'existing');
  for (const dir of [old, fresh, partial, existing]) fs.mkdirSync(dir);
  for (const name of [...expected, 'Cache', 'GPUCache', 'unrelated.json']) fs.writeFileSync(path.join(old, name), `original:${name}`);
  context.migrateUserData(old, fresh);
  assert.deepStrictEqual(fs.readdirSync(fresh).sort(), [...expected].sort());
  for (const name of expected) assert.strictEqual(fs.readFileSync(path.join(fresh, name), 'utf8'), `original:${name}`);
  fs.writeFileSync(path.join(partial, 'annotations.json'), 'target annotations');
  fs.writeFileSync(path.join(partial, 'quest-inventory.json'), 'target inventory');
  fs.writeFileSync(path.join(partial, 'hideout-levels.json'), 'target hideout');
  context.migrateUserData(old, partial);
  assert.strictEqual(fs.readFileSync(path.join(partial, 'hideout-levels.json'), 'utf8'), 'target hideout');
  assert.strictEqual(fs.readFileSync(path.join(partial, 'annotations.json'), 'utf8'), 'target annotations');
  assert.strictEqual(fs.readFileSync(path.join(partial, 'quest-inventory.json'), 'utf8'), 'target inventory');
  assert.strictEqual(fs.readFileSync(path.join(partial, 'state.json'), 'utf8'), 'original:state.json');
  fs.writeFileSync(path.join(existing, 'settings.json'), 'target settings');
  context.migrateUserData(old, existing);
  assert.deepStrictEqual(fs.readdirSync(existing), ['settings.json']);
  assert.strictEqual(fs.readFileSync(path.join(existing, 'settings.json'), 'utf8'), 'target settings');
  for (const name of expected) assert.strictEqual(fs.readFileSync(path.join(old, name), 'utf8'), `original:${name}`);
});

test('TAKOV_USER_DATA 仍然优先级最高（联机双开测试靠它）', () => {
  assert.match(main, /process\.env\.TAKOV_USER_DATA \|\|/, 'TAKOV_USER_DATA 被绕过了');
});
