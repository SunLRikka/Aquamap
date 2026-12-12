'use strict';

const OCR_HEIGHT = 1080;
const OCR_CANVAS_WIDTH = OCR_HEIGHT * 16 / 9;
const RAID_EXTRACT_SIZE = [615, 561, OCR_HEIGHT];

function centeredCanvas(width, height) {
  const referenceWidth = height * 16 / 9;
  return {
    offsetX: Math.round(Math.max(0, (width - referenceWidth) / 2)),
    canvasWidth: Math.min(width, Math.round(referenceWidth)),
  };
}

function getOcrFrameLayout(width, height, centered = false) {
  const scaledWidth = Math.max(1, Math.round(width * (OCR_HEIGHT / height)));
  return { scaledWidth, height: OCR_HEIGHT, ...(centered
    ? centeredCanvas(scaledWidth, OCR_HEIGHT)
    : { offsetX: 0, canvasWidth: scaledWidth }) };
}

function prepareOcrFrame(image, centered = false) {
  const { width, height } = image.getSize();
  const layout = getOcrFrameLayout(width, height, centered);
  const resized = height === layout.height ? image
    : image.resize({ width: layout.scaledWidth, height: layout.height, quality: 'best' });
  return layout.canvasWidth === layout.scaledWidth ? resized
    : resized.crop({ x: layout.offsetX, y: 0, width: layout.canvasWidth, height: layout.height });
}

function getRaidExtractBox(width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return null;
  const [hudWidth, hudHeight, referenceHeight] = RAID_EXTRACT_SIZE;
  const w = Math.min(width, Math.max(1, Math.round(height * hudWidth / referenceHeight)));
  const h = Math.max(1, Math.round(height * hudHeight / referenceHeight));
  return { x: width - w, y: 0, w, h };
}

function centerOcrFrame(image) {
  const { width, height } = image.getSize();
  const { offsetX, canvasWidth } = centeredCanvas(width, height);
  return canvasWidth === width ? image : image.crop({ x: offsetX, y: 0, width: canvasWidth, height });
}

function prepareTraderOcrFrame(image, createFromBitmap) {
  const frame = prepareOcrFrame(image, true);
  const { width, height } = frame.getSize();
  if (width === OCR_CANVAS_WIDTH) return frame;
  // Pad narrower views to keep the calibrated merchant slots in the reference coordinates.
  const offsetX = Math.floor((OCR_CANVAS_WIDTH - width) / 2);
  const source = frame.toBitmap();
  const sourceStride = width * 4;
  const targetStride = OCR_CANVAS_WIDTH * 4;
  const pixels = Buffer.alloc(targetStride * height);
  for (let y = 0; y < height; y++) {
    source.copy(pixels, y * targetStride + offsetX * 4, y * sourceStride, (y + 1) * sourceStride);
  }
  return createFromBitmap(pixels, { width: OCR_CANVAS_WIDTH, height });
}

function mapOcrBox(box, source, target) {
  const x = Math.min(target.width - 1, Math.round(box.x * target.width / source.width));
  const y = Math.min(target.height - 1, Math.round(box.y * target.height / source.height));
  const right = Math.round((box.x + box.w) * target.width / source.width);
  const bottom = Math.round((box.y + box.h) * target.height / source.height);
  return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y) };
}

module.exports = { centeredCanvas, getOcrFrameLayout, prepareOcrFrame, centerOcrFrame, prepareTraderOcrFrame, mapOcrBox, getRaidExtractBox, RAID_EXTRACT_SIZE };
