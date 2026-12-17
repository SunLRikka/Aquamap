'use strict';

const assert=require('node:assert/strict');
const {launchReady}=require('../tools/lib/spawn-electron');
const {evaluate,screenshot,waitFor,cdp}=require('../tools/lib/cdp');
const {makeProfile}=require('../tools/lib/suite');
const cutoff = Date.now() - 60_000;
const profile = makeProfile('sunmap-resource-view-', {
  gameMode: 'pve', miniVisible: false, room: { enabled: false },
  prestigeByMode: { pve: { activeId: 'fixture', history: [{ id: 'fixture', level: 2, cutoffTime: cutoff, createdAt: cutoff }] } },
});
(async ()=>{
  let app;
  try {
    const r=await launchReady({port:Number(process.argv.find(arg => arg.startsWith('--port='))?.split('=')[1] || 9439),env:{...process.env,TAKOV_VERIFY_QUIET:'1'},userData:profile.userData,logFile:profile.path('electron.log'),match:t=>t.url==='app://renderer/map.html'});
    app=r.app;
    const ws=r.target.webSocketDebuggerUrl;
    const ev=expr=>evaluate(ws,expr);
    await cdp(ws,[['Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false}]]);
    assert.ok(await waitFor(()=>ev("document.querySelector('#btn-settings') && document.readyState === 'complete'")));
    await ev("document.querySelector('#btn-settings').click();document.querySelector('[data-settings-page=levels]').click()");
    assert.ok(await waitFor(()=>ev("document.querySelectorAll('.hl-stepper').length >= 26 && document.querySelectorAll('.compact-trader img').length >= 8")));
    assert.ok(await ev("[...document.querySelectorAll('.hl-row img,.compact-trader img')].filter(i=>i.src).every(i=>i.complete&&i.naturalWidth>0)"));
    console.log(await screenshot(ws,'test-artifacts/prestige-character-hideout.png'));
    await ev("document.querySelector('#settings-dialog').close();document.querySelector('#story-open').click()");
    assert.ok(await waitFor(()=>ev("document.querySelector('#story-count').textContent.includes('10')")));
    for (const width of [850,1280]) {
      await cdp(ws,[['Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false}]]);
      assert.ok(await ev("(()=>{const a=[...document.querySelectorAll('.story-head h2,.story-count,.story-head-actions button')];const b=a.map(e=>e.getBoundingClientRect());return b.every((r,i)=>r.width>0&&a[i].scrollWidth<=a[i].clientWidth+1&&b.every((s,j)=>i===j||r.right<=s.left||s.right<=r.left||r.bottom<=s.top||s.bottom<=r.top))})()"));
      console.log(await screenshot(ws,'test-artifacts/story-header-'+width+'.png'));
    }
    const storySample = process.argv.find(arg => arg.startsWith('--story-sample='))?.slice('--story-sample='.length);
    if (storySample) {
      const fs=require('node:fs'), path=require('node:path');
      await ev("document.querySelector('#story-scan').click()");
      assert.ok(await waitFor(()=>ev("document.querySelector('#quest-shot-dialog').open && !document.querySelector('#qs-import').disabled")));
      fs.copyFileSync(storySample,path.join(profile.shots,path.basename(storySample)));
      assert.ok(await waitFor(()=>ev("document.querySelectorAll('#qs-grid .qs-thumb').length===1")));
      await ev("document.querySelector('#qs-ok').click()");
      const ready=()=>ev("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('核对结果') && b.getBoundingClientRect().width > 0)?.textContent");
      assert.ok(await waitFor(ready,30000), app.tail(80));
      await ev("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('核对结果') && b.getBoundingClientRect().width > 0).click()");
      assert.ok(await waitFor(()=>ev("document.querySelector('#qs-ok').textContent.includes('确认补记 4 步')")));
      console.log(await screenshot(ws,'test-artifacts/story-progress-review.png'));
      await ev("document.querySelector('#qs-ok').click()");
      assert.ok(await waitFor(()=>ev("document.querySelector('#qs-status').textContent.includes('已补记 4 步')")));
      const saved=await waitFor(()=>{const d=JSON.parse(profile.read('settings.json'));return d.story?.byMode?.pve?.checked?.length===4 && d.story.byMode.pve.checked;});
      const journey = require('../data/storylines.json').storylines.find(story => story.name === '塔科夫之旅');
      assert.deepEqual([...saved].sort(), journey.steps.slice(0, 4).map(step => journey.id + ':' + step.objId).sort());
      console.log('Saved 4 PvE story steps');
    }
    for (const id of ['#quest-shot-dialog', '#story-dialog']) {
      await ev(`document.querySelector(${JSON.stringify(id)}).close()`);
    }
    await ev(`(() => {
      for (const id of ['qc-map', 'qc-loc', 'qc-checked']) {
        const button = document.getElementById(id);
        if (button.classList.contains('active')) button.click();
      }
      const done = document.getElementById('qc-done');
      if (!done.classList.contains('active')) done.click();
      const search = document.getElementById('quest-q');
      search.value = '新起点';
      search.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const second = '6aad73ddedf6e9696e0f60d4';
    const third = '6aad73e67a336545ed0657f3';
    const rowSelector = id => `.quest-row[data-task-id="${id}"]`;
    assert.ok(await waitFor(() => ev(`Boolean(document.querySelector('${rowSelector(second)}'))`)));
    assert.ok(!await ev(`Boolean(document.querySelector('${rowSelector(third)}'))`));
    await ev(`document.querySelector('${rowSelector(second)} .quest-check-hit input').click()`);
    assert.match(await ev("document.querySelector('#prestige-task-notice').open && document.querySelector('#prestige-task-message').textContent"), /PvE.*2 转/i);
    await ev("document.querySelector('#prestige-task-notice button[value=open]').click()");
    assert.ok(await waitFor(() => ev("document.querySelector('#prestige-dialog').open")));
    console.log('PvE stage 2 is derived and routes manual edits to the prestige archive');
  } finally { app?.kill(); profile.cleanup(); }
})().catch(err=>{console.error(err);process.exitCode=1});
