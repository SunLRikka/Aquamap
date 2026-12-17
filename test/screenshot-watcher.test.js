'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ScreenshotWatcher } = require('../src/screenshot-watcher');
const { defaultScreenshotDir, resolveScreenshotDir } = require('../src/screenshot-path');

const screenshot = '2026-09-07[23-05]_58.02, 1.75, 49.47_0.01518, 0.90924, -0.03197, 0.41476_15.47 (0).png';

test('Electron documents redirection and explicit screenshot setting have deterministic precedence', () => {
  const documents = path.join(os.homedir(), 'OneDrive', '我的文档');
  const expected = path.join(documents, 'Escape from Tarkov', 'Screenshots');
  assert.equal(defaultScreenshotDir(documents), expected);
  assert.equal(resolveScreenshotDir({ screenshotsPath: '   ' }, documents), expected);
  assert.equal(resolveScreenshotDir({ screenshotsDir: path.resolve('legacy') }, documents), expected);
  assert.equal(resolveScreenshotDir({ screenshotsPath: 'future/custom-shots' }, documents), path.resolve('future/custom-shots'));
});

test('onAny and onPosition bind to the same screenshot even when the listener switches directories', async () => {
  const oldDir = fs.mkdtempSync(path.join(__dirname, 'tmp-shots-old-'));
  const newDir = fs.mkdtempSync(path.join(__dirname, 'tmp-shots-new-'));
  const oldFile = path.join(oldDir, screenshot);
  const newFile = path.join(newDir, screenshot);
  const events = [];
  let switched;
  const watch = new ScreenshotWatcher(oldDir, info => events.push(info), null, info => {
    events.push(info);
    if (info.dir === oldDir) switched = watch.setDir(newDir);
  });
  try {
    await watch.start();
    fs.writeFileSync(oldFile, 'fake PNG sufficient for file discovery');
    await watch.rescan(false);
    assert.equal(events.length, 2);
    assert.equal(events[0].fileCreatedAt, fs.statSync(oldFile).birthtimeMs);
    for (const event of events) {
      assert.equal(event.file, screenshot);
      assert.equal(event.dir, oldDir);
      assert.equal(event.path, oldFile);
      assert.equal(event.at, events[0].at);
    }
    await switched;
    assert.equal(await watch.latest(), null);
    fs.writeFileSync(newFile, 'second screenshot');
    await watch.rescan(false);
    assert.equal(events[2].path, newFile);
    assert.equal(events[3].path, newFile);
    assert.equal((await watch.latest()).path, newFile);
  } finally {
    watch.stop();
    for (const file of [oldFile, newFile]) if (fs.existsSync(file)) fs.unlinkSync(file);
    for (const dir of [oldDir, newDir]) fs.rmdirSync(dir);
  }
});
