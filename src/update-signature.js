'use strict';
const { verify } = require('node:crypto');
const { hashFile } = require('./update-delta');

const MANIFEST_NAME = 'SunMap-update-signature.json';
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA3hWbWYGWyOl1Dw4sygSk01hv3Tv778wzNXeh5v8lQRY=
-----END PUBLIC KEY-----`;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const HASH = /^[a-f0-9]{64}$/;

function validAssetName(name, version) {
  if (name === `SunMap-${version}-win-x64.zip`) return true;
  const suffix = `-to-${version}-win-x64.delta`;
  return typeof name === 'string' && name.startsWith('SunMap-') && name.endsWith(suffix) &&
    VERSION.test(name.slice(7, -suffix.length));
}

function verifyManifest(envelope, version, key = PUBLIC_KEY) {
  if (!envelope || typeof envelope.payload !== 'string' ||
      typeof envelope.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature)) {
    throw new Error('signature-format');
  }
  if (!verify(null, Buffer.from(envelope.payload), key, Buffer.from(envelope.signature, 'base64'))) {
    throw new Error('signature-invalid');
  }
  let manifest;
  try { manifest = JSON.parse(envelope.payload); } catch { throw new Error('signature-format'); }
  if (manifest?.schema !== 1 || !VERSION.test(version) || manifest.version !== version ||
      !Array.isArray(manifest.assets) || !manifest.assets.length || manifest.assets.length > 20) {
    throw new Error('signature-format');
  }
  const entries = new Map();
  for (const entry of manifest.assets) {
    if (!entry || !validAssetName(entry.name, version) || entries.has(entry.name) ||
        !Number.isSafeInteger(entry.size) || entry.size <= 0 ||
        typeof entry.sha256 !== 'string' || !HASH.test(entry.sha256)) {
      throw new Error('signature-format');
    }
    entries.set(entry.name, entry);
  }
  if (!entries.has(`SunMap-${version}-win-x64.zip`)) throw new Error('signature-missing');
  return entries;
}

async function verifySignedFile(file, envelope, version, name, key) {
  const entry = verifyManifest(envelope, version, key).get(name);
  if (!entry) throw new Error('signature-missing');
  if (await hashFile(file) !== entry.sha256) throw new Error('signature-file-mismatch');
}

module.exports = { MANIFEST_NAME, PUBLIC_KEY, VERSION, validAssetName, verifyManifest, verifySignedFile };
