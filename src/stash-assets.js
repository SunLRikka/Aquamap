'use strict';

const CURRENCIES = { '₽': 'rub', '$': 'usd', '€': 'eur' };

function parseStashBalances(reply) {
  const lines = reply?.lines;
  const text = (Array.isArray(lines) ? lines.filter(row => Number(row.confidence) >= .86)
    .map(row => row.text).join(' ') : String(reply || '')).normalize('NFKC');
  const matches = Object.entries(CURRENCIES).map(([symbol, key]) => {
    const escaped = symbol === '$' ? '\\$' : symbol;
    const numbers = [...text.matchAll(new RegExp(escaped + '\\s*(\\d{1,3}(?:[ ,.]\\d{3})+|\\d+)(?![\\d/])', 'gu'))];
    if (numbers.length !== 1) return [key, null];
    return [key, Number(numbers[0][1].replace(/[ ,.]/g, ''))];
  });
  const snapshot = Object.fromEntries(matches);
  return matches.every(([, value]) => Number.isSafeInteger(value)) ? snapshot : null;
}

function validStashBalances(snapshot) {
  return snapshot === null || Boolean(snapshot && Object.values(CURRENCIES).every(key =>
    Number.isSafeInteger(snapshot[key]) && snapshot[key] >= 0));
}

function stashUnitValue(item, mode) {
  const prices = item?.p?.[mode] || item?.p?.regular;
  if (!prices) return 0;
  return Math.max(0, Number(prices.last) || 0, ...Object.values(prices.sell || {}).map(entry => Number(entry?.p ?? entry?.price ?? entry) || 0));
}

function stashSubtotal(unitPrice, stackCount) {
  return unitPrice * stackCount;
}

module.exports = { parseStashBalances, validStashBalances, stashUnitValue, stashSubtotal };
