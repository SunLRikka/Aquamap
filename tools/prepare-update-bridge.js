'use strict';

const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');

// 在 ASAR 校验后、ZIP 和 files.json 生成前调用。保留归档原始字节供增量复用。
function prepareBridge(resources, pkg) {
  const archive = path.join(resources, 'app.asar');
  const payload = path.join(resources, 'app.pak');
  const appDir = path.join(resources, 'app');
  const hasArchive = fs.existsSync(archive);
  if (hasArchive && fs.existsSync(payload)) throw new Error('Ambiguous application archives');
  const meta = JSON.parse(asar.extractFile(hasArchive ? archive : payload, 'package.json').toString());
  if (meta.name !== pkg.name || meta.version !== pkg.version || meta.main !== 'main.js') {
    throw new Error('Application metadata mismatch, rebuild before packaging');
  }
  const { name, productName, version } = pkg;
  fs.mkdirSync(appDir, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'update-boot.cjs'), path.join(appDir, 'boot.cjs'));
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name, productName, version, main: 'boot.cjs' }));
  if (hasArchive) fs.renameSync(archive, payload);
}

if (require.main === module) {
  prepareBridge(path.resolve(__dirname, '../dist/win-unpacked/resources'), require('../package.json'));
}
module.exports = { prepareBridge };
