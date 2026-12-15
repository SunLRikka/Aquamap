// 校验打包产物里的 app.asar 是否真的含目标版本的代码
//   node tools/verify-asar.js <app.asar 路径>
//
// 分成两类检查：
//   1) 文件清单（用 @electron/asar 列目录）—— 共用的协议文件、ws 依赖、服务端本体都要在（客户端能自己开房）
//   2) 源码字符串（直接搜 asar 字节）—— 功能代码在不在
// 注意：注释里的词也会被搜到（比如解释历史的"纯本地"），所以负面清单只查**用户可见**的形态。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const p = process.argv[2];
const buf = fs.readFileSync(p);
const unpackedDir = p.replace(/app\.asar$/, 'app.asar.unpacked');
const { isPrivateReleasePath, walk, verifyInstallFileCount } = require('./make-release-zip.js');
const { OCR_DIR, LEGACY_DIRS, verifyOcrResources, formatRuntimeSize } = require('./verify-ocr-runtime.js');

let fail = 0;
const ok = (cond, label) => {
  if (!cond) fail++;
  console.log(`${cond ? 'OK  ' : (label.startsWith('不应含') ? 'BAD ' : 'MISS')}  ${label}`);
};

// ---- 1) 文件清单 ----
let files = [];
let asar;
try {
  asar = require('@electron/asar');
  files = asar.listPackage(p).map((f) => f.replace(/\\/g, '/'));
} catch (e) {
  ok(false, `读取 ASAR 清单（${e.message}）`);
}
const hasFile = (suffix) => files.some((f) => f === suffix || f.endsWith(`/${suffix}`));
if (files.length) {
  for (const entry of ['renderer/map.html', 'renderer/splash.html', 'package.json']) {
    const text = asar.extractFile(p, entry).toString('utf8');
    const brandContent = text.replace(/<ul class="about-feats" id="third-party-sources">[\s\S]*?<\/ul>/, '');
    ok(text.includes('林瞳阳地图') && !/淼图|Aqua ?Map|原项目地址|二次开发|1048014387|ifdian|Water_?miao|NepPure/i.test(brandContent),
      `${entry} 使用 SunMap 品牌且没有旧推广入口`);
  }
  const guideArt = ['camera', 'gear', 'pack', 'room', 'story', 'success', 'tasks'].map(name => `renderer/guides/${name}.png`);
  for (const entry of [...guideArt, 'renderer/guide.png', 'src/tray-icon.js', 'data/wiki-guides.json', 'src/wiki-guides.js',
    'src/wiki-guide-schema.js', 'renderer/common/wiki-guides.js', 'renderer/common/label-grid.js',
    'src/story-shot.js', 'src/settings-migration.js']) ok(hasFile(entry), `清单含 ${entry}`);
  ok(hasFile('src/profile-migration.js'), '清单含首次启动存档迁移模块');
  ok(hasFile('server/protocol.js'), '清单含 server/protocol.js（客户端与服务端共用的协议定义）');
  ok(hasFile('node_modules/ws/package.json'), '清单含 node_modules/ws（Electron 主进程没有全局 WebSocket）');
  ok(files.some((f) => f.startsWith('/src/') && f.endsWith('room-client.js')), '清单含 src/room-client.js');
  ok(files.some((f) => f.endsWith('renderer/common/room.js')), '清单含 renderer/common/room.js');
  // 2.6.0 起反过来：客户端要能自己开房（设置页「启动服务端」把 server.js require 进主进程跑），
  // 打包后没有 node/npm，服务端本体不进包就没法开房。Dockerfile/README/测试仍旧不进。
  ok(hasFile('server/server.js'), '清单含 server/server.js（设置页「启动服务端」内嵌跑它）');
  ok(hasFile('server/package.json'), '清单含 server/package.json（server.js 要读它的版本号）');
  ok(!hasFile('server/Dockerfile'), '不应含 server/Dockerfile');
  const forbidden = /(?:^|\/)(?:\.git|\.env(?:\.[^/]+)?|backpack-samples|samples|\.npmrc)(?:\/|$)/i;
  const privateEntry = name => forbidden.test(name) || isPrivateReleasePath(name);
  function countPrivateUnpacked(dir, base = dir) {
    if (!fs.existsSync(dir)) return 0;
    return fs.readdirSync(dir, { withFileTypes: true }).reduce((count, entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink() || privateEntry(path.relative(base, full).replace(/\\/g, '/'))) return count + 1;
      return count + (entry.isDirectory() ? countPrivateUnpacked(full, base) : 0);
    }, 0);
  }
  ok(!files.some(privateEntry), 'ASAR 无本机日志、配置、库存、截图样本或迁移备份路径');
  ok(countPrivateUnpacked(unpackedDir) === 0, 'ASAR 解包目录无私人路径或符号链接');
  const dataEntries = files.filter((name) => name.startsWith('/data/'));
  ok(dataEntries.length > 0, 'ASAR 含离线数据与静态资源');
  ok(!dataEntries.some((name) => asar.statFile(p, name.slice(1).split('/').join(path.sep)).unpacked)
    && !fs.existsSync(path.join(unpackedDir, 'data')), 'ASAR 内的 data/ 全部归档，无散装 data/');
  for (const entry of ['renderer/library.js', 'renderer/backpack-value-overlay.html', 'renderer/common/route-planner.js',
    'src/backpack-value.js', 'src/backpack-value-roi.js', 'src/raid-screenshot-job.js',
    'src/stash-shot-icons.js', 'src/stash-shot-icon-index.json']) {
    ok(hasFile(entry), `清单含 ${entry}`);
  }
  const resources = path.dirname(p);
  for (const entry of ['../SunMap.exe', 'LICENSE-SunMap.txt', 'SunMapWindowState.exe', 'updater/sunmap-updater.exe']) {
    ok(fs.existsSync(path.join(resources, entry)), `资源含 ${entry}`);
  }
  ok(fs.readFileSync(path.join(resources, 'LICENSE-SunMap.txt')).equals(
    fs.readFileSync(path.join(import.meta.dirname, '..', 'LICENSE'))), '随包 MIT 许可与仓库原文一致');
  const externalOcrDirs = new Set([OCR_DIR, ...LEGACY_DIRS]);
  ok(!files.some(name => name.toLowerCase().split('/').some(part => externalOcrDirs.has(part))),
    '不应把 OCR 原生运行时或旧 PaddleOCR 收进 ASAR');
  try {
    ok(true, formatRuntimeSize(verifyOcrResources(resources)));
    ok(true, verifyInstallFileCount(walk(path.dirname(resources))));
  } catch (error) {
    ok(false, error.message);
  }
  // 无 SVG 的地图（实验室/迷宫/破冰船）的瓦片底图必须一起打进包，否则那三张图又变成"只有标记没有地面"
  ok(files.some((f) => f.startsWith('/data/tiles/') && f.endsWith('.png')), '清单含 data/tiles 瓦片底图（实验室/迷宫/破冰船）');
  // 2.7.0 起跳蚤价格每 10 分钟后台刷新：抓取脚本要进包，而且必须解到 app.asar.unpacked
  // （子进程是纯 node，读不到 asar 归档；见 src/paths.js 的 unpackedPath）
  ok(hasFile('tools/fetch-economy.js'), '清单含 tools/fetch-economy.js（后台刷跳蚤价）');
  ok(hasFile('tools/fetch-market.js'), '清单含 tools/fetch-market.js（交换/制作成本按新价重算）');
  const unpacked = fs.existsSync(p.replace(/app\.asar$/, 'app.asar.unpacked/tools/fetch-economy.js'));
  ok(unpacked, 'tools 解包在 app.asar.unpacked（node 子进程能执行）');
}

const source = files.filter(name => /^\/src\/.*\.js$/.test(name)).map(name => {
  try { return asar.extractFile(p, name.slice(1)); }
  catch { ok(false, `无法读取打包源码 ${name}`); return Buffer.alloc(0); }
});
const has = token => {
  const needle = Buffer.from(token, 'utf8');
  return buf.includes(needle) || source.some(bytes => bytes.includes(needle));
};
for (const token of ['AutoShotRunner', 'runFitnessMacro', 'set-autoshot', 'set-fitness-enabled']) {
  ok(!has(token), `不包含已下线组件 ${token}`);
}

// ---- 2) 源码字符串 ----
const need = [
  // 1.3.x 的任务/标注/日志修复（回归）
  'QUEST_BOX', 'transitLabel', 'setMapNames', 'quest-dot', 'locationsByMap',
  'otherMapsWithLocation', 'quest-obj-none', 'openMissing', 'syncLastMap',
  // 2.0.0 房间联机
  'RoomClient', 'setPeers', 'setPeerAnnos', 'peer-mark', 'peer-trail',
  'room:test', 'room:anno', 'pushMyAnnosToRoom', 'syncAnnosToRoom', 'makeAnnoId',
  // 2.1：队友位置/轨迹/绘图三个图例分组 + 新局清队友残留（newraid/peer-reset）
  '队友位置', '队友轨迹', '队友绘图', 'peer:pos:', 'peer:trail:', 'peer:anno:', 'newraid', 'peer-reset',
  // 雷达标注、手动截图识别与设置分区
  'filterAnnosForMini', 'ScreenshotWatcher', 'parseScreenshotFilename', 'settings-danger', 'set-hideout-levels',
  // 椭圆工具（椭圆取代了老"圆心+半径"的圆）
  'ellipse', 'annoEllipseFromCorners', 'squareCorner',
  // 雷达出范围贴边方位指示
  'clampToRadar', 'data-off-range', 'peer-offrange-chevron',
  // 2.0.0 界面：改名 + 关于页
  '林瞳阳地图', 'about-dialog', 'about-myrepo', 'about-issues', 'https://github.com/SunLRikka/SunMap/issues',
  // 2.0.1：状态提示行只说真话（由状态推导）+ 握手看门狗
  'roomHint', '已加入房间', 'handshakeTimeoutMs', 'roomHintManual',
  // 2.0.2：实验室/迷宫/破冰船的瓦片底图 + 设置页小地图开关真正开关窗口 + JSON 读取容错 BOM
  //        + 楼层改下拉框（#floor-select）
  'satelliteLayout', 'raster-base', 'app://data/tiles/', 'hasBasemap', 'applyMiniVisible', 'readJsonFile',
  'floor-select',
  // 2.1.1：战局提示音（匹配等待服务器 / 匹配到了 / 进图倒计时最后几秒）
  'raidAlert', 'BEEP_TONES', 'match-queue', 'match-found', 'MatchingCompleted', 'GameSpawned', 'GameStarting',
  'alertLeadSec', 'set-alert-lead',
  // 2.1.1：队友共享勾选任务（合并显示 + 「XX勾选的任务」图例 + 悬停看是谁勾的）
  'quest:peer:', 'peer-quests', 'sendQuests', 'shareQuests', 'set-room-quests', 'questsFingerprint',
  // 2.1.1：任务列表里能看出是谁勾的（我/队友角标）+「队友勾选」筛选 + 展开看具体是谁
  'qc-peer', 'peerQuestIndex', 'peerCheckedOnly', '队友勾选', 'qbadge mine', 'quest-owner',
  // 2.1.1：任务明细里的「进图要带」黄色高亮
  '进图要带', 'questBringList', 'quest-bring',
  // 2.1.1：设置页目录按钮
  'util:pick-folder', 'util:open-path', 'set-logs-pick',
];
for (const n of need) ok(has(n), `含 ${n}`);

const bad = [
  'QUEST_COLORS', 'questColor', "e.name || '转移点';",
  '<span class="tag">纯本地</span>', '塔科夫离线地图',
  // 2.0.2 改名：游戏叫「逃离塔科夫」，"塔可夫"是错别字，包里不许再出现
  '塔可夫',
  // 2.1.1：主窗口的"图钉化（缩小并置顶）"整个功能已删除，不许回潮
  'btn-pin', 'window:pin', 'togglePin', '图钉化',
];
for (const n of bad) ok(!has(n), `不应含 ${n}`);


console.log(`asar 文件条目数: ${files.length}`);

console.log(fail === 0 ? '\nASAR-CHECK PASS' : `\nASAR-CHECK FAIL (${fail})`);
process.exit(fail === 0 ? 0 : 1);
