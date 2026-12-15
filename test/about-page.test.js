'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf-8');

/** 用户可见的文本文件里一个"塔可夫"都不能再留（游戏叫「逃离塔科夫」） */
const TEXT_FILES = [
  'renderer/map.html', 'renderer/map.js', 'renderer/map.css', 'renderer/minimap.js',
  'main.js', 'preload.js', 'package.json', 'README.md',
  'server/README.md', 'server/package.json', 'server/docker-compose.yml', 'server/server.js',
  '.github/workflows/build.yml',
];

test('品牌名：一律写「塔科夫」，不再出现误写的「塔可夫」', () => {
  for (const f of TEXT_FILES) {
    assert.ok(!read(f).includes('塔可夫'), `${f} 里还有误写的「塔可夫」`);
  }
  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual(pkg.productName, '林瞳阳地图');
  // 2026-12-01 起只发目录版 zip，产物名挂在 build.win.artifactName 上（portable 配置已删）。
  // 注意它**不再**以品牌名开头：zip 文件名要过命令行、下载器、CI 的 shell，
  // ASCII 名（SunMap-<ver>-win-x64.zip）比中文名可靠得多；
  // 用户看到的中文名由窗口标题/关于页/Release 标题负责。这里只钉"不再叫离线"。
  const artifact = (pkg.build.win && pkg.build.win.artifactName) || '';
  assert.ok(/^SunMap-/.test(artifact), `产物名格式异常：${artifact}`);
  assert.ok(!artifact.includes('离线'), '产物名不该带「离线」');
});

test('品牌名：标题里不再有"离线"，左上角不再有"纯本地"徽标', () => {
  const html = read('renderer/map.html');
  assert.ok(html.includes('<title>林瞳阳地图</title>'), '窗口标题应为「林瞳阳地图」');
  assert.ok(html.includes('<h1>林瞳阳地图</h1>'), '左上角标题应为「林瞳阳地图」');
  assert.ok(!html.includes('塔科夫离线地图'), 'map.html 里不该再有旧名字');
  assert.ok(!html.includes('纯本地'), '左上角「纯本地」徽标应已移除');

  const main = read('main.js');
  assert.ok(main.includes("const APP_TITLE = '林瞳阳地图';"), '窗口标题常量应改名为「林瞳阳地图」');
  assert.ok(!main.includes('塔科夫离线地图'), 'main.js 里不该再有旧名字');

  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual(pkg.productName, '林瞳阳地图');
  assert.strictEqual(pkg.build.productName, '林瞳阳地图');
  assert.ok(!((pkg.build.win && pkg.build.win.artifactName) || '').includes('离线'), '产物名不再带「离线」');
  assert.ok(!pkg.description.includes('纯本地'), '包描述里不该再写「纯本地」');

  const yml = read('.github/workflows/build.yml');
  assert.ok(!yml.includes('塔科夫离线地图'), 'Release 标题不该再有旧名字');
  assert.ok(yml.includes('林瞳阳地图'), 'Release 标题应使用「林瞳阳地图」');
});

test('关于弹窗：版本号 / 本项目地址 / 问题反馈 / 功能简介齐全，入口也都接好了', () => {
  const html = read('renderer/map.html');
  for (const id of ['about-dialog', 'about-ver', 'about-issues', 'about-myrepo', 'btn-about', 'settings-about']) {
    assert.ok(html.includes(`id="${id}"`), `缺少 #${id}`);
  }
  // 「本项目地址」= 用户自己的发布仓库（自动更新的来源，也是下载页）。
  assert.match(
    html,
    /id="about-myrepo" href="https:\/\/github\.com\/SunLRikka\/SunMap"/,
    '关于页要给出本项目（自己的发布仓库）地址',
  );
  assert.match(html, /id="about-issues" href="https:\/\/github\.com\/SunLRikka\/SunMap\/issues"/);
  assert.match(html, /<summary>问题反馈<\/summary>/);
  for (const id of ['about-export-log', 'about-open-shots', 'about-new-issue']) {
    assert.ok(html.includes(`id="${id}"`), `缺少 #${id}`);
  }
  assert.match(html, /检查更新、刷新资料与加入房间时会联网/);
  for (const kw of ['日志识图', '截图定位', '悬浮小地图', '标记与图例', '任务清单', '手动标注', '房间联机']) {
    assert.ok(html.includes(kw), `关于页缺少功能说明：${kw}`);
  }

  const js = read('renderer/map.js');
  assert.match(js, /function openAbout\(\)/, 'map.js 里应有 openAbout()');
  assert.ok(js.includes("$('#btn-about').addEventListener('click', openAbout)"), '顶栏「关于」按钮要接上');
  assert.ok(js.includes("$('#about-dialog').showModal()"), 'openAbout 要打开关于弹窗');
  assert.ok(js.includes("$('#settings-about')"), '设置弹窗里也要有「关于」入口');
  assert.ok(js.includes('api.openExternal'), '问题反馈应交给系统浏览器打开（渲染层不跳转）');
  assert.ok(js.includes('st.appVersion'), '版本号从主进程状态里取，不写死');

  const main = read('main.js');
  assert.ok(main.includes('state.appVersion = app.getVersion();'), '主进程应下发自己的版本号');
  assert.match(read('preload.js'), /exportFeedbackLog: \(\) => ipcRenderer\.invoke\('diag:export-log'\)/);
  assert.match(main, /ipcMain\.handle\('diag:export-log'/);
});

test('品牌入口移除旧项目链接，赞助使用本项目的爱发电页面', () => {
  for (const file of ['renderer/map.html', 'renderer/splash.html', 'package.json', 'server/package.json', '.github/workflows/build.yml']) {
    const contents = read(file).replace(/<ul class="about-feats" id="third-party-sources">[\s\S]*?<\/ul>/, '');
    assert.doesNotMatch(contents, /Aqua ?Map|淼图|原项目地址|二次开发|1048014387|ifdian|Water_?miao|NepPure/i, file);
  }
  assert.match(read('.github/FUNDING.yml'), /https:\/\/ifdian\.net\/a\/SunLRikka/);
  assert.match(read('main.js'), /shell\.openExternal\('https:\/\/ifdian\.net\/a\/SunLRikka'\)/);
  assert.match(read('renderer/map.js'), /#about-dialog a\[href\^="http"\]/);
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.build.win.executableName, 'SunMap');
  assert.equal(pkg.build.appId, 'com.sunlrikka.sunmap');
});

test('README 仅在末尾致谢保留来源，随包附带 MIT 原文和双方版权', () => {
  const doc = read('README.md').trim();
  const credits = doc.match(/^## 致谢 \/ Credits\r?\n([\s\S]*)/m);
  assert.ok(credits, 'README 包含致谢');
  assert.doesNotMatch(credits[1], /^#{1,2}\s/m, '致谢放在 README 末尾');
  assert.ok(credits[1].includes('[Aquamap](https://github.com/Watermiao1/Aquamap)'));
  assert.ok(credits[1].includes('[tarkov-offline-map](https://github.com/NepPure/tarkov-offline-map)'));
  assert.doesNotMatch(doc.slice(0, credits.index), /Aqua ?Map|淼图|原项目地址|二次开发|1048014387|Water_?miao|NepPure/i);
  assert.match(read('LICENSE'), /Copyright \(c\) 2026 NepPure\r?\nCopyright \(c\) 2026 SunLRikka/);
  assert.ok(JSON.parse(read('package.json')).build.extraResources.some(r => r.from === 'LICENSE' && r.to === 'LICENSE-SunMap.txt'));
});
