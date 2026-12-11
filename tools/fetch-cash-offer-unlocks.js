'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SOURCE = 'https://json.tarkov.dev';
const MODES = { regular: 'regular', pve: 'pve', pvps: 'pvp-season' };

function collectCashOffers(economy, upstreamByMode) {
  const traders = [];
  const byMode = {};
  for (const mode of Object.keys(MODES)) {
    const byItem = new Map(Object.values(upstreamByMode[mode]?.items || {}).map(item => [item.id, item]));
    byMode[mode] = {};
    for (const item of economy.items) {
      const upstream = byItem.get(item.id);
      if (!item.p?.[mode] || !upstream) continue;
      const rows = [];
      for (const offer of upstream.buyFor || upstream.buyFromTrader || []) {
        const traderId = offer.vendor?.id || offer.trader;
        const rubles = offer.priceRUB ?? offer.price;
        if (!traderId || !Number.isFinite(rubles) || rubles <= 0) continue;
        if (!traders.includes(traderId)) traders.push(traderId);
        const row = [traders.indexOf(traderId), rubles, offer.minTraderLevel ?? null];
        if (Object.hasOwn(offer, 'taskUnlock')) row.push(offer.taskUnlock);
        rows.push(row);
      }
      if (rows.length) byMode[mode][item.id] = rows;
    }
  }
  return { traders, byMode };
}

async function generate() {
  const dataDir = path.join(__dirname, '..', 'data');
  const economy = JSON.parse(fs.readFileSync(path.join(dataDir, 'economy-dump.json'), 'utf8'));
  const upstream = Object.fromEntries(await Promise.all(Object.entries(MODES).map(async ([mode, upstreamMode]) => {
    const response = await fetch(`${SOURCE}/${upstreamMode}/items`, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`${upstreamMode} HTTP ${response.status}`);
    const { data } = await response.json();
    if (!data?.items || Object.keys(data.items).length === 0) throw new Error(`${upstreamMode} has no items`);
    return [mode, data];
  })));
  const { traders, byMode } = collectCashOffers(economy, upstream);
  const counts = Object.fromEntries(Object.entries(byMode).map(([mode, items]) => [mode,
    Object.values(items).reduce((total, rows) => total + rows.length, 0)]));
  if (Object.values(counts).some(count => count === 0)) throw new Error('No cash offers found in a mode');
  const header = {
    schemaVersion: 1, source: SOURCE, fetchedAt: new Date().toISOString(), economyFetchedAt: economy.fetchedAt, traders,
  };
  const sections = Object.entries(byMode).map(([mode, items]) => `    ${JSON.stringify(mode)}: {\n` +
    Object.entries(items).sort(([a], [b]) => a.localeCompare(b)).map(([id, rows]) =>
      `      ${JSON.stringify(id)}: ${JSON.stringify(rows)}`).join(',\n') + '\n    }');
  const json = JSON.stringify(header, null, 2).replace(/\n}$/, ',\n  "byMode": {\n') + sections.join(',\n') + '\n  }\n}\n';
  fs.writeFileSync(path.join(dataDir, 'cash-offer-unlocks.json'), json);
  console.log(counts);
}

if (require.main === module) generate().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { collectCashOffers };
