#!/usr/bin/env node
'use strict';
// build/icon.png 是应用图标原稿。只在换图时需要 Python 和 Pillow，打包直接使用已生成资源。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const png = execFileSync('python', ['-c', `
import sys
from PIL import Image
im = Image.open('build/icon.png').convert('RGBA')
if im.width != im.height or im.width < 512:
    raise ValueError('Expected a square PNG of at least 512 pixels')
# 当前 Windows 打包工具会截断图标组里超过 65535 的单帧长度。
# 只对最大一档压缩 RGB 色阶，透明通道和标题栏使用的小图保留原精度。
sizes = [(s, s) for s in (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)]
frames = [im.resize(size, Image.Resampling.LANCZOS) for size in sizes]
rgb = [round(round(x * 31 / 255) * 255 / 31) for x in range(256)]
frames[-1] = frames[-1].point(rgb * 3 + list(range(256)))
im.save('build/icon.ico', sizes=sizes, append_images=frames)
im.resize((160, 160), Image.Resampling.LANCZOS).save('renderer/guide.png', optimize=True)
im.resize((64, 64), Image.Resampling.LANCZOS).save(sys.stdout.buffer, format='PNG', optimize=True)
`], { cwd: root, windowsHide: true });
const chunks = png.toString('base64').match(/.{1,100}/g).map(chunk => `  '${chunk}',`);
fs.writeFileSync(path.join(root, 'src/tray-icon.js'), `\u0027use strict';
// 由 npm run make:icon 生成。打包后 build 目录不可用，内嵌 PNG 防止托盘图标丢失。
const CHUNKS = [
${chunks.join('\n')}
];
const TRAY_ICON_PNG_B64 = CHUNKS.join('');
module.exports = { TRAY_ICON_PNG_B64 };
`);
