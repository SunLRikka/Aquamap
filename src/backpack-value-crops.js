'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

// OCR 助手按文件内容解码。直接写原尺寸的无损 24 位 BMP，免去每框重解整张 PNG。
// 截图的 BGRA 与助手的 BGR 通道顺序一致。行对齐和负高度是 BMP 的顶向下存储要求。
function encodeBackpackCrop({ width, height, pixels }, { x, y, w, h }) {
  if (![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0 || w < 1 || h < 1
      || x + w > width || y + h > height || pixels.length !== width * height * 4) {
    throw new RangeError('Invalid backpack OCR crop');
  }
  const stride = Math.ceil(w * 3 / 4) * 4;
  const bmp = Buffer.alloc(54 + stride * h);
  bmp.write('BM');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(w, 18);
  bmp.writeInt32LE(-h, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(stride * h, 34);
  for (let row = 0; row < h; row++) {
    let src = ((y + row) * width + x) * 4;
    let dst = 54 + row * stride;
    for (let col = 0; col < w; col++, src += 4, dst += 3) {
      bmp[dst] = pixels[src];
      bmp[dst + 1] = pixels[src + 1];
      bmp[dst + 2] = pixels[src + 2];
    }
  }
  return bmp;
}

/** scratch 由调用者独占并在整轮结束后移除。readFile 识别整个裁剪文件。 */
function createBackpackCropReader({ image, scratch, readFile }) {
  let serial = 0;
  return async box => {
    const file = path.join(scratch, `crop-${++serial}.bmp`);
    const bytes = encodeBackpackCrop(image, box);
    const handle = await fs.open(file, 'wx');
    try {
      try { await handle.writeFile(bytes); } finally { await handle.close(); }
      return await readFile(file);
    } finally {
      await fs.unlink(file).catch(() => {});
    }
  };
}

module.exports = { createBackpackCropReader, encodeBackpackCrop };
