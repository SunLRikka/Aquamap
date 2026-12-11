'use strict';

// The numeric badge occupies the lower right corner of the hexagon. Scale the
// crop with the height of the screenshot, as for the icon itself.
function badgeBox(width, height, center, wide = false) {
  const scale = height / 1440;
  const x = Math.max(0, Math.round(center + (wide ? 20 : 8) * scale));
  const y = Math.round(height * 1357 / 1440);
  return { x, y, w: Math.max(1, Math.min(width - x, Math.round((wide ? 58 : 48) * scale))), h: Math.round(23 * scale) };
}

// The game uses a slashed zero and angular digits. Match both glyphs together
// so a stray digit or the dim version watermark cannot imply a facility level.
// Templates are normalized to the game's 17-pixel badge height. OCR handles
// other levels or layouts when these shapes do not match confidently.
// The fallback strips are matched on their original grid, including the gap
// between the two glyphs. Sample brightness at each cell rather than rescale
// the whole screenshot, which keeps this inexpensive and channel-order agnostic.
const zero = [
  '.########.', '##########', '##......##', '##.....###', '##.....###', '##....#.##',
  '##...#..##', '##..#...##', '##..#...##', '##.#....##', '##.#....##', '###.....##',
  '###.....##', '###.....##', '##......##', '##########', '.########.',
];
const digits = {
  1: ['.....##.....','....###.....','...####.....','..##.##.....','.....##.....','.....##.....','.....##.....','.....##.....','.....##.....','.....##.....','.....##.....','.....##.....','.....##.....','.....##.....','.....##.....','..#######...','..#######...'],
  2: ['.#########..','###########.','.........##.','..........#.','..........#.','..........#.','.........##.','........###.','.......###..','......###...','....###.....','...###......','..###.......','.###........','##..........','############','############'],
  3: ['###########.','###########.','........##..','.......##...','......##....','....###.....','...###......','...######...','...#######..','.........##.','..........#.','..........#.','..........#.','..........#.','.........##.','###########.','##########..'],
};

function readBadge(width, height, bitmap, center) {
  const scale = height / 1440;
  // At less than one physical pixel per template cell, use the OCR crop.
  if (scale < .75 || !Number.isFinite(center)) return null;
  function matches(rows, x, y) {
    let hits = 0, misses = 0, extras = 0;
    for (let dy = 0; dy < rows.length; dy++) {
      for (let dx = 0; dx < rows[dy].length; dx++) {
        const px = Math.round(x + dx * scale), py = Math.round(y + dy * scale);
        if (px < 0 || px >= width || py < 0 || py >= height) return 0;
        const i = (py * width + px) * 4;
        const bright = Math.min(bitmap[i], bitmap[i + 1], bitmap[i + 2]) > 155;
        if (rows[dy][dx] === '#') { if (bright) hits++; else misses++; }
        else if (bright) extras++;
      }
    }
    return 2 * hits / (2 * hits + misses + extras || 1);
  }
  let best = null;
  for (let dx = 7; dx <= 30; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      const x = center + dx * scale, y = (1360 + dy) * scale;
      const zeroScore = matches(zero, x, y);
      if (zeroScore < .55) continue;
      const scores = Object.entries(digits).map(([level, rows]) => ({ level: Number(level), score: matches(rows, x + 15 * scale, y) })).sort((a, b) => b.score - a.score);
      const [first, second] = scores;
      const score = (zeroScore + first.score) / 2;
      if (first.score >= .65 && first.score - second.score >= .13 && (!best || score > best.score)) best = { level: first.level, score };
    }
  }
  return best && best.score >= .65 ? best.level : null;
}

module.exports = { badgeBox, readBadge };
