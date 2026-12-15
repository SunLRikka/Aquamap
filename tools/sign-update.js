'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createPrivateKey, createPublicKey, generateKeyPairSync, sign } = require('node:crypto');
const { hashFile } = require('../src/update-delta');
const { MANIFEST_NAME, PUBLIC_KEY, VERSION, validAssetName, verifyManifest } = require('../src/update-signature');

const defaultKey = path.join(process.env.LOCALAPPDATA || os.homedir(), 'SunMap', 'release-signing', 'sunmap-ed25519-private.pem');

async function run([command, version, directory, keyFile = defaultKey]) {
  if (command === 'generate' && !version) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    fs.mkdirSync(path.dirname(defaultKey), { recursive: true, mode: 0o700 });
    fs.writeFileSync(defaultKey, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
    console.log(defaultKey);
    console.log(publicKey.export({ type: 'spki', format: 'pem' }));
    return;
  }
  if (command !== 'sign' || !VERSION.test(version) || !directory) {
    throw new Error('用法：node tools/sign-update.js generate | sign <版本> <资产目录> [私钥文件]');
  }
  const key = createPrivateKey(process.env.SUNMAP_UPDATE_SIGNING_KEY || fs.readFileSync(keyFile));
  if (key.asymmetricKeyType !== 'ed25519' || createPublicKey(key).export({ type: 'spki', format: 'pem' }).trim() !== PUBLIC_KEY.trim()) {
    throw new Error('签名私钥与客户端公钥不匹配');
  }
  const assets = [];
  for (const name of fs.readdirSync(directory).sort()) {
    if (!validAssetName(name, version)) continue;
    const file = path.join(directory, name);
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error('签名资产必须是文件');
    assets.push({ name, size: stat.size, sha256: await hashFile(file) });
  }
  const payload = JSON.stringify({ schema: 1, version, assets });
  const envelope = { payload, signature: sign(null, Buffer.from(payload), key).toString('base64') };
  verifyManifest(envelope, version);
  fs.writeFileSync(path.join(directory, MANIFEST_NAME), JSON.stringify(envelope) + '\n');
  console.log(`已签名 ${assets.length} 个更新资产`);
}

run(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
