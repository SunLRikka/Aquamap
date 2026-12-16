'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { launchReady } = require('./lib/spawn-electron');
const { evaluate, sleep, waitFor } = require('./lib/cdp');
const { makeProfile } = require('./lib/suite');

const argument = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.split(/=(.*)/s)[1];
const source = argument('settings');
const original = source ? fs.readFileSync(source) : null;
function fixtureStoryStep() {
  const { storylines } = require('../data/storylines.json');
  const line = storylines.find(story => story.steps.some(step => /^[a-f0-9]{24}$/i.test(step.objId)));
  return `${line.id}:${line.steps.find(step => /^[a-f0-9]{24}$/i.test(step.objId)).objId}`;
}

const settings = original ? JSON.parse(original) : {
  quests: { logCutoff: { pve: Date.now() - 86_400_000 } },
  story: { byMode: { pve: { checked: [fixtureStoryStep()], choices: { old: 'old-route' } },
    regular: { checked: ['pvp-step'], choices: { pvp: 'pvp-route' } } } },
};
const cutoff = settings.quests.logCutoff.pve;
const profile = makeProfile('sunmap-prestige-', {
  ...settings, gameMode: 'pve', room: { enabled: false },
  screenshotsPath: '', autoDeleteScreenshots: false, miniVisible: false,
});

async function run() {
  let app;
  try {
    const result = await launchReady({
      port: Number(argument('port') || 9421), userData: profile.userData, logFile: profile.path('electron.log'),
      match: target => target.url === 'app://renderer/map.html',
    });
    app = result.app;
    const evalPage = expression => evaluate(result.target.webSocketDebuggerUrl, expression);
    const click = id => evalPage(`document.getElementById(${JSON.stringify(id)}).click()`);
    const text = id => evalPage(`document.getElementById(${JSON.stringify(id)}).textContent`);
    const saved = () => evalPage('window.api.getConfig()');
    assert.ok(await waitFor(() => evalPage("Boolean(document.querySelector('#map-select option'))"), 20000), '地图未就绪');
    await evalPage('window.confirm = () => true');
    await click('story-open');
    const storySteps = () => evalPage("Array.from(document.querySelectorAll('#story-list .story-num b'), node => Number(node.textContent)).reduce((a, b) => a + b, 0)");
    assert.ok(await waitFor(() => evalPage("Boolean(document.querySelector('#story-list .story-card'))")), '剧情列表未加载');
    const beforeSteps = await storySteps();
    assert.ok(beforeSteps > 0, '存档未显示旧剧情进度');
    const before = await saved();
    await click('story-close');
    await click('btn-settings');
    await click('set-log-prestige');
    assert.match(await text('prestige-status'), /PvE · 一转/);
    assert.ok(await evalPage("document.querySelector('#prestige-dialog').matches(':modal')"));
    assert.ok(await evalPage("!document.querySelector('#prestige-advanced').open"));
    await evalPage("document.querySelector('#prestige-history button').click(); document.querySelector('#prestige-level').value = 2");
    await evalPage("document.querySelector('#prestige-editor').requestSubmit()");
    assert.ok(await waitFor(async () => (await text('prestige-status')).includes('二转')));
    const corrected = await saved();
    assert.equal(corrected.prestigeByMode.pve.cutoffTime, cutoff);
    assert.deepEqual(corrected.story.byMode.pve, before.story.byMode.pve);
    await click('prestige-rebuild-story');
    assert.ok(await waitFor(async () => !(await saved()).prestigeByMode.pve.storyNeedsRebuild));
    const rebuilt = await saved();
    assert.deepEqual(rebuilt.story.byMode.pve.choices, {});
    assert.deepEqual(rebuilt.story.byMode.regular, before.story.byMode.regular);
    await click('prestige-new');
    assert.equal(await evalPage("document.querySelector('#prestige-level').valueAsNumber"), 3);
    await evalPage("document.querySelector('#prestige-time').value = '2099-01-01T00:00'");
    await evalPage("document.querySelector('#prestige-editor').requestSubmit()");
    assert.ok(await waitFor(async () => (await text('prestige-status')).includes('三转')));
    assert.deepEqual((await saved()).story.byMode.pve, { checked: [], choices: {} });
    await click('prestige-close');
    await click('settings-close');
    await click('story-open');
    assert.ok(await waitFor(() => evalPage("document.querySelector('#story-dialog').open")));
    assert.equal(await storySteps(), 0);
    await evalPage('window.api.questLogSync()');
    assert.equal(await storySteps(), 0);
    await click('story-close');
    await click('btn-settings');
    await click('set-log-prestige');
    await evalPage("Array.from(document.querySelectorAll('#prestige-history button')).find(button => button.textContent === '设为生效').click()");
    assert.ok(await waitFor(async () => (await text('prestige-status')).includes('二转')));
    assert.equal((await saved()).prestigeByMode.pve.cutoffTime, cutoff);
    if (original) assert.ok(original.equals(fs.readFileSync(source)), '原存档发生变化');
    console.log(`PASS  转生管理历史与回滚、剧情清空与模式隔离。初始剧情列表 ${beforeSteps} 步，变更切点后 0 步。`);
  } catch (error) {
    if (app) console.error(app.tail(12));
    throw error;
  } finally {
    app?.kill();
    if (app) await sleep(1000);
    profile.cleanup();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
