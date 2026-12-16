'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { traits } = require('../data/traits-dump.json');
const { hideout } = require('../data/market-dump.json');

const upstream = 'https://www.eftarkov.com';
const datasets = [
  ['hideout', 'hideout-icons', hideout.modules],
  ['traits', 'trait-icons', traits],
];

async function main() {
  const missing = [];
  for (const [source, folder, rows] of datasets) {
    const dir = path.join(__dirname, '..', 'data', folder);
    await fs.mkdir(dir, { recursive: true });
    for (const { id } of rows) {
      if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('Invalid icon ID: ' + id);
      const file = path.join(dir, id + '.webp');
      try {
        await fs.access(file);
      } catch {
        const response = await fetch(upstream + '/uploads/' + source + '/' + id + '.webp',
          { signal: AbortSignal.timeout(15000) });
        if (!response.ok) { missing.push(source + '/' + id + ': HTTP ' + response.status); continue; }
        const image = Buffer.from(await response.arrayBuffer());
        if (image.toString('ascii', 0, 4) !== 'RIFF' || image.toString('ascii', 8, 12) !== 'WEBP') {
          missing.push(source + '/' + id + ': invalid WebP'); continue;
        }
        await fs.writeFile(file, image);
      }
    }
  }
  console.log(missing.length ? missing.join('\n') : 'All library icons cached');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
