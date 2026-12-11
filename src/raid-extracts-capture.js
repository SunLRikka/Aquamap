'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createDoublePress } = require('./raid-experience-state');
const { readRaidPng } = require('./raid-screenshot-job');
const { setTimeout: delay } = require('node:timers/promises');
const { getRaidExtractBox, recognizeRaidExtracts } = require('./raid-extracts');

// The watcher can fire after the PNG header is present but before the game closes the file.
async function readCompleteRaidPng(file) {
  for (let tries = 0; tries < 4; tries++) {
    const bytes = await readRaidPng(file).catch(() => null);
    if (bytes?.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND') return bytes;
    if (tries < 3) await delay(45);
  }
  return null;
}

function createRaidExtractCapture({ getContext, getExtracts, isForeground, ensureReady, request, decodeImage,
  tempRoot, publish, log = () => {}, now = Date.now, read = readCompleteRaidPng,
  schedule = setTimeout, cancel = clearTimeout }) {
  const shotWindowMs = 1000;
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
    void run(job, 'file', input);
    return true;
  }

  async function waitForRead(file) {
    await readsInFlight.get(file);
  }

  async function run(job, source, input) {
    const live = source === 'live';
    if (live && job.liveStarted) return;
    if (live) job.liveStarted = true;
    const canPublish = () => current(job) && (!live || !job.filePublished);
    const canDispatch = () => canPublish() && (!live || now() - job.at <= liveWindowMs);
    let scratch, file, attempted = false;
    try {
      if (!canDispatch()) return;
      const extracts = getExtracts(job.mapId);
      if (!extracts?.length) return;
      // The watcher only forwards new local game PNGs. The foreground check applies to live pixels.
      if (live && await isForeground() !== true) return;
      const bytes = await input;
      if (!live && !bytes) return;
      if (!canDispatch() || !await ensureReady() || !canDispatch()) return;
      await fs.mkdir(tempRoot, { recursive: true });
      scratch = await fs.mkdtemp(path.join(tempRoot, 'extracts-'));
      file = path.join(scratch, live ? 'region.png' : 'capture.png');
      const call = async args => {
        const reply = JSON.parse(await request(JSON.stringify(args), 6000, canDispatch));
        if (reply?.error) throw new Error(reply.error);
        return reply;
      };
      let image, ocrBox;
      if (live) {
        const { x, y, w, h } = getRaidExtractBox(10000, 10000);
        // The shared OCR queue may wait behind other work. Never capture a late HUD frame.
        attempted = true;
        const reply = await call({ raidScreen: [x, y, w, h], captureFile: file });
        if (!reply || !canPublish()) return;
        image = await decodeImage(await fs.readFile(file));
        ocrBox = () => reply;
      } else {
        image = await decodeImage(bytes);
        if (!image) return;
        await fs.writeFile(file, bytes, { flag: 'wx' });
        attempted = true;
        ocrBox = ({ x, y, w, h }) => call({ file, box: [x, y, w, h] });
      }
      if (!image || !current(job)) return;
      const entries = await recognizeRaidExtracts({ ...image, extracts, origin: live ? { x: 0, y: 0 } : undefined, ocrBox });
      if (entries.length && canPublish()) {
        if (!live) job.filePublished = true;
        publish({ mapId: job.mapId, entries });
      }
      log(`${entries.length} 个点 · ${source} · map=${job.mapId} · ${image.width}×${image.height} · ${now() - job.at}ms`);
    } catch {
      if (attempted && current(job)) log(`识别失败 · ${source} · map=${job.mapId}`);
    } finally {
      if (file) await fs.unlink(file).catch(() => {});
      if (scratch) await fs.rmdir(scratch).catch(() => {});
      if (!live) {
        if (!job.filePublished && current(job)) void run(job, 'live');
      }
    }
  }

  return { hotkey, invalidate, queueScreenshot, waitForRead };
}

module.exports = { createRaidExtractCapture };
