'use strict';

const fs = require('node:fs/promises');

const OBSERVATION_MS = 120_000;
const NOTICE_COOLDOWN_MS = 10 * 60_000;

function screenshotKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  return /^(?:PrintScreen|F(?:[1-9]|1[0-2])|Key[A-Z]|Digit[0-9]|Numpad[0-9])$/.test(key) ? key : null;
}

async function directoryHealth(path, open = fs.opendir) {
  if (!path) return { path: '', status: 'unset' };
  try {
    const dir = await open(path);
    await dir.close();
    return { path, status: 'ok' };
  } catch (error) {
    return { path, status: ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'missing' : 'unreadable' };
  }
}

function createInputActivity() {
  let raid = null;
  let sources = null;
  let since = 0;
  let lastShot = 0;
  let firstCoordinate = 0;
  let lastCoordinate = 0;
  let coordinateCount = 0;
  let lastNotice = -Infinity;

  return {
    observe({ now, raidId, sourceId, healthy, shotAt = 0, coordinate = false, recognizing = false }) {
      if (sources !== sourceId || raid !== raidId) {
        sources = sourceId;
        raid = raidId;
        since = now;
        lastShot = firstCoordinate = lastCoordinate = coordinateCount = 0;
      }
      if (recognizing || (lastCoordinate && now - lastCoordinate >= OBSERVATION_MS)) {
        firstCoordinate = lastCoordinate = coordinateCount = 0;
      }
      if (recognizing) {
        since = now;
        return null;
      }
      if (shotAt && shotAt >= since) {
        lastShot = Math.max(lastShot, shotAt);
        if (coordinate && shotAt > lastCoordinate) {
          firstCoordinate ||= shotAt;
          lastCoordinate = shotAt;
          coordinateCount++;
        }
      }
      if (!healthy || now - lastNotice < NOTICE_COOLDOWN_MS) return null;
      const issue = raid && !lastShot && now - since >= OBSERVATION_MS ? 'no-shots'
        : !raid && coordinateCount >= 3 && lastCoordinate - firstCoordinate >= OBSERVATION_MS
          && now - lastCoordinate < OBSERVATION_MS ? 'no-raid' : null;
      if (issue) lastNotice = now;
      return issue;
    },
  };
}

function screenshotInterval(min, max) {
  const clamp = (value, fallback) => Number.isFinite(value) ? Math.max(3, Math.min(120, Math.round(value))) : fallback;
  const low = Math.min(119, clamp(min, 6));
  return [low, Math.max(low + 1, clamp(max, 10))];
}

function normalizeGameInputSettings(config) {
  const [experimentalScreenshotMin, experimentalScreenshotMax] = screenshotInterval(
    config.experimentalScreenshotMin, config.experimentalScreenshotMax);
  const playerAvatar = typeof config.playerAvatar === 'string' && config.playerAvatar.length <= 100_000
    && /^data:image\/webp;base64,[\w+/=]+$/.test(config.playerAvatar) ? config.playerAvatar : '';
  return {
    gameScreenshotKey: screenshotKey(config.gameScreenshotKey),
    gameInputSetupDone: config.gameInputSetupDone === true,
    experimentalScreenshot: config.experimentalScreenshot === true && config.experimentalScreenshotConsent === true,
    experimentalScreenshotConsent: config.experimentalScreenshotConsent === true,
    experimentalScreenshotMin,
    experimentalScreenshotMax,
    playerAvatar,
  };
}

module.exports = { createInputActivity, directoryHealth, screenshotKey, screenshotInterval, normalizeGameInputSettings };
