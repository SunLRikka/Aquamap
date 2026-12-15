'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createDoublePress } = require('./raid-experience-state');
const { readRaidPng } = require('./raid-screenshot-job');
const { setTimeout: delay } = require('node:timers/promises');
const { recognizeRaidExtracts } = require('./raid-extracts');
const { RAID_EXTRACT_SIZE } = require('./ocr-frame');

// The watcher can fire after the PNG header is present but before the game closes the file.
async function readCompleteRaidPng(file) {
  for (let tries = 0; tries < 4; tries++) {
    const bytes = await readRaidPng(file).catch(() => null);
    if (bytes?.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND') return bytes;
    if (tries < 3) await delay(45);
  }
  return null;
}

function createRaidExtractCapture({ getContext, getExtracts, getTransits, isForeground, ensureReady, request, decodeImage,
  tempRoot, publish, retainFailure, log = () => {}, now = Date.now, read = readCompleteRaidPng,
  schedule = setTimeout, cancel = clearTimeout }) {
  // On December 12, 2026, the game PNG reached the watcher about 2.4 s
  // after OO. Leave enough time for PNG encoding and watcher dispatch.
  const shotWindowMs = 3000;
  const liveWindowMs = 1500;
  let active;
  const readsInFlight = new Map();

  function current(job) {
    const context = getContext();
    return active === job && context?.mapId === job.mapId && context?.startedAt === job.startedAt
      && context?.session === job.session && context?.directory === job.directory;
  }

  function invalidate() {
    hotkey.reset();
    if (active) {
      cancel(active.timer);
      active = null;
    }
  }

  const hotkey = createDoublePress({ now, enabled: () => !!getContext(), trigger: () => {
    if (active) cancel(active.timer);
    const context = getContext();
    if (!context) return;
    const job = { ...context, at: now() };
    active = job;
    job.timer = schedule(() => { if (!job.shot) void run(job, 'live'); }, 350);
  } });

  function queueScreenshot(info) {
    const job = active;
    if (!job || !current(job) || job.shot || !job.directory || typeof info?.path !== 'string'
        || typeof info.dir !== 'string' || path.resolve(info.dir) !== path.resolve(job.directory)
        || !/\.png$/i.test(info.path) || info.at < job.at || now() - job.at > shotWindowMs) return false;
    cancel(job.timer);
    const file = info.path;
    const input = Promise.resolve().then(() => read(file)).catch(() => null);
    job.shot = true;
    readsInFlight.set(file, input);
    void input.then(() => { if (readsInFlight.get(file) === input) readsInFlight.delete(file); });
    void run(job, 'file', input, file);
    return true;
  }

  async function waitForRead(file) {
    await readsInFlight.get(file);
  }

  async function run(job, source, input, screenshot) {
    const live = source === 'live';
    if (live && job.liveStarted) return;
    if (live) job.liveStarted = true;
    const canPublish = () => current(job) && (!live || !job.filePublished);
    const canDispatch = () => canPublish() && (!live || now() - job.at <= liveWindowMs);
    let bytes, scratch, file, inputFile, attempted = false;
    let attempts = 0;
    try {
      if (!canDispatch()) return;
      const extracts = getExtracts(job.mapId);
      let transitIds;
      const recognize = (image, result) => {
        transitIds = undefined;
        return recognizeRaidExtracts({ ...image, extracts, origin: { x: 0, y: 0 }, ocrBox: () => result,
          transits: getTransits?.(job.mapId), onTransits: ids => { transitIds = ids; } });
      };
      if (!extracts?.length) return;
      // The watcher only forwards new local game PNGs. The foreground check applies to live pixels.
      if (live && await isForeground() !== true) return;
      bytes = await input;
      if (!live && !bytes) return;
      if (!canDispatch() || !await ensureReady() || !canDispatch()) return;
      await fs.mkdir(tempRoot, { recursive: true });
      scratch = await fs.mkdtemp(path.join(tempRoot, 'extracts-'));
      file = path.join(scratch, 'region.png');
      const call = async args => {
        const reply = JSON.parse(await request(JSON.stringify(args), 6000, canDispatch));
        if (reply?.error) throw new Error(reply.error);
        return reply;
      };
      let image, result, entries = [];
      if (live) {
        // Retry against a later frame if the first capture saw an incomplete
        // HUD. The shared queue must never dispatch either capture late.
        for (const name of ['region.png', 'region-retry.png']) {
          if (!canDispatch() || (attempts && await isForeground() !== true)) break;
          file = path.join(scratch, name);
          attempted = true;
          attempts++;
          result = await call({ raidHud: RAID_EXTRACT_SIZE, captureFile: file });
          if (!result || !canPublish()) return;
          try {
            image = await decodeImage(await fs.readFile(file));
            if (image) entries = await recognize(image, result);
          } finally {
            await fs.unlink(file).catch(() => {});
          }
          if (entries.length) break;
        }
      } else {
        inputFile = path.join(scratch, 'capture.png');
        await fs.writeFile(inputFile, bytes, { flag: 'wx' });
        attempted = true;
        result = await call({ raidHud: RAID_EXTRACT_SIZE, file: inputFile, captureFile: file });
        if (!result || !canPublish()) return;
        image = await decodeImage(await fs.readFile(file));
        if (image) entries = await recognize(image, result);
      }
      if (!image && screenshot) await retainFailure?.(screenshot, bytes, '撤离截图解码失败');
      if (!image || !canPublish()) return;
      if (entries.length) {
        if (!live) job.filePublished = true;
        publish({ mapId: job.mapId, entries, ...(transitIds?.length ? { transitIds } : {}) });
      }
      const lines = Array.isArray(result?.lines) ? result.lines.length : 0;
      const duration = now() - job.at;
      const sampleCount = live ? ' · ' + attempts + ' 次采集' : ` · 截图 ${JSON.stringify(path.basename(screenshot))}`;
      log([entries.length + ' 个点', source, 'map=' + job.mapId,
        image.width + '×' + image.height, duration + 'ms', 'OCR ' + lines + ' 行'].join(' · ') + sampleCount);
    } catch {
      if (attempted && current(job)) {
        log(`识别失败 · ${source} · map=${job.mapId}${screenshot ? ` · 截图 ${JSON.stringify(path.basename(screenshot))}` : ''}`);
        if (screenshot) await retainFailure?.(screenshot, bytes, '撤离识别失败');
      }
    } finally {
      if (file) await fs.unlink(file).catch(() => {});
      if (inputFile) await fs.unlink(inputFile).catch(() => {});
      if (scratch) await fs.rmdir(scratch).catch(() => {});
      if (!live) {
        if (!job.filePublished && current(job)) void run(job, 'live');
      }
    }
  }

  return { hotkey, invalidate, queueScreenshot, waitForRead };
}

module.exports = { createRaidExtractCapture };
