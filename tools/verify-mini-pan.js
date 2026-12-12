#!/usr/bin/env node
/**
 * 雷达手势生命周期验收（纯 CDP 合成输入，不动系统光标；游戏在前台也能跑）。
 *
 * 背景：平移/拖动现在都由**主进程轮询真实光标**驱动（透明窗口上渲染层 pointermove 不可靠），
 * 所以 CDP 合成事件没法真正推动地图 —— 这个工具改为验收"判定与生命周期"这类真正会出错的地方：
 *
 *   左键只拖动窗口。平移由主进程鼠标钩子发起，CDP 只验证渲染层收发和收尾。
 *
 * 用法:
 *   npx electron . --remote-debugging-port=9222
 *   node tools/verify-mini-pan.js [--port=9222]
 */
const fs = require('fs');
const path = require('path');

const arg = (n, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}`));
  return a && a.includes('=') ? a.split('=')[1] : d;
};
const PORT = Number(arg('port', 9222));
const CTRL = 2; // CDP modifiers: Alt=1, Ctrl=2, Meta=4, Shift=8
// 配置目录和 main.js 保持一致：跑隔离实例（TAKOV_USER_DATA）时要读那份 mini.log，
// 写死 %APPDATA% 的话主进程那几项断言永远读到 0 条，看起来像功能坏了。
const USER_DATA = process.env.TAKOV_USER_DATA || path.join(process.env.APPDATA || '', 'Aquamap_data');
const MINI_LOG = path.join(USER_DATA, 'mini.log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return r.json();
}

function cdp(wsUrl, calls) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const results = [];
    ws.onopen = async () => {
      for (const [method, params] of calls) {
        const myId = ++id;
        const p = new Promise((res) => pending.set(myId, res));
        ws.send(JSON.stringify({ id: myId, method, params }));
        results.push(await p);
      }
      ws.close();
      resolve(results.map((m) => {
        const r = m && m.result;
        if (r && r.exceptionDetails) {
          const d = r.exceptionDetails;
          return { __error: (d.exception && (d.exception.description || d.exception.value)) || d.text };
        }
        return r && 'result' in r ? r.result.value : m;
      }));
    };
    ws.onerror = (e) => reject(new Error('ws error ' + (e.message || '')));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg);
    };
  });
}

const logLines = () => {
  try { return fs.readFileSync(MINI_LOG, 'utf8').split('\n').filter(Boolean); } catch { return []; }
};
const countIn = (lines, needle, since) => lines.slice(since).filter((l) => l.includes(needle)).length;

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

(async () => {
  const list = await targets();
  const mapTarget = list.find((t) => t.url.endsWith('/map.html'));
  // runner 起的隔离实例默认不开雷达（配置隔离在临时目录里），这里自己开、跑完还原；
  // 手动跑（真实配置）时雷达通常已经开着，miniWasOn=true，就不再动它。
  const miniWasOn = mapTarget
    ? await cdp(mapTarget.webSocketDebuggerUrl, [[
      'Runtime.evaluate',
      { expression: 'window.api.miniStatus().then((s) => !!(s && s.enabled))', returnByValue: true, awaitPromise: true },
    ]]).then((r) => r[0] === true)
    : false;
  const findMini = async () => (await targets()).find((t) => t.url.endsWith('/minimap.html'));
  let miniTarget = await findMini();
  if (!miniTarget && mapTarget) {
    await cdp(mapTarget.webSocketDebuggerUrl, [[
      'Runtime.evaluate', { expression: 'window.api.setConfig({ miniVisible: true })', returnByValue: true, awaitPromise: true },
    ]]);
    for (let light = 0; light < 40 && !miniTarget; light++) { await sleep(300); miniTarget = await findMini(); }
  }
  if (!miniTarget) throw new Error('未找到小地图窗口（先在主界面打开"小地图雷达"）');
  const evalIn = (t, expr) => cdp(t.webSocketDebuggerUrl, [
    ['Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }],
  ]).then((r) => r[0]);
  const miniEval = (expr) => evalIn(miniTarget, expr);
  const mapEval = (expr) => (mapTarget ? evalIn(mapTarget, expr) : Promise.resolve(null));

  const mouse = (type, x, y, modifiers, clickCount = 1) => cdp(miniTarget.webSocketDebuggerUrl, [[
    'Input.dispatchMouseEvent',
    { type, x, y, modifiers, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount },
  ]]).then((r) => r[0]);

  const cfg0 = await mapEval('window.api.getConfig()');
  const ct0 = cfg0 ? !!cfg0.miniClickThrough : false;
  await mapEval('window.api.setConfig({ miniClickThrough: false })');
  await sleep(600);

  const cx = 150, cy = 150;
  try {
    const since = logLines().length;
    await mouse('mousePressed', cx, cy, CTRL);
    await sleep(150);
    const during = await miniEval('document.body.className');
    await mouse('mouseReleased', cx, cy, CTRL);
    await sleep(600);
    const after = await miniEval('document.body.className');
    const lines = logLines();
    check('左键只拖动窗口', /\bdragging\b/.test(during) && !/\bpanning\b/.test(during), during);
    check('松手后退出拖动态', !/\bdragging\b/.test(after), after);
    check('主进程收到拖动并及时结束', countIn(lines, 'drag start', since) >= 1 &&
      countIn(lines, 'drag end (release)', since) >= 1 && countIn(lines, 'drag end (timeout)', since) === 0);
    const src = await miniEval("fetch('app://renderer/minimap.js').then((r) => r.text())");
    check('平移开始、移动和结束都来自主进程', typeof src === 'string' &&
      ['onMiniPanBegin', 'onMiniPan', 'onMiniPanEnd'].every(name => src.includes('api.' + name + '(')));
  } finally {
    await mapEval(`window.api.setConfig({ miniClickThrough: ${ct0} })`).catch(() => {});
    if (!miniWasOn) await mapEval('window.api.setConfig({ miniVisible: false })').catch(() => {});
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) {
    console.log('失败项：' + failed.map((f) => f.name).join('；'));
    process.exit(1);
  }
})().catch((e) => {
  console.error('验收失败：', e.message);
  process.exit(2);
});
